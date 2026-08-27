<?php
declare( strict_types=1 );

namespace Reservant\Application;

use Reservant\Application\Dto\AppointmentRequest;
use Reservant\Application\Dto\BookingSnapshot;
use Reservant\Application\Dto\EventRequest;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Domain\Availability\RuleExpander;
use Reservant\Domain\Enum\BookingStatus;
use Reservant\Domain\Enum\HoldClass;
use Reservant\Domain\Enum\PaymentMode;
use Reservant\Domain\Enum\ServiceType;
use Reservant\Domain\Seating\SeatAssignment;
use Reservant\Domain\Seating\Zone;
use Reservant\Infrastructure\Db\AuditLog;
use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\BookingRepository;
use Reservant\Infrastructure\Db\LockKey;
use Reservant\Infrastructure\Db\LockManager;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ResourceDayRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Infrastructure\Db\TransactionRunner;
use Reservant\Infrastructure\Scheduler\Jobs;
use Reservant\Infrastructure\Scheduler\Scheduler;
use Reservant\Settings;

/**
 * The locked write protocol - the only authority on capacity.
 *
 * Whatever the client believed about availability is discarded: times are recomputed from the
 * service rows, every contended key is locked in deterministic global order, expired holds are
 * reaped, and each item is re-validated under that lock before a single row is written.
 *
 * "Re-validated" means the full booking policy, not just capacity - a request that never consulted
 * the advisory availability endpoint must be refused just the same. Off-grid starts, spans outside
 * the chosen resource's working hours, inactive services or staff, starts inside the lead window or
 * beyond the horizon, and seat ids that name foreign maps or vanished seats all land as `SlotConflict`.
 *
 * `HoldRequest::$admin` is the owner booking a slot by hand: it skips the
 * lead-time and horizon refusals only and lands the container straight on `confirmed` with no
 * hold at all. Every other refusal above, and the entire locking/reap/re-validate/insert/bumpRev
 * sequence, is unchanged - the flag decides what is checked and what status is written, never how
 * the write is serialised.
 *
 * Skipping lead time is a deliberate ruling, not an oversight: it also removes the only guard
 * against a `$start` already in the past, so an admin request may backdate a booking - recording a
 * walk-in or a phone booking after the fact rather than at the moment it happened. Every other
 * guard is unaffected: a backdated admin booking still cannot double-book a resource or a seat
 * that overlap, capacity, or seat_taken would refuse a customer for.
 */
final class HoldBooking {

	private const DEFAULT_GRANULARITY = 5;

	public function __construct(
		private readonly TransactionRunner $txn,
		private readonly LockManager $locks,
		private readonly ResourceDayRepository $resourceDays,
		private readonly BookingRepository $bookings,
		private readonly ServiceRepository $services,
		private readonly SegmentEligibility $eligibility,
		private readonly OccurrenceRepository $occurrences,
		private readonly AvailabilityRepository $availability,
		private readonly AuditLog $audit,
	) {}

	public static function make( \wpdb $db ): self {
		return new self(
			new TransactionRunner( $db ),
			new LockManager( $db ),
			new ResourceDayRepository( $db ),
			new BookingRepository( $db ),
			new ServiceRepository( $db ),
			new SegmentEligibility( new ResourceRepository( $db ) ),
			new OccurrenceRepository( $db ),
			new AvailabilityRepository( $db ),
			new AuditLog( $db )
		);
	}

	/**
	 * @param \DateTimeImmutable $nowUtc Domain clock. It does NOT govern `hold_expires_at`: the
	 *                                   TTL is anchored to `max($nowUtc, wall-clock UTC)` because
	 *                                   the blocking predicate compares the stored expiry
	 *                                   against the database's `UTC_TIMESTAMP()`. A `$nowUtc`
	 *                                   behind the DB clock would otherwise mint a hold that is
	 *                                   already expired and holds nothing. In production the two
	 *                                   clocks coincide; see `holdExpiresAt()`.
	 * @return array<string, mixed> BookingRepository::findByUuid() shape + 'manage_token'
	 *                              (the plaintext secret, returned exactly once).
	 * @throws SlotConflict When any item fails re-validation - the whole chain rolls back.
	 */
	public function execute( HoldRequest $request, \DateTimeImmutable $nowUtc ): array {
		$plan = null === $request->appointment
			? $this->planEvent( $request->event )
			: $this->planAppointment( $request->appointment );

		if ( null !== $request->appointment ) {
			// Pure-input refusals, cheapest first: they read nothing contended, so they need no
			// lock and should not pay for one. Everything that reads state runs in the transaction.
			$this->validateChainWindow( $request->appointment, $plan, $nowUtc, $request->admin );
		}

		/** @var list<array<string, mixed>> $items */
		$items = $plan['items'];
		/** @var list<list<int>> $candidates */
		$candidates = $plan['candidates'];
		/** @var list<LockKey> $planKeys */
		$planKeys = $plan['keys'];
		$keys     = LockKey::sorted( $planKeys );

		// Admin-mode manual booking: the owner is the approval, so the container
		// lands straight on `confirmed` with no hold at all, whatever the service would otherwise
		// have demanded. Every other refusal below (overlap, capacity, seats, opening hours) is
		// still enforced unchanged - only the window check above and this status/hold selection
		// change shape for it.
		$status                = $request->admin
			? BookingStatus::Confirmed
			: ( true === $plan['requires_approval'] ? BookingStatus::AwaitingApproval : BookingStatus::Pending );
		$holdClass             = $request->admin ? null : HoldClass::forStatus( $status );
		list( $secret, $hash ) = ManageToken::issue();

		$booking = array(
			'uuid'              => wp_generate_uuid4(),
			'status'            => $status->value,
			'hold_class'        => null === $holdClass ? null : $holdClass->value,
			'hold_expires_at'   => $request->admin ? null : $this->holdExpiresAt( $status, $nowUtc, (int) $plan['approval_hold_hours'] ),
			'customer_name'     => $request->customer->name,
			'customer_email'    => $request->customer->email,
			'customer_phone'    => $request->customer->phone,
			'total_minor'       => (int) $plan['total_minor'],
			'currency'          => (string) $plan['currency'],
			'payment_mode'      => (string) $plan['payment_mode'],
			'requires_approval' => ( ! $request->admin && true === $plan['requires_approval'] ) ? 1 : 0,
			'manage_token_hash' => $hash,
		);

		// Mutex rows must exist before the transaction opens - SELECT ... FOR UPDATE cannot
		// lock a row that is not there.
		$this->resourceDays->ensure( $keys );

		/** @var array{booking: array<string, mixed>, reaped: list<array<string, mixed>>} $result */
		$result = $this->txn->run(
			function () use ( $keys, $items, $candidates, $booking, $request, $nowUtc ): array {
				$this->locks->acquire( $keys );
				$reaped = $this->reap( $keys );

				if ( null === $request->appointment ) {
					// Re-validates AND, on a grid service where the caller named no seats, hands
					// back the items with house-assigned seat claims - the event mirror of the
					// `assignResources()` reassignment one branch down, under the same lock and for
					// the same reason: what is free is shared state. See `assignSeats()`.
					$items = $this->validateEvent( $request->event, $nowUtc, $request->admin, $items );
				} else {
					$items = $this->assignResources(
						$items,
						$candidates,
						$request->appointment->sameStaff,
						self::openIntervals( $this->availability, $items, $candidates )
					);
				}

				// The total is the sum of the items at the moment the items are FINAL. For a
				// zoned grid the per-seat prices only resolve under this lock (`priceSeats()`),
				// and the plan-time total would sell a VIP seat at base price; for every other
				// shape the sum simply restates what the plan already said, so one unconditional
				// line covers all of them.
				$booking['total_minor'] = (int) array_sum( array_column( $items, 'price_minor' ) );

				try {
					$bookingId = $this->bookings->insertWithItems( $booking, $items );
				} catch ( \RuntimeException $e ) {
					if ( 'seat_taken' === $e->getMessage() ) {
						throw new SlotConflict( 'seat_taken' ); // Unique-index backstop.
					}
					throw $e;
				}

				$this->resourceDays->bumpRev( $keys );
				// Admin-mode manual booking gets its own audit action - it never went through the
				// ordinary customer hold path, and the audit trail should say so.
				$this->audit->record( $bookingId, $request->admin ? 'admin' : 'customer', $request->admin ? 'admin_create' : 'held' );

				/** @var array<string, mixed> $stored */
				$stored = $this->bookings->findByUuid( (string) $booking['uuid'] );
				return array(
					'booking' => $stored,
					'reaped'  => $reaped,
				);
			}
		);

		foreach ( $result['reaped'] as $expired ) {
			do_action( 'reservant/hold/expired', BookingSnapshot::fromArray( $expired ) );
		}
		$snapshot = $result['booking'];
		// BEFORE the hooks, not after. The plaintext secret exists nowhere else and nothing can
		// reconstruct it from the stored hash, so a listener that wants to put the guest's manage
		// link in an email has this one instant to be handed it - and grafting it below the two
		// `do_action` calls meant no listener could ever see it. `BookingSnapshot::toArray()`
		// refuses to emit it again, so it goes no further than the listeners on these two hooks.
		$snapshot['manage_token'] = $secret;
		$bookingSnapshot          = BookingSnapshot::fromArray( $snapshot );
		do_action( 'reservant/booking/held', $bookingSnapshot );
		if ( $request->admin ) {
			// Admin-mode manual booking lands `confirmed` with no hold in between: listeners that
			// only know the ordinary held -> (approve|confirm) lifecycle still see both events, in
			// order, rather than a `confirmed` snapshot they never saw held.
			do_action( 'reservant/booking/confirmed', $bookingSnapshot );
		} elseif ( BookingStatus::AwaitingApproval->value === $snapshot['status'] ) {
			// Scheduled strictly after commit - the same place the hooks above fire. A rolled-back
			// hold throws out of `$this->txn->run()` above and never reaches this line, so it
			// schedules nothing.
			$this->scheduleApprovalTimers( $snapshot );
		}
		return $snapshot;
	}

	/**
	 * Owner nags at 25/50/75% of the approval window, plus the timeout itself at expiry.
	 * The window runs from the booking's creation to its
	 * `hold_expires_at` - the only two instants `HoldBooking` itself is authoritative about; the
	 * jobs re-derive everything else (service policy, current status) when they actually fire.
	 *
	 * @param array<string, mixed> $booking BookingRepository row shape - 'created_at' and
	 *                                       'hold_expires_at' both present since this runs on the
	 *                                       just-committed row.
	 */
	private function scheduleApprovalTimers( array $booking ): void {
		$uuid = (string) $booking['uuid'];
		$utc  = new \DateTimeZone( 'UTC' );

		$created = new \DateTimeImmutable( (string) $booking['created_at'], $utc );
		$expires = new \DateTimeImmutable( (string) $booking['hold_expires_at'], $utc );
		$window  = $expires->getTimestamp() - $created->getTimestamp();
		if ( $window <= 0 ) {
			return; // Defensive only: a zero/negative window would fire nags after the deadline.
		}

		foreach ( array( 25, 50, 75 ) as $percent ) {
			$ts = $created->getTimestamp() + (int) round( $window * $percent / 100 );
			Scheduler::at( $ts, Jobs::NAG, array( $uuid, $percent ) );
		}
		Scheduler::at( $expires->getTimestamp(), Jobs::TIMEOUT, array( $uuid ) );
	}

	/**
	 * Reap expired holds on the locked keys and give each one the bookkeeping the bulk UPDATE
	 * cannot: an audit row now, and a post-commit snapshot for `reservant/hold/expired`. These
	 * rows leave the held statuses here, so ExpireHolds will never see them again - if this does
	 * not record the transition, nothing does.
	 *
	 * @param list<LockKey> $keys
	 * @return list<array<string, mixed>> post-expiry snapshots
	 */
	private function reap( array $keys ): array {
		$snapshots = array();
		foreach ( $this->bookings->reapExpiredTouching( $keys ) as $bookingId ) {
			$this->audit->record( $bookingId, 'system', 'expired' );
			$snapshot = $this->bookings->findById( $bookingId );
			if ( null !== $snapshot ) {
				$snapshots[] = $snapshot;
			}
		}
		return $snapshots;
	}

	/**
	 * Concrete staff, chosen under the lock.
	 *
	 * With `sameStaff` the choice is per-chain, not per-segment: every resource eligible for
	 * ALL segments is tried in ascending order and the first that is free throughout wins -
	 * the "union outside the intersection" form, and exactly what AvailabilityQuery
	 * offered the customer. Picking greedily per segment would reject chains that availability
	 * legitimately advertised (segment 0 grabs A, then A is busy later, while B was free for
	 * the whole chain).
	 *
	 * A candidate whose working hours do not cover a segment is skipped exactly like a busy one:
	 * "any staff" therefore lands on the first candidate that is both free and open, and only when
	 * nobody survives does the failure surface - as `outside_hours` if hours were what disqualified
	 * a candidate, otherwise as `overlap`.
	 *
	 * @param list<array<string, mixed>> $items
	 * @param list<list<int>>            $candidates parallel to $items
	 * @param array<string, list<array{\DateTimeImmutable,\DateTimeImmutable}>> $open by "resourceId|Y-m-d"
	 * @return list<array<string, mixed>> items with resource_id filled in
	 */
	private function assignResources( array $items, array $candidates, bool $sameStaff, array $open ): array {
		if ( ! $sameStaff ) {
			foreach ( $items as $index => $item ) {
				$items[ $index ]['resource_id'] = $this->pickResource( $candidates[ $index ], $item, $open, $index );
			}
			return $items;
		}

		$common = array();
		foreach ( $candidates as $index => $pool ) {
			$common = 0 === $index ? $pool : array_values( array_intersect( $common, $pool ) );
			if ( array() === $common ) {
				// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
				throw new SlotConflict( 'no_staff', $index );
			}
		}

		$overlapIndex = 0;
		$hoursIndex   = null;
		foreach ( $common as $resourceId ) {
			$blockedAt = null;
			foreach ( $items as $index => $item ) {
				if ( ! self::coversSpan( $open, $resourceId, $item ) ) {
					$blockedAt  = $index;
					$hoursIndex = $hoursIndex ?? $index;
					break;
				}
				if ( 0 !== $this->bookings->overlapCount( $resourceId, (string) $item['block_start_utc'], (string) $item['block_end_utc'] ) ) {
					$blockedAt    = $index;
					$overlapIndex = $index;
					break;
				}
			}
			if ( null === $blockedAt ) {
				foreach ( array_keys( $items ) as $index ) {
					$items[ $index ]['resource_id'] = $resourceId;
				}
				return $items;
			}
		}
		if ( null !== $hoursIndex ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
			throw new SlotConflict( 'outside_hours', $hoursIndex );
		}
		// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
		throw new SlotConflict( 'overlap', $overlapIndex );
	}

	/**
	 * The geometry of ONE chain segment on the granularity grid: the customer-facing span, the
	 * buffer-widened block range that actually contends (and that `LockKey::forItems()` reads), the
	 * processing tail, and how far the chain advances before the next segment may start.
	 *
	 * Extracted verbatim from `planAppointment()` so `RescheduleBooking` can place a moved chain on
	 * exactly the math a hold would have placed it on. Two implementations of this would be two
	 * definitions of a slot, and the second one would drift.
	 *
	 * @param array<string, mixed> $service ServiceRepository row.
	 * @return array{start_utc: string, end_utc: string, block_start_utc: string, block_end_utc: string, processing_ends_utc: string|null, advance_min: int}
	 */
	public static function segmentGeometry( array $service, \DateTimeImmutable $chainStartUtc, int $offsetMin ): array {
		$granularity = self::granularity();
		$duration    = self::roundUp( (int) $service['duration_min'], $granularity );
		$processing  = self::roundUp( (int) $service['processing_time_min'], $granularity );
		$before      = self::roundUp( (int) $service['buffer_before_min'], $granularity );
		$after       = self::roundUp( (int) $service['buffer_after_min'], $granularity );

		$start = $chainStartUtc->add( new \DateInterval( 'PT' . $offsetMin . 'M' ) );
		$end   = $start->add( new \DateInterval( 'PT' . $duration . 'M' ) );

		return array(
			'start_utc'           => self::sql( $start ),
			'end_utc'             => self::sql( $end ),
			'block_start_utc'     => self::sql( $start->sub( new \DateInterval( 'PT' . $before . 'M' ) ) ),
			'block_end_utc'       => self::sql( $end->add( new \DateInterval( 'PT' . $after . 'M' ) ) ),
			'processing_ends_utc' => 0 === $processing ? null : self::sql( $end->add( new \DateInterval( 'PT' . $processing . 'M' ) ) ),
			'advance_min'         => $duration + $processing,
		);
	}

	/**
	 * The booking window an APPOINTMENT chain must satisfy: on the granularity grid, late enough to
	 * respect the notice period, near enough to still be on sale.
	 *
	 * Extracted from `validateChainWindow()` so `RescheduleBooking` holds a moved chain to the exact
	 * window a fresh hold is held to. Reads no state - the caller supplies the aggregated
	 * lead time and horizon, which for a chain are the longest notice and the nearest horizon of its
	 * segments.
	 *
	 * @param bool $admin Owner/admin action: skips the lead-time and horizon clamps ONLY, backdating
	 *                    included. An off-grid start is still `bad_time`; see `assertWithinWindow()`.
	 * @throws SlotConflict `bad_time`, `lead_time` or `horizon`.
	 */
	public static function assertChainWindow( \DateTimeImmutable $startUtc, \DateTimeImmutable $nowUtc, int $leadTimeMin, int $horizonDays, bool $admin ): void {
		$start = $startUtc->setTimezone( new \DateTimeZone( 'UTC' ) );

		$secondsIntoDay = $start->getTimestamp() - $start->setTime( 0, 0 )->getTimestamp();
		if ( 0 !== $secondsIntoDay % ( self::granularity() * 60 ) ) {
			throw new SlotConflict( 'bad_time' );
		}
		self::assertWithinWindow( $start, self::anchor( $nowUtc ), $leadTimeMin, $horizonDays, $admin );
	}

	/**
	 * The same window for an OCCURRENCE, minus the grid.
	 *
	 * `validateEvent()`'s standing ruling, unchanged and now shared: an occurrence's start is authored
	 * by the owner, not chosen by the customer, so refusing it for sitting off-grid would reject the
	 * shop's own calendar.
	 *
	 * @throws SlotConflict `lead_time` or `horizon`.
	 */
	public static function assertOccurrenceWindow( \DateTimeImmutable $startUtc, \DateTimeImmutable $nowUtc, int $leadTimeMin, int $horizonDays, bool $admin ): void {
		self::assertWithinWindow( $startUtc->setTimezone( new \DateTimeZone( 'UTC' ) ), self::anchor( $nowUtc ), $leadTimeMin, $horizonDays, $admin );
	}

	/**
	 * Every item's service span falls inside its own resource's working hours.
	 *
	 * The check `assignResources()` folds into staff selection, lifted out for the case where the
	 * staff member is already decided - a reschedule keeps the one it was sold with, so there is
	 * nothing to select, only something to verify. Same `coversSpan()` predicate, so a moved chain and
	 * a fresh hold agree on what "open" means.
	 *
	 * Deliberately NOT gated on an admin/force flag, exactly as it is not in `assignResources()`:
	 * opening hours are the staff member's availability, not a sales window, and admin-mode holds
	 * have never been able to book outside them either.
	 *
	 * @param list<array<string, mixed>> $items items with `resource_id` already filled in.
	 * @throws SlotConflict `outside_hours`, carrying the failing segment index.
	 */
	public static function assertItemsWithinOpeningHours( AvailabilityRepository $availability, array $items ): void {
		$candidates = array_map(
			static fn ( array $item ): array => array( (int) $item['resource_id'] ),
			$items
		);
		$open       = self::openIntervals( $availability, $items, $candidates );
		foreach ( $items as $index => $item ) {
			if ( ! self::coversSpan( $open, (int) $item['resource_id'], $item ) ) {
				// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
				throw new SlotConflict( 'outside_hours', $index );
			}
		}
	}

	/**
	 * First candidate (ascending id) that is open and has no blocking overlap wins -
	 * deterministic, so a failure reproduces in tests.
	 *
	 * @param list<int>            $candidates
	 * @param array<string, mixed> $item
	 * @param array<string, list<array{\DateTimeImmutable,\DateTimeImmutable}>> $open
	 */
	private function pickResource( array $candidates, array $item, array $open, int $index ): int {
		$closed = false;
		foreach ( $candidates as $resourceId ) {
			if ( ! self::coversSpan( $open, $resourceId, $item ) ) {
				$closed = true;
				continue;
			}
			if ( 0 === $this->bookings->overlapCount( $resourceId, (string) $item['block_start_utc'], (string) $item['block_end_utc'] ) ) {
				return $resourceId;
			}
		}
		// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
		throw new SlotConflict( $closed ? 'outside_hours' : 'overlap', $index );
	}

	/**
	 * Open intervals for every (candidate resource, UTC day) an appointment item's service span
	 * touches. Read under the lock but not contended; one query pair feeds the whole chain.
	 *
	 * Static, with the repository passed in, so `RescheduleBooking` can ask the same question about a
	 * moved chain without owning a `HoldBooking` - see `assertItemsWithinOpeningHours()`.
	 *
	 * @param list<array<string, mixed>> $items
	 * @param list<list<int>>            $candidates parallel to $items
	 * @return array<string, list<array{\DateTimeImmutable,\DateTimeImmutable}>> keyed "resourceId|Y-m-d"
	 */
	private static function openIntervals( AvailabilityRepository $availability, array $items, array $candidates ): array {
		$resourceIds = array();
		foreach ( $candidates as $pool ) {
			$resourceIds = array_merge( $resourceIds, $pool );
		}
		$resourceIds = array_values( array_unique( $resourceIds ) );
		if ( array() === $resourceIds ) {
			return array();
		}

		$rules      = $availability->rulesForResources( $resourceIds );
		$exceptions = $availability->exceptionsForResources( $resourceIds );
		$expander   = new RuleExpander( wp_timezone() );
		$utc        = new \DateTimeZone( 'UTC' );

		$open = array();
		foreach ( $items as $index => $item ) {
			foreach ( $candidates[ $index ] as $resourceId ) {
				foreach ( LockKey::daysTouched( (string) $item['start_utc'], (string) $item['end_utc'] ) as $day ) {
					$key = $resourceId . '|' . $day;
					if ( ! isset( $open[ $key ] ) ) {
						$open[ $key ] = $expander->openIntervalsForUtcDay(
							new \DateTimeImmutable( $day . ' 00:00:00', $utc ),
							$rules[ $resourceId ] ?? array(),
							$exceptions[ $resourceId ] ?? array()
						);
					}
				}
			}
		}
		return $open;
	}

	/**
	 * Is every minute of the item's service span open for this resource?
	 *
	 * The *service* span, not the buffer-widened block: buffers are contention, not opening hours,
	 * and a service that ends exactly at closing time is legal. Intervals arrive clipped per UTC
	 * day, so a span crossing midnight is tested against both days concatenated - two touching
	 * intervals across the boundary cover it, a gap does not.
	 *
	 * @param array<string, list<array{\DateTimeImmutable,\DateTimeImmutable}>> $open
	 * @param array<string, mixed> $item
	 */
	private static function coversSpan( array $open, int $resourceId, array $item ): bool {
		$utc   = new \DateTimeZone( 'UTC' );
		$start = new \DateTimeImmutable( (string) $item['start_utc'], $utc );
		$end   = new \DateTimeImmutable( (string) $item['end_utc'], $utc );
		if ( $start >= $end ) {
			return true;
		}

		$intervals = array();
		foreach ( LockKey::daysTouched( (string) $item['start_utc'], (string) $item['end_utc'] ) as $day ) {
			foreach ( $open[ $resourceId . '|' . $day ] ?? array() as $interval ) {
				$intervals[] = $interval;
			}
		}
		usort( $intervals, static fn ( array $a, array $b ): int => $a[0] <=> $b[0] );

		$cursor = $start;
		foreach ( $intervals as $interval ) {
			if ( $interval[0] > $cursor ) {
				break; // A gap the span would fall into.
			}
			if ( $interval[1] > $cursor ) {
				$cursor = $interval[1];
			}
			if ( $cursor >= $end ) {
				return true;
			}
		}
		return $cursor >= $end;
	}

	/**
	 * Occurrence-side re-validation.
	 *
	 * The granularity grid does not apply here - an occurrence's start is authored by the owner,
	 * not chosen by the customer, so refusing it for sitting off-grid would reject the shop's own
	 * calendar. Lead time and horizon do: they answer "when may this be registered for", which is
	 * as much an event question as an appointment one. Because lead time is never negative, this
	 * is also what stops a seminar that has already started from being bookable - for an ordinary
	 * customer request.
	 *
	 * `$admin` skips that window check entirely, on purpose: the owner may
	 * register a booking against a seminar that has already started (or already finished) to log a
	 * walk-in or a phone booking taken after the fact, backdating included. Capacity and seat
	 * re-validation below still run unconditionally, exactly as for a customer request - only the
	 * "is this too soon or too late to register" guard is gone.
	 *
	 * Takes and returns `$items` because re-validation is not the whole job on a grid service where
	 * the caller named no seats: the house assigns them (`assignSeats()`), and that assignment must
	 * happen HERE, under the occurrence lock, on the seat map the freshly re-read service row names
	 * - never on what `planEvent()` believed before the lock. Every other path hands the items back
	 * untouched.
	 *
	 * @param list<array<string, mixed>> $items
	 * @return list<array<string, mixed>>
	 */
	private function validateEvent( EventRequest $event, \DateTimeImmutable $nowUtc, bool $admin, array $items ): array {
		$occurrence = $this->occurrences->find( $event->occurrenceId );
		if ( null === $occurrence || 'active' !== $occurrence['status'] ) {
			throw new SlotConflict( 'not_found' );
		}
		$service = $this->services->find( (int) $occurrence['service_id'] );
		if ( null === $service || 'active' !== $service['status'] ) {
			throw new SlotConflict( 'not_found' );
		}
		self::assertOccurrenceWindow(
			new \DateTimeImmutable( (string) $occurrence['start_utc'], new \DateTimeZone( 'UTC' ) ),
			$nowUtc,
			(int) $service['lead_time_min'],
			(int) $service['horizon_days'],
			$admin
		);
		$seatMapId = $this->validateSeatSelection( $event, $service );

		if ( $this->occurrences->blockingSeatSum( $event->occurrenceId ) + $event->seats > (int) $occurrence['capacity'] ) {
			throw new SlotConflict( 'capacity' );
		}
		if ( array() !== $event->seatIds ) {
			$taken = array_intersect( $event->seatIds, $this->occurrences->claimedSeatIds( $event->occurrenceId ) );
			if ( array() !== $taken ) {
				throw new SlotConflict( 'seat_taken' );
			}
		}
		if ( null !== $seatMapId && array() === $event->seatIds ) {
			$items = $this->assignSeats( $seatMapId, (int) $service['price_minor'], $event, $items );
		}
		if ( null !== $seatMapId ) {
			$items = $this->priceSeats( $seatMapId, (int) $service['price_minor'], $items );
		}
		return $items;
	}

	/**
	 * Per-seat prices, resolved HERE, under the occurrence lock, against the freshly re-read
	 * service row and the seat rows as they stand at claim time - never at plan time, when an
	 * unclaimed map could still be repainted mid-request. Runs for named and house-assigned
	 * claims alike: item price = base + the claimed seat's zone surcharge
	 * (`Zone::surcharge()`, integer half-up maths), and the caller then re-sums the booking
	 * total off the items.
	 *
	 * @param list<array<string, mixed>> $items every one carrying a resolved `seat_claim`
	 * @return list<array<string, mixed>>
	 * @throws SlotConflict `bad_seat` when a claim names a seat the map no longer holds - the
	 *                      same concurrent-repaint refusal `assignSeats()` gives a count
	 *                      mismatch, and equally defensive: `validateSeatSelection()` has
	 *                      already re-validated the ids under this lock.
	 */
	private function priceSeats( int $seatMapId, int $baseMinor, array $items ): array {
		$surcharges = array();
		foreach ( $this->occurrences->claimableSeats( $seatMapId ) as $seat ) {
			$surcharges[ $seat['id'] ] = null === $seat['zone_kind']
				? 0
				: Zone::surcharge( $seat['zone_kind'], (int) $seat['zone_amount'], $baseMinor );
		}
		foreach ( $items as &$item ) {
			if ( ! isset( $surcharges[ (int) $item['seat_claim'] ] ) ) {
				throw new SlotConflict( 'bad_seat' );
			}
			$item['price_minor'] = $baseMinor + $surcharges[ (int) $item['seat_claim'] ];
		}
		return $items;
	}

	/**
	 * A service is either a grid or capacity-only and never both: seat ids on a
	 * capacity-only service are refused, and a named seat must be a real seat of this map.
	 *
	 * A grid request naming NO seats is not refused: the house assigns the names under the lock
	 * instead (`assignSeats()`). Both UIs carry a seat picker now, but a bare REST caller may
	 * still name none, and the invariant is about the DATA - every place claimed on a grid
	 * occurrence is claimed by name - so the house's names satisfy it exactly as a picker's
	 * would. A caller that DOES name seats is still held to the full count: naming three seats
	 * of a party of four is a malformed pick, not a request for one house seat.
	 *
	 * @param array<string, mixed> $service
	 * @return int|null The service's seat map id; null for a capacity-only service.
	 */
	private function validateSeatSelection( EventRequest $event, array $service ): ?int {
		$seatMapId = null === $service['seat_map_id'] ? null : (int) $service['seat_map_id'];

		if ( null === $seatMapId ) {
			if ( array() !== $event->seatIds ) {
				throw new SlotConflict( 'bad_seat' );
			}
			return null;
		}
		if ( array() === $event->seatIds ) {
			return $seatMapId; // The house assigns; see assignSeats().
		}
		if ( count( $event->seatIds ) !== $event->seats ) {
			throw new SlotConflict( 'bad_seat' );
		}

		$valid = $this->occurrences->validSeatIds( $seatMapId );
		foreach ( $event->seatIds as $seatId ) {
			if ( ! in_array( $seatId, $valid, true ) ) {
				throw new SlotConflict( 'bad_seat' );
			}
		}
		return $seatMapId;
	}

	/**
	 * The house names the seats a grid request did not - a bare REST caller, since both UIs
	 * gained their pickers. Every claimed place still ends up claimed BY NAME - what changes is
	 * who supplies the names, never whether they exist. The choice itself is
	 * `SeatAssignment::choose()`: cheapest tier first, adjacency within the tier, so the house
	 * never charges a surcharge a cheaper free seat would have avoided; `priceSeats()` then
	 * prices whatever was chosen.
	 *
	 * Runs under the occurrence lock, deliberately: the free-seat list is shared state, and two
	 * concurrent house assignments reading it unlocked would name the same seat. The unique
	 * `(occurrence_id, seat_claim)` index stays the backstop (`insertWithItems()` maps its
	 * violation to `seat_taken`), but the lock is what makes that backstop unreachable in practice.
	 *
	 * @param list<array<string, mixed>> $items `planEvent()`'s placeholder items - one per seat,
	 *                                          `seat_claim` null, named positionally here.
	 * @return list<array<string, mixed>> The same items with every `seat_claim` filled in.
	 * @throws SlotConflict `capacity` when fewer seats are free than the party needs - the honest
	 *                      refusal, not `bad_seat`: nothing about the request is malformed, the
	 *                      room is full. Defensive in practice: a grid occurrence's capacity
	 *                      normally equals its seat count, so the `blockingSeatSum()` arm in
	 *                      `validateEvent()` has already refused such a request - this arm catches
	 *                      an occurrence whose capacity was set above what the map physically holds.
	 */
	private function assignSeats( int $seatMapId, int $baseMinor, EventRequest $event, array $items ): array {
		if ( count( $items ) !== $event->seats ) {
			// The service grew its seat map between planEvent()'s read and this locked re-read -
			// a concurrent catalog edit mid-request. The items were shaped against the old row,
			// so refuse rather than guess, exactly as the named-seat mismatches above do.
			throw new SlotConflict( 'bad_seat' );
		}
		$claimed = $this->occurrences->claimedSeatIds( $event->occurrenceId );
		$free    = array();
		foreach ( $this->occurrences->claimableSeats( $seatMapId ) as $seat ) {
			if ( in_array( $seat['id'], $claimed, true ) ) {
				continue;
			}
			// The surcharge resolves against the base HERE so `SeatAssignment` can order tiers
			// by what a seat actually costs - a percent zone's rank depends on this service's
			// price, not on the raw zone row.
			$free[] = array(
				'id'        => $seat['id'],
				'sort_row'  => $seat['sort_row'],
				'sort_col'  => $seat['sort_col'],
				'surcharge' => null === $seat['zone_kind'] ? 0 : Zone::surcharge( $seat['zone_kind'], (int) $seat['zone_amount'], $baseMinor ),
			);
		}
		if ( count( $free ) < $event->seats ) {
			throw new SlotConflict( 'capacity' );
		}
		foreach ( SeatAssignment::choose( $free, $event->seats ) as $index => $seatId ) {
			$items[ $index ]['seat_claim'] = $seatId;
		}
		return $items;
	}

	/**
	 * Grid, lead time and horizon - the checks that need no state at all.
	 *
	 * `$admin` skips the lead-time/horizon arm only; an off-grid start is still
	 * `bad_time` for an admin-mode request exactly as for a customer one.
	 *
	 * @param array<string, mixed> $plan
	 */
	private function validateChainWindow( AppointmentRequest $appointment, array $plan, \DateTimeImmutable $nowUtc, bool $admin ): void {
		self::assertChainWindow( $appointment->startUtc, $nowUtc, (int) $plan['lead_time_min'], (int) $plan['horizon_days'], $admin );
	}

	/**
	 * The booking window: late enough to respect the notice period, near enough to be on sale.
	 *
	 * @param bool $admin Admin-mode manual booking: the owner is the approval,
	 *                    so this whole check is skipped - deliberately including the guard against
	 *                    a `$start` already before `$anchor`. This DOES allow backdating: the owner
	 *                    may record a walk-in or a phone booking against a start time already in
	 *                    the past. That is a human ruling, not an oversight - every other guard
	 *                    (overlap, capacity, seat_taken, bad_seat, bad_time, not_found, no_staff)
	 *                    is completely unaffected, so a backdated booking still cannot double-book
	 *                    a resource or a seat any other booking - past or present - already holds.
	 * @throws SlotConflict `lead_time` or `horizon`.
	 */
	private static function assertWithinWindow( \DateTimeImmutable $start, \DateTimeImmutable $anchor, int $leadTimeMin, int $horizonDays, bool $admin = false ): void {
		if ( $admin ) {
			return;
		}
		if ( $start < $anchor->add( new \DateInterval( 'PT' . max( 0, $leadTimeMin ) . 'M' ) ) ) {
			throw new SlotConflict( 'lead_time' );
		}
		if ( $start > $anchor->add( new \DateInterval( 'P' . max( 0, $horizonDays ) . 'D' ) ) ) {
			throw new SlotConflict( 'horizon' );
		}
	}

	/**
	 * Whichever of the caller's clock and the wall clock is later.
	 *
	 * A caller passing a clock behind the real one must not be able to book into the past, and one
	 * passing a clock ahead of it is simply held to the stricter bound. `holdExpiresAt()` needs the
	 * same anchor for a related reason: the blocking predicate compares the stored expiry against
	 * the database's UTC_TIMESTAMP(), so a hold minted against a lagging clock holds nothing.
	 */
	private static function anchor( \DateTimeImmutable $nowUtc ): \DateTimeImmutable {
		return max( $nowUtc, new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) ) );
	}

	/**
	 * Server-computed chain geometry: the staff member is occupied for
	 * `duration` only - the processing gap that follows blocks nothing - and buffers widen the
	 * block range without moving the customer-facing times.
	 *
	 * @return array<string, mixed>
	 */
	private function planAppointment( AppointmentRequest $appointment ): array {
		$items       = array();
		$candidates  = array();
		$keys        = array();
		$total       = 0;
		$currency    = null;
		$modes       = array();
		$approval    = false;
		$holdHours   = 0;
		$offsetMin   = 0;
		$leadMin     = 0;
		$horizonDays = null;
		// Normalise to UTC first: adding minutes inside a DST-observing zone shifts the instant.
		$chainStart = $appointment->startUtc->setTimezone( new \DateTimeZone( 'UTC' ) );

		foreach ( $appointment->segments as $index => $choice ) {
			$service = $this->services->find( $choice->serviceId );
			if ( null === $service || ServiceType::Appointment->value !== $service['type'] || 'active' !== $service['status'] ) {
				// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped
				throw new SlotConflict( 'not_found', $index );
			}

			$geometry   = self::segmentGeometry( $service, $chainStart, $offsetMin );
			$offsetMin += (int) $geometry['advance_min'];

			// The same pool the availability read offers from, so a slot cannot be advertised by one
			// path and refused by the other: active staff only, narrowed by `reservant/chain/candidates`.
			$eligible          = $this->eligibility->forSegment( $choice->serviceId, $choice->resourceId, $index );
			$segmentCandidates = null === $choice->resourceId ? $eligible : array( $choice->resourceId );

			$items[]      = array(
				'service_id'          => (int) $service['id'],
				'resource_id'         => null, // Chosen under the lock, never before.
				'occurrence_id'       => null,
				'start_utc'           => $geometry['start_utc'],
				'end_utc'             => $geometry['end_utc'],
				'block_start_utc'     => $geometry['block_start_utc'],
				'block_end_utc'       => $geometry['block_end_utc'],
				'processing_ends_utc' => $geometry['processing_ends_utc'],
				'seats'               => 1,
				'seat_claim'          => null,
				'price_minor'         => (int) $service['price_minor'],
			);
			$candidates[] = $segmentCandidates;

			foreach ( $segmentCandidates as $resourceId ) {
				foreach ( LockKey::daysTouched( $geometry['block_start_utc'], $geometry['block_end_utc'] ) as $day ) {
					$keys[] = LockKey::resourceDay( $resourceId, $day );
				}
			}

			// The whole chain must satisfy every segment's booking window: the longest notice and
			// the nearest horizon win.
			$leadMin     = max( $leadMin, (int) $service['lead_time_min'] );
			$horizonDays = null === $horizonDays ? (int) $service['horizon_days'] : min( $horizonDays, (int) $service['horizon_days'] );

			$total   += (int) $service['price_minor'];
			$currency = self::mergeCurrency( $currency, (string) $service['currency'] );
			$modes[]  = (string) $service['payment_mode'];
			if ( 1 === (int) $service['requires_approval'] ) {
				$approval  = true;
				$holdHours = max( $holdHours, (int) $service['approval_hold_hours'] );
			}
		}

		return array(
			'items'               => $items,
			'candidates'          => $candidates,
			'keys'                => $keys,
			'total_minor'         => $total,
			'currency'            => (string) $currency,
			'payment_mode'        => self::dominantMode( $modes ),
			'requires_approval'   => $approval,
			'approval_hold_hours' => $holdHours,
			'lead_time_min'       => $leadMin,
			'horizon_days'        => (int) $horizonDays,
		);
	}

	/** @return array<string, mixed> */
	private function planEvent( EventRequest $event ): array {
		$occurrence = $this->occurrences->find( $event->occurrenceId );
		if ( null === $occurrence ) {
			throw new SlotConflict( 'not_found' );
		}
		$service = $this->services->find( (int) $occurrence['service_id'] );
		if ( null === $service || ServiceType::Event->value !== $service['type'] || 'active' !== $service['status'] ) {
			throw new SlotConflict( 'not_found' );
		}

		$price = (int) $service['price_minor'];
		$base  = array(
			'service_id'          => (int) $service['id'],
			'resource_id'         => null,
			'occurrence_id'       => (int) $occurrence['id'],
			'start_utc'           => (string) $occurrence['start_utc'],
			'end_utc'             => (string) $occurrence['end_utc'],
			'block_start_utc'     => (string) $occurrence['start_utc'],
			'block_end_utc'       => (string) $occurrence['end_utc'],
			'processing_ends_utc' => null,
			'seat_claim'          => null,
		);

		if ( array() !== $event->seatIds ) {
			// Assigned grid: one item per seat so the unique index can backstop each claim.
			$items = array();
			foreach ( $event->seatIds as $seatId ) {
				$items[] = array(
					'seats'       => 1,
					'price_minor' => $price,
					'seat_claim'  => $seatId,
				) + $base;
			}
		} elseif ( null !== $service['seat_map_id'] ) {
			// Grid with no seats named: the house will assign (see `assignSeats()`). The same
			// per-seat shape as above, travelling with `seat_claim` null until the occurrence lock
			// is held - the exact way appointment items travel with `resource_id` null until
			// `assignResources()` fills them in. N items at the BASE price each, never one at
			// N * base: for either grid arm these plan-time prices are a preview, re-resolved
			// per claimed seat under the lock (`priceSeats()`) where zone surcharges land.
			$items = array_fill(
				0,
				$event->seats,
				$base + array(
					'seats'       => 1,
					'price_minor' => $price,
				)
			);
		} else {
			// Capacity-only: one item carrying every seat.
			$items = array(
				$base + array(
					'seats'       => $event->seats,
					'price_minor' => $price * $event->seats,
				),
			);
		}

		return array(
			'items'               => $items,
			'candidates'          => array(),
			'keys'                => array( LockKey::occurrence( (int) $occurrence['id'] ) ),
			'total_minor'         => $price * $event->seats,
			'currency'            => (string) $service['currency'],
			'payment_mode'        => self::dominantMode( array( (string) $service['payment_mode'] ) ),
			'requires_approval'   => 1 === (int) $service['requires_approval'],
			'approval_hold_hours' => (int) $service['approval_hold_hours'],
		);
	}

	/**
	 * The TTL is enforced by the DB clock (the blocking predicate compares against
	 * UTC_TIMESTAMP()), so the hold is anchored to whichever clock is later: a lagging injected
	 * "now" would otherwise mint a hold that is already dead. In production the two coincide.
	 */
	private function holdExpiresAt( BookingStatus $status, \DateTimeImmutable $nowUtc, int $approvalHoldHours ): string {
		$anchor = self::anchor( $nowUtc );
		if ( BookingStatus::AwaitingApproval === $status ) {
			// The per-service `approval_hold_hours` column wins; behind it sits the site-wide
			// `approval_ttl_hours` setting, not a hardcoded 48. They are the same quantity -
			// `awaiting_approval` is the owner-decision window, default 48 h - and `Settings`
			// already defaults it to 48, so the shipped behaviour is unchanged while the settings
			// screen's own field now actually governs a service that stores no window of its own.
			$hours = $approvalHoldHours > 0 ? $approvalHoldHours : Settings::make()->approvalTtlHours();
			return self::sql( $anchor->add( new \DateInterval( 'PT' . max( 1, $hours ) . 'H' ) ) );
		}
		$minutes = (int) apply_filters( 'reservant/hold_ttl_minutes', Settings::make()->checkoutTtlMin() );
		return self::sql( $anchor->add( new \DateInterval( 'PT' . max( 1, $minutes ) . 'M' ) ) );
	}

	private static function mergeCurrency( ?string $current, string $next ): string {
		if ( null !== $current && $current !== $next ) {
			throw new \RuntimeException( 'currency_mismatch' );
		}
		return $next;
	}

	/**
	 * Highest-precedence mode wins: online > onsite > free.
	 *
	 * @param list<string> $modes
	 */
	private static function dominantMode( array $modes ): string {
		if ( in_array( PaymentMode::Online->value, $modes, true ) ) {
			return PaymentMode::Online->value;
		}
		if ( in_array( PaymentMode::Onsite->value, $modes, true ) ) {
			return PaymentMode::Onsite->value;
		}
		return PaymentMode::Free->value;
	}

	private static function roundUp( int $minutes, int $granularity ): int {
		return (int) ( ceil( $minutes / $granularity ) * $granularity );
	}

	private static function granularity(): int {
		return max( 1, (int) apply_filters( 'reservant/granularity_min', self::DEFAULT_GRANULARITY ) );
	}

	private static function sql( \DateTimeImmutable $moment ): string {
		return $moment->setTimezone( new \DateTimeZone( 'UTC' ) )->format( 'Y-m-d H:i:s' );
	}
}

<?php
declare( strict_types=1 );

namespace Reservant\Rest\Admin;

use Reservant\Domain\Enum\ServiceType;
use Reservant\Infrastructure\Db\LockKey;
use Reservant\Infrastructure\Db\LockManager;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Infrastructure\Db\TransactionRunner;
use Reservant\Rest\Errors;
use Reservant\Rest\Input;

/**
 * `reservant/v1/admin/occurrences` CRUD: the fixed dates an event service runs on.
 *
 * DELETE is a soft cancel (`OccurrenceRepository::cancel()`), never a physical row delete - unlike
 * the catalog's `referenced` guard on services/resources, which refuses deletion outright.
 * An occurrence's row must survive for any booking that already names it, cancelled or not.
 *
 * Two independent guard rails, not one, and that independence is deliberate rather than an
 * oversight (stated naively as `activeBookingCount>0 -> referenced` and
 * `capacity below booked -> capacity`, which would collapse into a single unreachable branch if the
 * first blocked every edit: `booked` is always <= the count `activeBookingCount()` reports, since
 * both read the same blocking predicate, so "booked > 0" already implies "activeBookingCount > 0"):
 *
 *  - `referenced` (409) blocks only a RESCHEDULE (`start_utc`/`end_utc` in the patch) while any
 *    booking actively holds the occurrence - moving the date out from under seated attendees is
 *    refused outright; the admin must cancel those bookings first.
 *  - `capacity` (409) blocks only shrinking `capacity` below the seats already taken. Growing
 *    capacity, or editing it with nothing booked, is always allowed - even on an occurrence with
 *    other active bookings, as long as the edit itself does not touch the schedule.
 *
 * A seat-mapped occurrence's capacity is derived from its service's seat map, never trusted from the
 * client: POST silently overrides whatever `capacity` was sent, and PUT rejects any attempt to touch
 * `capacity` at all with 400 `bad_request` rather than silently letting it diverge from the grid -
 * `HoldBooking::validateEvent()` enforces `capacity` as the hard seat ceiling for grid bookings too,
 * so a diverged value would either strand real seats or admit more claims than the grid has cells for.
 *
 * Guard checks run twice per write - once outside any transaction for a fast, ordinary refusal, and
 * again inside the transaction immediately before the write - mirroring
 * `ServicesAdminController::destroy()`.
 *
 * The recheck is only worth anything under the occurrence mutex, so the transaction's FIRST
 * statement is `LockManager::acquire( LockKey::occurrence( $id ) )` and the guards read after it.
 * Both guards are plain non-locking SELECTs; on their own they close nothing, because the row an
 * admin edit contends with is written by `HoldBooking`, which takes the occurrence row itself
 * `FOR UPDATE` - the occurrence row is the mutex for event items.
 * Unlocked, the sequence "read 8 of 50 booked -> shrink capacity to 10" interleaves with a hold
 * that reads the same 50, sells 20 more seats and commits first: the edit is not blocked by it and
 * cannot see it, and the occurrence lands on capacity 10 with 28 seats sold - permanently, since
 * `activeBookingCount() > 0` then refuses every further edit. Locking first also fixes the read
 * itself: InnoDB assigns this transaction's REPEATABLE READ snapshot at its first CONSISTENT read,
 * which is now the guard query after the lock, so the guards see everything the rival hold
 * committed rather than a snapshot predating it.
 *
 * Lock order is unchanged by this and must stay that way: occurrences/resource_days are always
 * taken BEFORE bookings rows (`HoldBooking` -> `LockManager::acquire()` then
 * `reapExpiredTouching()`'s `FOR UPDATE`; `CancelBooking`/`ExpireHolds`/`ApproveBooking`/
 * `RejectBooking` likewise). These two writes lock the occurrence and no booking row at all, so
 * they sit inside that partial order rather than extending it.
 */
final class OccurrencesAdminController {

	private const DATETIME_PATTERN = '/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?Z?$/';

	/** The longest run `createBatch()` will file in one request. Its docblock says why there is a ceiling. */
	private const MAX_BATCH = 200;

	public function __construct( private readonly \wpdb $db ) {}

	/** GET /admin/occurrences?service_id= */
	public function index( \WP_REST_Request $request ): \WP_REST_Response {
		$serviceId = (int) $request->get_param( 'service_id' );
		$rows      = ( new OccurrenceRepository( $this->db ) )->forService( $serviceId );
		return new \WP_REST_Response(
			array(
				'occurrences' => array_map(
					static fn ( array $row ): array => self::present( $row, (int) $row['booked'] ),
					$rows
				),
			)
		);
	}

	/** POST /admin/occurrences - event services only; capacity is derived, not trusted, on a seat-mapped one. */
	public function create( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$serviceId = Input::posInt( $request->get_param( 'service_id' ) );
		if ( null === $serviceId ) {
			return Errors::badRequest( __( '"service_id" must be a positive integer.', 'reservant' ) );
		}
		$service = ( new ServiceRepository( $this->db ) )->find( $serviceId );
		if ( null === $service ) {
			return Errors::badRequest( __( 'No such service.', 'reservant' ) );
		}
		if ( ServiceType::Event->value !== $service['type'] ) {
			return Errors::badRequest( __( 'Occurrences may only be created for event services.', 'reservant' ) );
		}

		try {
			$startUtc = self::utcDateTime( Input::text( $request->get_param( 'start_utc' ) ), 'start_utc' );
			$endUtc   = self::utcDateTime( Input::text( $request->get_param( 'end_utc' ) ), 'end_utc' );
		} catch ( \InvalidArgumentException $exception ) {
			return Errors::badRequest( $exception->getMessage() );
		}
		if ( $endUtc <= $startUtc ) {
			return Errors::badRequest( __( '"end_utc" must be after "start_utc".', 'reservant' ) );
		}

		$repo      = new OccurrenceRepository( $this->db );
		$seatMapId = null === $service['seat_map_id'] ? null : (int) $service['seat_map_id'];
		if ( null !== $seatMapId ) {
			// Derived from the grid, not the client - see the class docblock.
			$capacity = count( $repo->validSeatIds( $seatMapId ) );
		} else {
			$capacity = Input::posInt( $request->get_param( 'capacity' ) );
			if ( null === $capacity ) {
				return Errors::badRequest( __( '"capacity" must be a positive integer.', 'reservant' ) );
			}
		}

		$id = $repo->insert(
			array(
				'service_id' => $serviceId,
				'start_utc'  => $startUtc->format( 'Y-m-d H:i:s' ),
				'end_utc'    => $endUtc->format( 'Y-m-d H:i:s' ),
				'capacity'   => $capacity,
			)
		);
		// A freshly inserted occurrence has no booking items yet - 0 is exact, not a placeholder.
		return new \WP_REST_Response( self::present( (array) $repo->find( $id ), 0 ), 201 );
	}

	/**
	 * POST /admin/occurrences/batch - N occurrences in one transaction, all or nothing.
	 *
	 * The repeat an owner picks in the admin ("every Tuesday until 2027", or the three loose dates
	 * of a short course) is expanded to explicit dates BY THE CLIENT, and this route only ever
	 * receives the finished list. Nothing here knows what a recurrence is, and nothing in the schema
	 * does either: the rows land independent and indistinguishable from ones typed one at a time,
	 * which keeps "edit or cancel a single date of a run" a question `update()`/`destroy()` have
	 * already answered rather than a new one. Recurring BOOKINGS stay a v1
	 * non-goal; this is data entry, and that flatness is exactly the difference.
	 *
	 * Expanding on the client is also what lets the drawer show the dates BEFORE committing. A
	 * server-side rule would need a second dry-run route answering the same question, and two
	 * copies of a calendar walk that must agree exactly or the preview lies about what it is going
	 * to do. The DST correctness that walk needs is already `siteToUtc`'s and pinned by its own
	 * tests: what arrives here is the same explicit UTC instants a single POST carries.
	 *
	 * All or nothing, because the alternative on a 70-date season is 43 rows and an error toast,
	 * leaving the owner to work out which 27 are missing. Every entry is validated BEFORE the
	 * transaction opens, so an ordinary refusal costs no write at all.
	 *
	 * Two rules are deliberately NOT enforced. A date that duplicates an occurrence the service
	 * already has is accepted, because the single POST accepts one too and a route that is
	 * "`create()`, N times, atomically" must not quietly hold a stricter contract than the thing it
	 * repeats - the drawer's preview is where clashes are flagged and unticked. And capacity is per
	 * RUN, not per entry, because one shared number is the only shape a preview can honestly show.
	 *
	 * No mutex, exactly like `create()`: brand-new rows no booking can name yet contend with
	 * nothing, so the lock order set out in the class docblock is untouched.
	 */
	public function createBatch( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$serviceId = Input::posInt( $request->get_param( 'service_id' ) );
		if ( null === $serviceId ) {
			return Errors::badRequest( __( '"service_id" must be a positive integer.', 'reservant' ) );
		}
		$service = ( new ServiceRepository( $this->db ) )->find( $serviceId );
		if ( null === $service ) {
			return Errors::badRequest( __( 'No such service.', 'reservant' ) );
		}
		if ( ServiceType::Event->value !== $service['type'] ) {
			return Errors::badRequest( __( 'Occurrences may only be created for event services.', 'reservant' ) );
		}

		$entries = $request->get_param( 'occurrences' );
		if ( ! is_array( $entries ) || array() === $entries ) {
			return Errors::badRequest( __( '"occurrences" must be a list of at least one date.', 'reservant' ) );
		}
		if ( count( $entries ) > self::MAX_BATCH ) {
			return Errors::badRequest(
				sprintf(
					/* translators: %d: the most occurrences one request may create. */
					__( 'That run is longer than %d dates. Shorten it and add the rest separately.', 'reservant' ),
					self::MAX_BATCH
				)
			);
		}

		$repo      = new OccurrenceRepository( $this->db );
		$seatMapId = null === $service['seat_map_id'] ? null : (int) $service['seat_map_id'];
		if ( null !== $seatMapId ) {
			// Derived from the grid, not the client - see the class docblock.
			$capacity = count( $repo->validSeatIds( $seatMapId ) );
		} else {
			$capacity = Input::posInt( $request->get_param( 'capacity' ) );
			if ( null === $capacity ) {
				return Errors::badRequest( __( '"capacity" must be a positive integer.', 'reservant' ) );
			}
		}

		// Every entry is checked before a single row is written, and each complaint carries its
		// position in the run so the owner can find the offending date in the preview they just
		// looked at. The positions count from 1, the way that list numbers them.
		$rows = array();
		foreach ( array_values( $entries ) as $index => $entry ) {
			if ( ! is_array( $entry ) ) {
				return Errors::badRequest(
					sprintf(
						/* translators: %d: position of the date within the run, counting from 1. */
						__( 'Date %d of this run is not an object with "start_utc" and "end_utc".', 'reservant' ),
						$index + 1
					)
				);
			}
			try {
				$startUtc = self::utcDateTime( Input::text( $entry['start_utc'] ?? '' ), 'start_utc' );
				$endUtc   = self::utcDateTime( Input::text( $entry['end_utc'] ?? '' ), 'end_utc' );
			} catch ( \InvalidArgumentException ) {
				// The parser's own sentence is dropped rather than pasted into this one: gluing two
				// translated fragments together is forbidden, and a
				// malformed instant here is a CLIENT bug, not something an owner typed.
				return Errors::badRequest(
					sprintf(
						/* translators: %d: position of the date within the run, counting from 1. */
						__( 'Date %d of this run does not carry a valid UTC start and end.', 'reservant' ),
						$index + 1
					)
				);
			}
			if ( $endUtc <= $startUtc ) {
				return Errors::badRequest(
					sprintf(
						/* translators: %d: position of the date within the run, counting from 1. */
						__( 'Date %d of this run ends before it starts.', 'reservant' ),
						$index + 1
					)
				);
			}
			$rows[] = array(
				'service_id' => $serviceId,
				'start_utc'  => $startUtc->format( 'Y-m-d H:i:s' ),
				'end_utc'    => $endUtc->format( 'Y-m-d H:i:s' ),
				'capacity'   => $capacity,
			);
		}

		try {
			$created = ( new TransactionRunner( $this->db ) )->run(
				function () use ( $rows ): array {
					$repo = new OccurrenceRepository( $this->db );
					$made = array();
					$seen = array();
					foreach ( $rows as $row ) {
						$id = $repo->insert( $row );
						// `wpdb::insert()` announces a failure by returning false, which the
						// repository does not forward - and `insert_id` then still holds the
						// PREVIOUS row's id, so a dropped row would otherwise be presented back as
						// a second copy of its predecessor. A repeated or absent id is that
						// failure and nothing else, and it takes the whole run down with it.
						if ( 0 === $id || isset( $seen[ $id ] ) ) {
							throw new \RuntimeException( 'create_conflict' );
						}
						$seen[ $id ] = true;
						$fresh       = $repo->find( $id );
						if ( null === $fresh ) {
							throw new \RuntimeException( 'create_conflict' );
						}
						// Freshly inserted rows have no booking items yet - 0 is exact, not a
						// placeholder (`present()` says why it is always passed in).
						$made[] = self::present( $fresh, 0 );
					}
					return $made;
				}
			);
		} catch ( \RuntimeException $exception ) {
			return Errors::failure( $exception );
		}

		return new \WP_REST_Response( array( 'occurrences' => $created ), 201 );
	}

	/** PUT /admin/occurrences/{id} - a partial patch of start_utc/end_utc/capacity; see the class docblock for the guard rails. */
	public function update( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$repo    = new OccurrenceRepository( $this->db );
		$id      = (int) $request->get_param( 'id' );
		$current = $repo->find( $id );
		if ( null === $current ) {
			return Errors::notFound();
		}

		try {
			$patch = self::sanitizePatch( $request );
		} catch ( \InvalidArgumentException $exception ) {
			return Errors::badRequest( $exception->getMessage() );
		}
		if ( array() === $patch ) {
			return new \WP_REST_Response( self::present( $current, $repo->blockingSeatSum( $id ) ) );
		}

		$service   = ( new ServiceRepository( $this->db ) )->find( (int) $current['service_id'] );
		$seatMapId = ( null !== $service && null !== $service['seat_map_id'] ) ? (int) $service['seat_map_id'] : null;
		if ( array_key_exists( 'capacity', $patch ) && null !== $seatMapId ) {
			return Errors::badRequest( __( 'Capacity is derived from the seat map on this occurrence; edit the map instead.', 'reservant' ) );
		}

		// Validated against the effective record (current row + patch), so a bare `{capacity:...}`
		// PUT never re-checks a start/end it did not touch (ServicesAdminController's own idiom).
		$effective = array_merge( $current, $patch );
		if ( strtotime( (string) $effective['end_utc'] ) <= strtotime( (string) $effective['start_utc'] ) ) {
			return Errors::badRequest( __( '"end_utc" must be after "start_utc".', 'reservant' ) );
		}

		$touchesSchedule = array_key_exists( 'start_utc', $patch ) || array_key_exists( 'end_utc', $patch );

		// The fast, non-transactional refusal - see the class docblock.
		$guardFailure = self::checkGuards( $repo, $id, $patch, $touchesSchedule );
		if ( null !== $guardFailure ) {
			return Errors::failure( $guardFailure );
		}

		try {
			$updated = ( new TransactionRunner( $this->db ) )->run(
				function () use ( $id, $patch, $touchesSchedule ): array {
					// The occurrence mutex FIRST, before anything reads: see the class docblock.
					// Nothing may run before this - a consistent read placed above it would pin the
					// transaction's snapshot to an instant before the rival hold committed.
					( new LockManager( $this->db ) )->acquire( array( LockKey::occurrence( $id ) ) );

					// A fresh repository instance, deliberately not the outer `$repo` - a genuinely
					// new read, not a reuse of the earlier result.
					$repo         = new OccurrenceRepository( $this->db );
					$guardFailure = self::checkGuards( $repo, $id, $patch, $touchesSchedule );
					if ( null !== $guardFailure ) {
						throw $guardFailure;
					}
					$repo->update( $id, $patch );
					$fresh = $repo->find( $id );
					if ( null === $fresh ) {
						throw new \RuntimeException( 'update_conflict' );
					}
					return $fresh;
				}
			);
		} catch ( \RuntimeException $exception ) {
			return Errors::failure( $exception );
		}

		return new \WP_REST_Response( self::present( $updated, ( new OccurrenceRepository( $this->db ) )->blockingSeatSum( $id ) ) );
	}

	/**
	 * DELETE /admin/occurrences/{id} - soft cancel; refused with 409 `referenced` while any booking
	 * actively holds the occurrence. See the class docblock for why this is a full block (unlike
	 * PUT's schedule-only one): cancelling erases the occurrence from every future-facing listing,
	 * which a capacity-only PUT never does.
	 */
	public function destroy( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$repo = new OccurrenceRepository( $this->db );
		$id   = (int) $request->get_param( 'id' );
		if ( null === $repo->find( $id ) ) {
			return Errors::notFound();
		}
		if ( $repo->activeBookingCount( $id ) > 0 ) {
			return Errors::failure( new \RuntimeException( 'referenced' ) );
		}

		try {
			$cancelled = ( new TransactionRunner( $this->db ) )->run(
				function () use ( $id ): bool {
					// The occurrence mutex FIRST - same reason as `update()`, worse ending: an
					// unlocked recheck lets a hold confirm microseconds before the occurrence it
					// just joined is cancelled out from under it.
					( new LockManager( $this->db ) )->acquire( array( LockKey::occurrence( $id ) ) );

					$repo = new OccurrenceRepository( $this->db );
					if ( $repo->activeBookingCount( $id ) > 0 ) {
						throw new \RuntimeException( 'referenced' );
					}
					return $repo->cancel( $id );
				}
			);
		} catch ( \RuntimeException $exception ) {
			return Errors::failure( $exception );
		}

		if ( ! $cancelled ) {
			return Errors::failure( new \RuntimeException( 'cancel_conflict' ) );
		}
		return new \WP_REST_Response( null, 204 );
	}

	/**
	 * Both PUT guards in one place so the outer fast check and the in-transaction recheck can never
	 * drift apart (the two calls must run the identical check).
	 *
	 * @param array<string, mixed> $patch
	 */
	private static function checkGuards( OccurrenceRepository $repo, int $id, array $patch, bool $touchesSchedule ): ?\RuntimeException {
		if ( $touchesSchedule && $repo->activeBookingCount( $id ) > 0 ) {
			return new \RuntimeException( 'referenced' );
		}
		if ( array_key_exists( 'capacity', $patch ) && (int) $patch['capacity'] < $repo->blockingSeatSum( $id ) ) {
			return new \RuntimeException( 'capacity' );
		}
		return null;
	}

	/**
	 * @return array<string, mixed>
	 * @throws \InvalidArgumentException
	 */
	private static function sanitizePatch( \WP_REST_Request $request ): array {
		$patch = array();
		foreach ( array( 'start_utc', 'end_utc', 'capacity' ) as $field ) {
			if ( ! $request->has_param( $field ) ) {
				continue;
			}
			$patch[ $field ] = 'capacity' === $field
				? self::posIntOrThrow( $request->get_param( $field ), $field )
				: self::utcDateTime( Input::text( $request->get_param( $field ) ), $field )->format( 'Y-m-d H:i:s' );
		}
		return $patch;
	}

	/** @throws \InvalidArgumentException */
	private static function posIntOrThrow( mixed $value, string $field ): int {
		$id = Input::posInt( $value );
		if ( null === $id ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in update(); never echoed. $field is always a literal.
			throw new \InvalidArgumentException( '"' . $field . '" must be a positive integer.' );
		}
		return $id;
	}

	/** @throws \InvalidArgumentException On anything but an explicit UTC wall-clock string. */
	private static function utcDateTime( string $value, string $field ): \DateTimeImmutable {
		if ( 1 !== preg_match( self::DATETIME_PATTERN, $value ) ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed. $field is always a literal.
			throw new \InvalidArgumentException( '"' . $field . '" must look like 2026-06-01 09:00:00 (UTC).' );
		}
		try {
			return new \DateTimeImmutable( str_replace( array( 'T', 'Z' ), array( ' ', '' ), $value ), new \DateTimeZone( 'UTC' ) );
		} catch ( \Exception $exception ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed. $field is always a literal.
			throw new \InvalidArgumentException( '"' . $field . '" is not a real date and time.' );
		}
	}

	/**
	 * `booked` is always given explicitly rather than read off the row: a
	 * `find()` row never carries it, and a `forService()` row's copy can be stale by the time a
	 * write elsewhere in the same request has run, so every call site passes a freshly computed
	 * count rather than let this method guess whether one is already on the row.
	 *
	 * @param array<string, mixed> $row
	 * @return array<string, mixed>
	 */
	private static function present( array $row, int $booked ): array {
		return array(
			'id'         => (int) $row['id'],
			'service_id' => (int) $row['service_id'],
			'start_utc'  => (string) $row['start_utc'],
			'end_utc'    => (string) $row['end_utc'],
			'capacity'   => (int) $row['capacity'],
			'booked'     => $booked,
			'status'     => (string) $row['status'],
		);
	}
}

<?php
declare( strict_types=1 );

namespace Reservant\Rest\Admin;

use Reservant\Application\Payment\Providers;
use Reservant\Domain\Enum\PaymentMode;
use Reservant\Domain\Enum\ServiceType;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\SeatMapRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Infrastructure\Db\TransactionRunner;
use Reservant\Licensing\Feature;
use Reservant\Licensing\SiteEntitlements;
use Reservant\Rest\Errors;
use Reservant\Rest\Input;

/**
 * `reservant/v1/admin/services` CRUD: the service catalog an appointment or event is
 * generated from. Handlers stay thin - sanitize the request into a column patch, validate the
 * *effective* record (current row merged with the patch, so a bare `{status:'inactive'}` PUT never
 * re-triggers a duration/capacity check against fields it did not touch - the guard rail "deactivate
 * is always allowed" falls out of that merge rather than needing a special case), then persist.
 *
 * DELETE is refused with 409 `referenced` (`Rest\Errors`) when any booking item -
 * of any status, past or present - names the service; the response steers the caller towards
 * `PUT {status:'inactive'}` instead, which is never blocked by that check.
 *
 * PUT carries one guard of its own: a CHANGE of `seat_map_id` is refused with 409 `seating_locked`
 * while any booking currently blocks the service (an event uses a seat map
 * or plain capacity, and it cannot switch once booked). Both directions are the same corruption:
 * adding a map to a booked capacity event answers `GET /occurrences/{id}/seats` with a grid whose
 * confirmed attendees hold no seat claims, and removing the map orphans every live claim while the
 * occurrence starts accepting capacity-only bookings beside them. `hasActiveBookings()` is the
 * predicate, NOT `isReferenced()`: a cancelled or expired booking must not freeze the setting
 * forever. See `switchesSeating()` for why this guard is change-based where the occurrences
 * controller's capacity guard is presence-based.
 *
 * A CHANGE of `type` is refused the same way, with 409 `type_locked`, on the same predicate and for
 * the same reason: event to appointment leaves the occurrences and the items claiming places on
 * them attached to a service that no longer has dates, and appointment to event leaves items
 * holding a resource on a service that no longer generates slots. Both are the corruption the
 * seating guard exists to prevent, one field over.
 *
 * Those two guards are about data integrity. A third refusal on this route is about LICENSING and
 * should not be read as one of them: a create, or an edit that CHANGES `type`, answers 403
 * `feature_required` when the site is not entitled to that booking type. This is the second half of
 * the entitlement boundary - `/admin/services` is SHARED, so route registration
 * cannot withhold it and the type arrives in the body - and it is narrower than the two above by
 * design, asking about change rather than presence so a site that has lost a module keeps full
 * control of the rows it made while it had one.
 */
final class ServicesAdminController {

	/** @var list<string> every column this endpoint may write - schema columns minus wc_product_id, which the WC bridge owns exclusively. */
	private const FIELDS = array(
		'name',
		'description',
		'type',
		'duration_min',
		'processing_time_min',
		'buffer_before_min',
		'buffer_after_min',
		'capacity',
		'seat_map_id',
		'price_minor',
		'currency',
		'payment_mode',
		'requires_approval',
		'approval_hold_hours',
		'on_approval_timeout',
		'cancel_window_hours',
		'reschedule_window_hours',
		'lead_time_min',
		'horizon_days',
		'status',
	);

	/** Mirrors the schema's own column defaults - only the subset `validateBusinessRules()` reads. */
	private const VALIDATION_DEFAULTS = array(
		'type'         => 'appointment',
		'duration_min' => 30,
		'capacity'     => 1,
		'seat_map_id'  => null,
	);

	public function __construct( private readonly \wpdb $db ) {}

	/** GET /admin/services */
	public function index( \WP_REST_Request $request ): \WP_REST_Response {
		$includeInactive = (bool) $request->get_param( 'include_inactive' );
		$repo            = new ServiceRepository( $this->db );
		$rows            = $repo->all( $includeInactive );
		// One catalog-wide query, not one per row - the listing is this presenter's hot caller.
		// The date summaries follow the same rule, one grouped query for all services.
		$bookedIds = $repo->idsWithActiveBookings();
		$summaries = ( new OccurrenceRepository( $this->db ) )->summariesByService( gmdate( 'Y-m-d H:i:s' ) );
		$mapNames  = $this->seatMapNames();
		return new \WP_REST_Response(
			array(
				'services' => array_map(
					static fn ( array $row ): array => self::present(
						$row,
						in_array( (int) $row['id'], $bookedIds, true ),
						self::dateSummaryFor( $row, $summaries ),
						$mapNames
					),
					$rows
				),
			)
		);
	}

	/** GET /admin/services/{id} */
	public function show( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$repo    = new ServiceRepository( $this->db );
		$service = $repo->find( (int) $request->get_param( 'id' ) );
		if ( null === $service ) {
			return Errors::notFound();
		}
		return new \WP_REST_Response(
			self::present( $service, $repo->hasActiveBookings( (int) $service['id'] ), $this->dateSummary( $service ), $this->seatMapNames() )
		);
	}

	/** POST /admin/services */
	public function create( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		try {
			$patch = self::sanitizeFields( $request );
		} catch ( \InvalidArgumentException $exception ) {
			return Errors::badRequest( $exception->getMessage() );
		}

		// `description` is optional on create, unlike `name` below - a caller that never sends it
		// gets the empty string, not a missing column. (The schema's `TEXT NOT NULL` carries no
		// SQL-level DEFAULT - confirmed dbDelta-stable without one, see Migrations.php - so this is
		// the one place that default is supplied.)
		$patch['description'] ??= '';

		if ( '' === trim( (string) ( $patch['name'] ?? '' ) ) ) {
			return Errors::badRequest( __( '"name" is required.', 'reservant' ) );
		}

		$values = array_merge( self::VALIDATION_DEFAULTS, $patch );

		$error = self::validateBusinessRules( $values );
		if ( null !== $error ) {
			return Errors::badRequest( $error );
		}

		// The second half of the entitlement boundary. This route is SHARED -
		// appointments own no route of their own - so registration cannot withhold it and the type
		// arrives in the body, which until now nothing checked. Read against the merged values
		// rather than the raw patch, because an omitted `type` still creates an appointment.
		$refusal = self::entitledToType( $values );
		if ( null !== $refusal ) {
			return $refusal;
		}

		$repo = new ServiceRepository( $this->db );
		$id   = $repo->insert( $patch );
		$this->mirror( $repo, $id );
		// A freshly created service has no bookings yet - `false` is exact, not a placeholder
		// (the occurrences controller's own idiom for a fresh row's booked count). The empty
		// summary map is exact the same way: nothing has filed a date on a row this new.
		$service = (array) $repo->find( $id );
		return new \WP_REST_Response( self::present( $service, false, self::dateSummaryFor( $service, array() ), $this->seatMapNames() ), 201 );
	}

	/**
	 * Resync the payment provider's mirror of this service and store whatever id it reports.
	 *
	 * Runs AFTER the row is written, on the freshly-read record, so the mirror is built from what
	 * was actually stored rather than from the patch - a partial PUT that changes only the price
	 * still needs the name, and the effective record is the only thing that has both.
	 *
	 * **A mirror failure must never fail the save.** The service row is already committed by the time
	 * this runs, so throwing would answer 500 for an edit that succeeded and invite a retry that
	 * changes nothing. It is reported on `reservant/error` and left for the next save (or the
	 * provider's own repair) to fix - the same post-commit reasoning `Notifications\Mailer` and
	 * `AuditLog::recordAfterCommit()` are built on.
	 */
	private function mirror( ServiceRepository $repo, int $id ): void {
		$service = $repo->find( $id );
		if ( null === $service ) {
			return;
		}
		try {
			$productId = Providers::get()->syncService( $service );
		} catch ( \Throwable $e ) {
			do_action( 'reservant/error', $e );
			return;
		}
		if ( (int) ( $service['wc_product_id'] ?? 0 ) !== (int) $productId ) {
			// `wc_product_id` is outside FIELDS - the bridge owns it, not the caller - so this is
			// the one write in this controller that does not come from a request parameter.
			$repo->update( $id, array( 'wc_product_id' => $productId ) );
		}
	}

	/** PUT /admin/services/{id} - a partial patch; only the given fields change. */
	public function update( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$repo    = new ServiceRepository( $this->db );
		$id      = (int) $request->get_param( 'id' );
		$current = $repo->find( $id );
		if ( null === $current ) {
			return Errors::notFound();
		}

		try {
			$patch = self::sanitizeFields( $request );
		} catch ( \InvalidArgumentException $exception ) {
			return Errors::badRequest( $exception->getMessage() );
		}

		if ( array_key_exists( 'name', $patch ) && '' === trim( (string) $patch['name'] ) ) {
			return Errors::badRequest( __( '"name" cannot be blank.', 'reservant' ) );
		}

		// Validated against the effective record (current row + patch), never the patch alone - see
		// the class docblock for why that is what makes a bare status-only PUT always succeed.
		$error = self::validateBusinessRules( array_merge( $current, $patch ) );
		if ( null !== $error ) {
			return Errors::badRequest( $error );
		}

		// The second half of the entitlement boundary, reached the other way in. An
		// EDIT acquires an unentitled type just as surely as a create does, and does not pass
		// through `create()` on the way. Asked on CHANGE rather than presence, following
		// `switchesSeating()` below and for the same reason: the Services drawer re-sends the whole
		// field set on every save, `type` included, and a site that has LOST a module still has to
		// be able to rename, reprice and deactivate the rows it made while it had one. A lapse
		// stops new sales; it does not unwind old ones.
		//
		// Ahead of `type_locked` because the two refusals are not the same size. `type_locked` is
		// temporary and names a remedy - cancel the bookings and the switch goes through - and
		// handing an owner that remedy for a switch their licence forbids either way sends them to
		// cancel real bookings for nothing.
		if ( self::switchesType( $current, $patch ) ) {
			$refusal = self::entitledToType( $patch );
			if ( null !== $refusal ) {
				return $refusal;
			}
		}

		// The fast, non-transactional refusal (the occurrences controller's idiom); the check that
		// decides runs again inside `persistPatch()`, under a fresh transaction snapshot.
		// `type` first: on a patch that changes both, the type is the larger claim and its sentence
		// is the one that explains the refusal.
		$lockedReason = null;
		if ( self::switchesType( $current, $patch ) ) {
			$lockedReason = 'type_locked';
		} elseif ( self::switchesSeating( $current, $patch ) ) {
			$lockedReason = 'seating_locked';
		}
		if ( null !== $lockedReason && $repo->hasActiveBookings( $id ) ) {
			return Errors::failure( new \RuntimeException( $lockedReason ) );
		}

		if ( array() !== $patch ) {
			try {
				$this->persistPatch( $repo, $id, $patch, $lockedReason );
			} catch ( \RuntimeException $exception ) {
				return Errors::failure( $exception );
			}
		}
		$this->mirror( $repo, $id );
		$service = (array) $repo->find( $id );
		return new \WP_REST_Response(
			self::present( $service, $repo->hasActiveBookings( $id ), $this->dateSummary( $service ), $this->seatMapNames() )
		);
	}

	/**
	 * Whether the patch CHANGES the service's effective `seat_map_id` - map added, map removed, or
	 * one map swapped for another. Equal values (both null included) are no switch at all.
	 *
	 * Change-based, deliberately diverging from `OccurrencesAdminController::update()`, which
	 * refuses a `capacity` field on a seat-mapped occurrence by mere PRESENCE. The two differ
	 * because their callers do: the Services drawer saves the FULL field set on every save
	 * (`ServicesScreen`'s `toPatch()` always carries `seat_map_id`), so refusing on presence would
	 * fail a bare re-save of an unchanged form - every edit to a booked event, seating-related or
	 * not - while the occurrences drawer never sends `capacity` for a seat-mapped occurrence, so
	 * presence alone is the honest signal THERE. Neither is a mistake.
	 *
	 * @param array<string, mixed> $current The row as stored - `seat_map_id` already int|null
	 *                                      (`ServiceRepository::castRow()`).
	 * @param array<string, mixed> $patch   The sanitized patch - `seat_map_id`, when present,
	 *                                      already int|null (`sanitizeField()`).
	 */
	private static function switchesSeating( array $current, array $patch ): bool {
		if ( ! array_key_exists( 'seat_map_id', $patch ) ) {
			return false;
		}
		return ( $current['seat_map_id'] ?? null ) !== $patch['seat_map_id'];
	}

	/**
	 * Whether the patch CHANGES the service's `type`. Change-based for exactly the reason
	 * `switchesSeating()` is: the Services drawer sends the full field set on every save, so
	 * refusing on presence would fail every edit to a booked service rather than the one edit that
	 * matters.
	 *
	 * @param array<string, mixed> $current The row as stored.
	 * @param array<string, mixed> $patch   The sanitized patch.
	 */
	private static function switchesType( array $current, array $patch ): bool {
		if ( ! array_key_exists( 'type', $patch ) ) {
			return false;
		}
		return ( $current['type'] ?? null ) !== $patch['type'];
	}

	/**
	 * Write the patch - plainly for an ordinary edit, but inside a transaction with a fresh
	 * recheck when it switches seating or type. The recheck mirrors `destroy()`'s
	 * in-transaction `referenced` recheck: under InnoDB REPEATABLE READ the
	 * fresh transaction's snapshot is established at its first read, so a booking a concurrent
	 * `HoldBooking` committed in the gap between `update()`'s outer check and here is seen, and the
	 * switch is refused before the write lands rather than after.
	 *
	 * @param array<string, mixed> $patch
	 * @param string|null          $lockedReason `seating_locked`, `type_locked`, or null when the
	 *                                           patch changes neither and needs no recheck.
	 * @throws \RuntimeException The given reason, when a rival booking appeared in that gap.
	 */
	private function persistPatch( ServiceRepository $repo, int $id, array $patch, ?string $lockedReason ): void {
		if ( null === $lockedReason ) {
			$repo->update( $id, $patch );
			return;
		}
		( new TransactionRunner( $this->db ) )->run(
			function () use ( $id, $patch, $lockedReason ): void {
				// A fresh repository instance, deliberately not the caller's - this is a genuinely
				// new read, not a reuse of the earlier result.
				$repo = new ServiceRepository( $this->db );
				if ( $repo->hasActiveBookings( $id ) ) {
					// A literal per arm rather than the variable itself: WPCS reads a variable
					// exception message as unescaped output, and every other throw in this
					// codebase is a literal too.
					throw match ( $lockedReason ) {
						'type_locked' => new \RuntimeException( 'type_locked' ),
						default       => new \RuntimeException( 'seating_locked' ),
					};
				}
				$repo->update( $id, $patch );
			}
		);
	}

	/**
	 * DELETE /admin/services/{id}.
	 *
	 * The cheap check happens first, outside any transaction, purely to give an ordinary caller a
	 * fast 404/409 without ever opening one. The check that actually matters runs again as the FIRST
	 * statement inside `TransactionRunner::run()` (the
	 * re-validate-under-lock pattern): under InnoDB REPEATABLE READ a fresh transaction's
	 * snapshot is established at its first read, so this recheck sees anything a concurrent
	 * `HoldBooking` committed in the gap between the outer check and here - a reference that appears
	 * in that window is caught before the physical delete runs, not after. The whole cascade (recheck,
	 * unlink, physical delete) is one transaction, so a mid-cascade failure rolls back rather than
	 * leaving link rows unlinked but the service still present, or vice versa.
	 *
	 * `ServiceRepository::delete()` reports whether a row was actually removed; a `false` here means
	 * the row vanished by some other path between the outer check and this point (or the DELETE
	 * itself failed) - either way it is surfaced as a failure, never folded into an unconditional 204.
	 */
	public function destroy( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		$repo = new ServiceRepository( $this->db );
		$id   = (int) $request->get_param( 'id' );
		if ( null === $repo->find( $id ) ) {
			return Errors::notFound();
		}
		if ( $repo->isReferenced( $id ) ) {
			return Errors::failure( new \RuntimeException( 'referenced' ) );
		}

		try {
			$deleted = ( new TransactionRunner( $this->db ) )->run(
				function () use ( $id ): bool {
					// A fresh repository instance, deliberately not the `$repo` used for the outer
					// check above: this is a genuinely new read, not a reuse of the earlier result.
					$repo = new ServiceRepository( $this->db );
					if ( $repo->isReferenced( $id ) ) {
						throw new \RuntimeException( 'referenced' );
					}
					// No FK constraints on reservant_service_resource - clear
					// this service's links explicitly rather than leave them dangling on a dead id.
					$resources = new ResourceRepository( $this->db );
					foreach ( $resources->idsForService( $id ) as $resourceId ) {
						$resources->unlinkService( $id, $resourceId );
					}
					return $repo->delete( $id );
				}
			);
		} catch ( \RuntimeException $exception ) {
			return Errors::failure( $exception );
		}

		if ( ! $deleted ) {
			return Errors::failure( new \RuntimeException( 'delete_conflict' ) );
		}
		return new \WP_REST_Response( null, 204 );
	}

	/**
	 * @return array<string, mixed>
	 * @throws \InvalidArgumentException
	 */
	private static function sanitizeFields( \WP_REST_Request $request ): array {
		$patch = array();
		foreach ( self::FIELDS as $field ) {
			if ( ! $request->has_param( $field ) ) {
				continue;
			}
			$patch[ $field ] = self::sanitizeField( $field, $request->get_param( $field ) );
		}
		return $patch;
	}

	/** @throws \InvalidArgumentException */
	private static function sanitizeField( string $field, mixed $value ): mixed {
		return match ( $field ) {
			'name' => sanitize_text_field( Input::text( $value ) ),
			// Prose, not a single line - `sanitize_textarea_field()` keeps line breaks that
			// `sanitize_text_field()` would collapse, same distinction the schema draws with `TEXT`
			// against every other column's `VARCHAR`.
			'description' => sanitize_textarea_field( Input::text( $value ) ),
			'type' => self::enumOrThrow( $value, array( ServiceType::Appointment->value, ServiceType::Event->value ), $field ),
			'duration_min', 'processing_time_min', 'buffer_before_min', 'buffer_after_min', 'capacity',
			'price_minor', 'approval_hold_hours', 'cancel_window_hours', 'reschedule_window_hours',
			'lead_time_min', 'horizon_days' => self::nonNegIntOrThrow( $value, $field ),
			'seat_map_id' => ( null === $value || '' === $value ) ? null : self::posIntOrThrow( $value, $field ),
			'currency' => self::currencyOrThrow( $value ),
			'payment_mode' => self::enumOrThrow( $value, array( PaymentMode::Free->value, PaymentMode::Online->value, PaymentMode::Onsite->value ), $field ),
			'requires_approval' => rest_sanitize_boolean( is_scalar( $value ) ? (string) $value : '' ) ? 1 : 0,
			'on_approval_timeout' => self::enumOrThrow( $value, array( 'expire', 'auto_approve' ), $field ),
			'status' => self::enumOrThrow( $value, array( 'active', 'inactive' ), $field ),
			default => throw new \InvalidArgumentException( 'Unsupported field.' ),
		};
	}

	/**
	 * Type in {appointment,event}; an appointment needs `duration_min` a positive multiple of the
	 * slot granularity, an event needs `capacity >= 1` or a `seat_map_id`.
	 *
	 * @param array<string, mixed> $effective
	 */
	private static function validateBusinessRules( array $effective ): ?string {
		$type = (string) ( $effective['type'] ?? ServiceType::Appointment->value );

		if ( ServiceType::Appointment->value === $type ) {
			$duration    = (int) ( $effective['duration_min'] ?? 0 );
			$granularity = self::granularity();
			if ( $duration <= 0 || 0 !== $duration % $granularity ) {
				return sprintf(
					/* translators: %d: the slot granularity in minutes. */
					__( '"duration_min" must be a positive multiple of %d.', 'reservant' ),
					$granularity
				);
			}
			return null;
		}

		$capacity  = (int) ( $effective['capacity'] ?? 0 );
		$seatMapId = $effective['seat_map_id'] ?? null;
		if ( $capacity < 1 && null === $seatMapId ) {
			return __( 'An event needs a capacity of at least 1, or a seat_map_id.', 'reservant' );
		}
		return null;
	}

	private static function granularity(): int {
		return max( 1, (int) apply_filters( 'reservant/granularity_min', 5 ) );
	}

	/** @throws \InvalidArgumentException */
	private static function posIntOrThrow( mixed $value, string $field ): int {
		$id = Input::posInt( $value );
		if ( null === $id ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed.
			throw new \InvalidArgumentException( self::fieldError( $field ) );
		}
		return $id;
	}

	/** @throws \InvalidArgumentException */
	private static function nonNegIntOrThrow( mixed $value, string $field ): int {
		if ( is_int( $value ) ) {
			if ( $value < 0 ) {
				// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed.
				throw new \InvalidArgumentException( self::fieldError( $field ) );
			}
			return $value;
		}
		if ( is_string( $value ) && 1 === preg_match( '/^\d+$/', $value ) ) {
			return (int) $value;
		}
		// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed.
		throw new \InvalidArgumentException( self::fieldError( $field ) );
	}

	/**
	 * @param list<string> $allowed
	 * @throws \InvalidArgumentException
	 */
	private static function enumOrThrow( mixed $value, array $allowed, string $field ): string {
		$str = sanitize_text_field( Input::text( $value ) );
		if ( ! in_array( $str, $allowed, true ) ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed.
			throw new \InvalidArgumentException( self::fieldError( $field ) );
		}
		return $str;
	}

	/** @throws \InvalidArgumentException */
	private static function currencyOrThrow( mixed $value ): string {
		$str = strtoupper( sanitize_text_field( Input::text( $value ) ) );
		if ( 1 !== preg_match( '/^[A-Z]{3}$/', $str ) ) {
			// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed.
			throw new \InvalidArgumentException( self::fieldError( 'currency' ) );
		}
		return $str;
	}

	private static function fieldError( string $field ): string {
		// phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- Caught in create()/update(); never echoed. $field is always a literal from self::FIELDS.
		return '"' . $field . '" is not valid.';
	}

	/**
	 * Refuses a booking type this site is not licensed for, or null when it may proceed.
	 *
	 * A type that is not one of the two is left alone: `validateBusinessRules()` owns that refusal
	 * and answers 400, which is the right answer for a malformed request. This method only ever
	 * speaks about features.
	 *
	 * @param array<string, mixed> $values The patch merged over `VALIDATION_DEFAULTS`.
	 */
	private static function entitledToType( array $values ): ?\WP_Error {
		$type = ServiceType::tryFrom( (string) ( $values['type'] ?? '' ) );
		if ( null === $type ) {
			return null;
		}

		$entitlements = SiteEntitlements::current( new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) ) );

		return $entitlements->allows( Feature::forType( $type ) ) ? null : Errors::featureRequired();
	}

	/**
	 * `dateSummaryFor()` for the handlers that hold ONE service (`show()`, `update()`), which run
	 * the grouped query themselves. The type check repeats before the query on purpose: for an
	 * appointment the answer is null regardless, so its detail fetch should not pay for a read of
	 * the occurrences table it cannot appear in.
	 *
	 * @param array<string, mixed> $service The row as stored.
	 * @return array{total: int, upcoming: int, next_start_utc: ?string}|null
	 */
	private function dateSummary( array $service ): ?array {
		if ( ServiceType::Event->value !== (string) ( $service['type'] ?? '' ) ) {
			return null;
		}
		return self::dateSummaryFor(
			$service,
			( new OccurrenceRepository( $this->db ) )->summariesByService( gmdate( 'Y-m-d H:i:s' ) )
		);
	}

	/**
	 * The service's slice of `OccurrenceRepository::summariesByService()`, or null for a service
	 * whose type has no dates to summarise. Null and the all-zero summary mean different things on
	 * the wire: an appointment generates its times and never files any, so it carries none of the
	 * three fields, while an event with nothing filed carries all three at zero - that is the "No
	 * dates yet" row, and folding an appointment in at zero would make the two indistinguishable.
	 *
	 * @param array<string, mixed> $service The row as stored.
	 * @param array<int, array{total: int, upcoming: int, next_start_utc: ?string}> $summaries
	 * @return array{total: int, upcoming: int, next_start_utc: ?string}|null
	 */
	private static function dateSummaryFor( array $service, array $summaries ): ?array {
		if ( ServiceType::Event->value !== (string) ( $service['type'] ?? '' ) ) {
			return null;
		}
		return $summaries[ (int) ( $service['id'] ?? 0 ) ] ?? array(
			'total'          => 0,
			'upcoming'       => 0,
			'next_start_utc' => null,
		);
	}

	/**
	 * `has_active_bookings` is computed by the caller, never a column: whether any booking
	 * currently blocks this service (`ServiceRepository::hasActiveBookings()`). It is what lets the
	 * Services drawer disable the seat map control - and say why - instead of offering a switch
	 * `update()` is going to refuse with `seating_locked`. Passed in rather than queried here so
	 * the LIST can answer it for the whole catalog in one query.
	 *
	 * `$dates` follows the same shape: the three derived occurrence fields the
	 * catalog row renders as "7 upcoming of 24" with the next date beneath, computed by
	 * `OccurrenceRepository::summariesByService()` in one grouped query and passed in here. Null
	 * means the fields do not apply to this service's type and are left off the payload entirely -
	 * see `dateSummaryFor()`. No default, so a call site has to say which it is.
	 *
	 * `$seatMapNames` follows the same shape once more: the seat-maps routes
	 * are withheld from a site whose addon lapsed while this route is shared, and the event detail
	 * page must still NAME the grid a mapped event sells against - so the name rides on the row,
	 * attached only when `seat_map_id` is set and the map still exists. A plain-capacity row
	 * carries no key at all, the absence-means-does-not-apply convention the date summaries set.
	 *
	 * @param array<string, mixed> $service
	 * @param array{total: int, upcoming: int, next_start_utc: ?string}|null $dates
	 * @param array<int, string> $seatMapNames
	 * @return array<string, mixed>
	 */
	private static function present( array $service, bool $hasActiveBookings, ?array $dates, array $seatMapNames ): array {
		$service['requires_approval']   = (bool) $service['requires_approval'];
		$service['has_active_bookings'] = $hasActiveBookings;
		if ( null !== $dates ) {
			$service['occurrences_total']    = $dates['total'];
			$service['occurrences_upcoming'] = $dates['upcoming'];
			$service['next_start_utc']       = $dates['next_start_utc'];
		}
		$mapId = $service['seat_map_id'] ?? null;
		if ( null !== $mapId && isset( $seatMapNames[ (int) $mapId ] ) ) {
			$service['seat_map_name'] = $seatMapNames[ (int) $mapId ];
		}
		return $service;
	}

	/**
	 * Every seat map's name by id, in one query - the listing is this presenter's hot caller, so
	 * a per-row lookup is off the table for the same reason `idsWithActiveBookings()`'s is.
	 *
	 * @return array<int, string>
	 */
	private function seatMapNames(): array {
		$names = array();
		foreach ( ( new SeatMapRepository( $this->db ) )->all() as $map ) {
			$names[ (int) $map['id'] ] = (string) $map['name'];
		}
		return $names;
	}
}

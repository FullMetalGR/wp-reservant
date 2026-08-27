<?php
declare( strict_types=1 );

namespace Reservant\Infrastructure\Db;

/** Thin \wpdb wrapper over reservant_occurrences. */
final class OccurrenceRepository {

	public function __construct( private readonly \wpdb $db ) {}

	/**
	 * @param array<string, mixed> $data
	 */
	public function insert( array $data ): int {
		$this->db->insert( "{$this->db->prefix}reservant_occurrences", $data );
		return (int) $this->db->insert_id;
	}

	/**
	 * @return array<string, mixed>|null
	 */
	public function find( int $id ): ?array {
		$p   = $this->db->prefix;
		$row = $this->db->get_row(
			$this->db->prepare( "SELECT * FROM {$p}reservant_occurrences WHERE id = %d", $id ), // phpcs:ignore WordPress.DB.PreparedSQL
			ARRAY_A
		);
		if ( null === $row ) {
			return null;
		}
		foreach ( array( 'id', 'service_id', 'capacity', 'booked_seats' ) as $column ) {
			if ( isset( $row[ $column ] ) ) {
				$row[ $column ] = (int) $row[ $column ];
			}
		}
		return $row;
	}

	/**
	 * Active occurrences of one event service whose start falls in the half-open window.
	 *
	 * @return list<array<string, mixed>>
	 */
	public function findForService( int $serviceId, string $fromUtc, string $toUtc ): array {
		$p    = $this->db->prefix;
		$rows = $this->db->get_results(
			$this->db->prepare(
				"SELECT id, service_id, start_utc, end_utc, capacity, status
				 FROM {$p}reservant_occurrences
				 WHERE service_id = %d AND status = 'active' AND start_utc >= %s AND start_utc < %s
				 ORDER BY start_utc ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$serviceId,
				$fromUtc,
				$toUtc
			),
			ARRAY_A
		);
		return array_map(
			static function ( array $row ): array {
				foreach ( array( 'id', 'service_id', 'capacity' ) as $column ) {
					$row[ $column ] = (int) $row[ $column ];
				}
				return $row;
			},
			$rows
		);
	}

	/**
	 * Active occurrences of ANY event service overlapping the window, joined to their service name
	 * (the admin calendar's `occurrences` list, always shown regardless of the
	 * resource scoping applied to `bookings`: an occurrence names no staff member).
	 *
	 * @return list<array<string, mixed>>
	 */
	public function findInRange( string $fromUtc, string $toUtc ): array {
		$p    = $this->db->prefix;
		$rows = $this->db->get_results(
			$this->db->prepare(
				"SELECT o.id, o.service_id, s.name AS service_name, o.start_utc, o.end_utc, o.capacity
				 FROM {$p}reservant_occurrences o
				 JOIN {$p}reservant_services s ON s.id = o.service_id
				 WHERE o.status = 'active' AND o.start_utc < %s AND o.end_utc > %s
				 ORDER BY o.start_utc ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$toUtc,
				$fromUtc
			),
			ARRAY_A
		);
		return array_map(
			static function ( array $row ): array {
				foreach ( array( 'id', 'service_id', 'capacity' ) as $column ) {
					$row[ $column ] = (int) $row[ $column ];
				}
				return $row;
			},
			$rows
		);
	}

	/**
	 * The seat ids a customer may claim on a map. Every stored row is claimable since the grid
	 * editor landed - an aisle or a blocked cell is an absent tile, not a row of another kind.
	 *
	 * @return list<int> ascending
	 */
	public function validSeatIds( int $seatMapId ): array {
		$p   = $this->db->prefix;
		$ids = $this->db->get_col(
			$this->db->prepare(
				"SELECT id FROM {$p}reservant_seats WHERE seat_map_id = %d ORDER BY id ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$seatMapId
			)
		);
		return array_map( 'intval', $ids );
	}

	/**
	 * `validSeatIds()` with the geometry and the price data the house assigner orders by: reading
	 * order (`sort_row`, then `sort_col`), so "the first free run" names the same seats on every
	 * call and an assignment failure reproduces in tests, plus each seat's zone modifier so the
	 * assigner can put the cheapest tier first (`HoldBooking::assignSeats()`). The surcharge is
	 * NOT resolved here - percent needs the service's base price, which is the caller's fact.
	 *
	 * @return list<array{id: int, sort_row: int, sort_col: int, zone_kind: string|null, zone_amount: int|null}>
	 */
	public function claimableSeats( int $seatMapId ): array {
		$p    = $this->db->prefix;
		$rows = $this->db->get_results(
			$this->db->prepare(
				"SELECT s.id, s.sort_row, s.sort_col, z.kind AS zone_kind, z.amount AS zone_amount
				 FROM {$p}reservant_seats s
				 LEFT JOIN {$p}reservant_seat_map_zones z ON z.id = s.zone_id
				 WHERE s.seat_map_id = %d
				 ORDER BY s.sort_row ASC, s.sort_col ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$seatMapId
			),
			ARRAY_A
		);
		return array_map(
			static fn ( array $row ): array => array(
				'id'          => (int) $row['id'],
				'sort_row'    => (int) $row['sort_row'],
				'sort_col'    => (int) $row['sort_col'],
				'zone_kind'   => null === $row['zone_kind'] ? null : (string) $row['zone_kind'],
				'zone_amount' => null === $row['zone_amount'] ? null : (int) $row['zone_amount'],
			),
			$rows
		);
	}

	/**
	 * Re-derives every occurrence's capacity for every service pointing at one seat map - the
	 * grid editor's save calls this inside its transaction so a resized map cannot leave a
	 * future occurrence advertising the old seat count. Safe by construction: an editable map
	 * has no blocking claims (`SeatMapRepository::hasClaims()` guards the save), and a mapped
	 * service's bookings block only through claims, so nothing booked can be stranded by the new
	 * number.
	 *
	 * @throws \RuntimeException `lock_unavailable` when the update failed at the DB level.
	 */
	public function rederiveCapacityForMap( int $seatMapId, int $capacity ): void {
		$p  = $this->db->prefix;
		$ok = $this->db->query(
			$this->db->prepare(
				"UPDATE {$p}reservant_occurrences o
				 INNER JOIN {$p}reservant_services s ON s.id = o.service_id
				 SET o.capacity = %d
				 WHERE s.seat_map_id = %d", // phpcs:ignore WordPress.DB.PreparedSQL
				$capacity,
				$seatMapId
			)
		);
		if ( false === $ok ) {
			throw new \RuntimeException( 'lock_unavailable' );
		}
	}

	/** COALESCE(SUM(i.seats),0) over items joined to bookings passing the blocking predicate. */
	public function blockingSeatSum( int $occurrenceId ): int {
		$p   = $this->db->prefix;
		$sum = $this->db->get_var(
			$this->db->prepare(
				"SELECT COALESCE(SUM(i.seats), 0)
				 FROM {$p}reservant_booking_items i
				 INNER JOIN {$p}reservant_bookings b ON b.id = i.booking_id
				 WHERE i.occurrence_id = %d
				 AND " . BookingRepository::BLOCKING_SQL, // phpcs:ignore WordPress.DB.PreparedSQL
				$occurrenceId
			)
		);
		return (int) $sum;
	}

	/**
	 * `blockingSeatSum()` for a whole list, in one query - the availability endpoint asks about
	 * every occurrence in a window and must not do that one round trip at a time.
	 *
	 * @param list<int> $occurrenceIds
	 * @return array<int, int> keyed by occurrence id, zero-filled
	 */
	public function blockingSeatSums( array $occurrenceIds ): array {
		$occurrenceIds = array_values( array_unique( $occurrenceIds ) );
		$sums          = array_fill_keys( $occurrenceIds, 0 );
		if ( array() === $occurrenceIds ) {
			return $sums;
		}
		$p    = $this->db->prefix;
		$in   = implode( ',', array_map( 'intval', $occurrenceIds ) );
		$rows = $this->db->get_results(
			"SELECT i.occurrence_id, COALESCE(SUM(i.seats), 0) AS taken
			 FROM {$p}reservant_booking_items i
			 INNER JOIN {$p}reservant_bookings b ON b.id = i.booking_id
			 WHERE i.occurrence_id IN ({$in})
			 AND " . BookingRepository::BLOCKING_SQL . '
			 GROUP BY i.occurrence_id', // phpcs:ignore WordPress.DB.PreparedSQL
			ARRAY_A
		);
		foreach ( $rows as $row ) {
			$sums[ (int) $row['occurrence_id'] ] = (int) $row['taken'];
		}
		return $sums;
	}

	/**
	 * Blocking claims only (seat_claim IS NOT NULL).
	 *
	 * @return list<int>
	 */
	public function claimedSeatIds( int $occurrenceId ): array {
		$p   = $this->db->prefix;
		$ids = $this->db->get_col(
			$this->db->prepare(
				"SELECT i.seat_claim
				 FROM {$p}reservant_booking_items i
				 INNER JOIN {$p}reservant_bookings b ON b.id = i.booking_id
				 WHERE i.occurrence_id = %d
				 AND i.seat_claim IS NOT NULL
				 AND " . BookingRepository::BLOCKING_SQL, // phpcs:ignore WordPress.DB.PreparedSQL
				$occurrenceId
			)
		);
		return array_map( 'intval', $ids );
	}

	/**
	 * Every occurrence of one service, any status, admin listing order - not
	 * `findForService()`'s customer-facing `status = 'active'` window filter, since the admin needs
	 * to see a cancelled occurrence too. `booked` is `blockingSeatSum()` per row via one batched
	 * query (`blockingSeatSums()`), never the stale `booked_seats` column.
	 *
	 * @return list<array<string, mixed>>
	 */
	public function forService( int $serviceId ): array {
		$p    = $this->db->prefix;
		$rows = $this->db->get_results(
			$this->db->prepare(
				"SELECT id, service_id, start_utc, end_utc, capacity, status
				 FROM {$p}reservant_occurrences
				 WHERE service_id = %d
				 ORDER BY start_utc ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$serviceId
			),
			ARRAY_A
		);
		$rows = array_map(
			static function ( array $row ): array {
				foreach ( array( 'id', 'service_id', 'capacity' ) as $column ) {
					$row[ $column ] = (int) $row[ $column ];
				}
				return $row;
			},
			$rows
		);
		$sums = $this->blockingSeatSums( array_column( $rows, 'id' ) );
		return array_map(
			static function ( array $row ) use ( $sums ): array {
				$row['booked'] = $sums[ $row['id'] ] ?? 0;
				return $row;
			},
			$rows
		);
	}

	/**
	 * A partial column update - only the given fields change (mirrors
	 * `ServiceRepository::update()`).
	 *
	 * **Checked**, because it runs inside the occurrence-mutex transaction and its caller
	 * (`Rest\Admin\OccurrencesAdminController::update()`) re-reads the row straight afterwards and
	 * presents it. A silently failed UPDATE therefore returned the UNCHANGED row with a 200: the owner
	 * is told the edit applied while the database still holds the old value. Zero rows is honest here
	 * - writing the values a row already holds legitimately affects nothing - so only `false` refuses.
	 *
	 * @param array<string, mixed> $fields
	 * @throws \RuntimeException `lock_unavailable` when the update failed at the DB level.
	 */
	public function update( int $id, array $fields ): void {
		if ( array() === $fields ) {
			return;
		}
		$ok = $this->db->update( "{$this->db->prefix}reservant_occurrences", $fields, array( 'id' => $id ) );
		if ( false === $ok ) {
			throw new \RuntimeException( 'lock_unavailable' );
		}
	}

	/**
	 * Soft-cancel: `status = 'cancelled'`, never a physical delete - a cancelled
	 * occurrence's row must survive for any booking history that already names it, unlike the
	 * catalog's `referenced` guard on services/resources, which refuses deletion outright instead.
	 * `WHERE status <> 'cancelled'` doubles as the affected-rows idempotency check the caller relies
	 * on: cancelling an already-cancelled row reports zero rows changed,
	 * exactly like `ServiceRepository::delete()` reports `false` on a second call.
	 */
	public function cancel( int $id ): bool {
		$p      = $this->db->prefix;
		$result = $this->db->query(
			$this->db->prepare(
				"UPDATE {$p}reservant_occurrences SET status = 'cancelled' WHERE id = %d AND status <> 'cancelled'", // phpcs:ignore WordPress.DB.PreparedSQL
				$id
			)
		);
		return is_int( $result ) && $result > 0;
	}

	/**
	 * Per-service date summary for the whole catalog in one grouped query:
	 * how many occurrences a service has, how many still lie ahead of `$nowUtc`, and the start of
	 * the nearest one - the three facts `ServicesAdminController::present()` folds into a service
	 * payload as `occurrences_total` / `occurrences_upcoming` / `next_start_utc`. Grouped rather
	 * than per service for the reason `blockingSeatSums()` is batched: the catalog listing asks
	 * about every service at once and must not do that one round trip at a time.
	 *
	 * `start_utc >= $nowUtc` is the same boundary `findForService()` gives the public window, so
	 * "upcoming" here and "bookable" there cannot drift apart, and `next_start_utc` is the MIN over
	 * that same predicate - it never points at a date that has already begun.
	 *
	 * Cancelled occurrences are outside every figure here, `total` included. `cancel()` is a soft
	 * UPDATE, so a called-off occurrence sits in this table forever; a summary counts what still
	 * stands, and "0 upcoming of 24" must mean the same thing whether the season finished or was
	 * called off. The detail page still lists cancelled rows - that is `forService()`, which
	 * deliberately takes any status.
	 *
	 * A service with no occurrence rows has no entry in the result; the caller supplies the
	 * all-zero summary, the way `blockingSeatSums()` callers zero-fill.
	 *
	 * @return array<int, array{total: int, upcoming: int, next_start_utc: ?string}> keyed by service id
	 */
	public function summariesByService( string $nowUtc ): array {
		$p         = $this->db->prefix;
		$rows      = $this->db->get_results(
			$this->db->prepare(
				"SELECT service_id,
				        COUNT(*) AS total,
				        SUM(CASE WHEN start_utc >= %s THEN 1 ELSE 0 END) AS upcoming,
				        MIN(CASE WHEN start_utc >= %s THEN start_utc END) AS next_start_utc
				 FROM {$p}reservant_occurrences
				 WHERE status = 'active'
				 GROUP BY service_id", // phpcs:ignore WordPress.DB.PreparedSQL
				$nowUtc,
				$nowUtc
			),
			ARRAY_A
		);
		$summaries = array();
		foreach ( $rows as $row ) {
			$summaries[ (int) $row['service_id'] ] = array(
				'total'          => (int) $row['total'],
				'upcoming'       => (int) $row['upcoming'],
				'next_start_utc' => null === $row['next_start_utc'] ? null : (string) $row['next_start_utc'],
			);
		}
		return $summaries;
	}

	/**
	 * Distinct bookings currently blocking this occurrence: the PUT/DELETE
	 * `referenced` guard's authority. `BLOCKING_SQL` already ORs `confirmed` into its own definition,
	 * so this is the same predicate `blockingSeatSum()` uses, counted by
	 * booking rather than summed by seat - a grid booking can spread several items (one per claimed
	 * seat) across one booking row, and this must count that as one active booking, not several.
	 */
	public function activeBookingCount( int $occurrenceId ): int {
		$p     = $this->db->prefix;
		$count = $this->db->get_var(
			$this->db->prepare(
				"SELECT COUNT(DISTINCT i.booking_id)
				 FROM {$p}reservant_booking_items i
				 INNER JOIN {$p}reservant_bookings b ON b.id = i.booking_id
				 WHERE i.occurrence_id = %d
				 AND " . BookingRepository::BLOCKING_SQL, // phpcs:ignore WordPress.DB.PreparedSQL
				$occurrenceId
			)
		);
		return (int) $count;
	}
}

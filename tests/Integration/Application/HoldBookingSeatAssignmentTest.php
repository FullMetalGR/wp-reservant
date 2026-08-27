<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Application;

use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\EventRequest;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\HoldBooking;
use Reservant\Application\SlotConflict;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The house assigns seats when a grid request names none (`HoldBooking::assignSeats()`): both
 * UIs carry a picker now, but a bare REST caller may still name nothing, and an unnamed grid
 * request used to be refused `bad_seat` - which made every seat-mapped event unbookable by a
 * customer. Every claimed place still ends up claimed BY NAME (the one-mode-per-event rule is
 * about the data and is untouched); what these tests pin down is who supplies the names, which
 * names the house picks, and that a caller who DOES name seats keeps the old contract to the
 * letter.
 *
 * The fixture map is rows A-B, four seats per row, split by a gap column (an aisle is an
 * ABSENT tile since the grid editor landed, so a run breaks at the sort_col jump):
 *
 *   A1 A2 | A3 A4        sort_row 0, sort_col 0 1 (2 absent) 3 4
 *   B1 B2 | B3 B4        sort_row 1, same columns
 *
 * so each row holds two runs of two, and no row holds a run of three.
 */
final class HoldBookingSeatAssignmentTest extends ReservantTestCase {

	private const PRICE_MINOR = 1000;

	private int $mapId;

	/** @var array<string, int> seat label => reservant_seats id */
	private array $seat;

	public function set_up(): void {
		parent::set_up();
		$this->mapId = $this->seatMap();
	}

	// ---------------------------------------------------------------- fixture helpers

	/** The two-row, gap-split grid in the class docblock. @return int seat_map_id */
	private function seatMap(): int {
		global $wpdb;
		$wpdb->insert( $wpdb->prefix . 'reservant_seat_maps', array( 'name' => 'Hall', 'grid_rows' => 2, 'grid_cols' => 5 ) );
		$mapId      = (int) $wpdb->insert_id;
		$this->seat = array();
		foreach ( array( 'A' => 0, 'B' => 1 ) as $row => $sortRow ) {
			foreach ( array( 1 => 0, 2 => 1, 3 => 3, 4 => 4 ) as $n => $col ) {
				$label = $row . $n;
				$wpdb->insert(
					$wpdb->prefix . 'reservant_seats',
					array( 'seat_map_id' => $mapId, 'seat_label' => $label, 'named' => 0, 'sort_row' => $sortRow, 'sort_col' => $col, 'zone_id' => null )
				);
				$this->seat[ $label ] = (int) $wpdb->insert_id;
			}
		}
		return $mapId;
	}

	/**
	 * Paint one zone over the given labels of the fixture map.
	 *
	 * @param list<string> $labels
	 * @return int zone_id
	 */
	private function zone( string $name, string $kind, int $amount, array $labels ): int {
		global $wpdb;
		$wpdb->insert(
			$wpdb->prefix . 'reservant_seat_map_zones',
			array( 'seat_map_id' => $this->mapId, 'name' => $name, 'palette_slot' => 0, 'kind' => $kind, 'amount' => $amount )
		);
		$zoneId = (int) $wpdb->insert_id;
		foreach ( $labels as $label ) {
			$wpdb->update( $wpdb->prefix . 'reservant_seats', array( 'zone_id' => $zoneId ), array( 'id' => $this->seat[ $label ] ) );
		}
		return $zoneId;
	}

	/** An occurrence of a grid event service on the fixture map. @return int occurrence_id */
	private function gridEvent( int $capacity = 8 ): int {
		global $wpdb;
		$eventId = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'GridShow', 'type' => 'event', 'price_minor' => self::PRICE_MINOR, 'payment_mode' => 'onsite', 'seat_map_id' => $this->mapId, 'capacity' => $capacity )
		);
		return ( new OccurrenceRepository( $wpdb ) )->insert(
			array( 'service_id' => $eventId, 'start_utc' => $this->sql( 3, '18:00' ), 'end_utc' => $this->sql( 3, '20:00' ), 'capacity' => $capacity )
		);
	}

	/** @return array<string, mixed> */
	private function holdEvent( int $occurrenceId, int $seats = 1, array $seatIds = array() ): array {
		global $wpdb;
		return HoldBooking::make( $wpdb )->execute(
			new HoldRequest( new Customer( 'Maria', 'maria@example.com' ), null, new EventRequest( $occurrenceId, $seats, $seatIds ) ),
			$this->utc( 0 )
		);
	}

	/** Claim seats BY NAME, the way the pre-fix contract always could, to shape the free list. */
	private function claim( int $occurrenceId, string ...$labels ): void {
		$this->holdEvent( $occurrenceId, count( $labels ), array_map( fn ( string $label ): int => $this->seat[ $label ], $labels ) );
	}

	/** @param array<string, mixed> $booking @return list<int> seat_claims in item order */
	private function claims( array $booking ): array {
		return array_map( static fn ( array $item ): int => (int) $item['seat_claim'], $booking['items'] );
	}

	/** @param list<string> $labels */
	private function ids( array $labels ): array {
		return array_map( fn ( string $label ): int => $this->seat[ $label ], $labels );
	}

	private function assertConflict( string $reason, callable $call ): void {
		try {
			$call();
		} catch ( SlotConflict $e ) {
			self::assertSame( $reason, $e->reason );
			return;
		}
		self::fail( 'Expected SlotConflict ' . $reason . '.' );
	}

	// ---------------------------------------------------------------- the house assignment

	public function test_the_house_assigns_seats_when_the_caller_names_none(): void {
		global $wpdb;
		$occId   = $this->gridEvent();
		$booking = $this->holdEvent( $occId, 3 );

		self::assertSame( 'pending', $booking['status'] );
		self::assertCount( 3, $booking['items'] );
		$claims = $this->claims( $booking );
		self::assertCount( 3, array_unique( $claims ), 'Every item must claim its own seat.' );
		$valid = ( new OccurrenceRepository( $wpdb ) )->validSeatIds( $this->mapId );
		foreach ( $booking['items'] as $item ) {
			self::assertSame( 1, $item['seats'] );
			self::assertSame( self::PRICE_MINOR, $item['price_minor'], 'N items at the seat price, never one at N times it.' );
			self::assertContains( (int) $item['seat_claim'], $valid, 'A house-assigned claim must name a real seat of this map.' );
		}
		self::assertSame( 3 * self::PRICE_MINOR, $booking['total_minor'] );
	}

	public function test_assigned_seats_prefer_a_run_within_one_row(): void {
		$booking = $this->holdEvent( $this->gridEvent(), 2 );
		self::assertSame( $this->ids( array( 'A1', 'A2' ) ), $this->claims( $booking ) );
	}

	public function test_a_run_never_crosses_an_aisle_or_a_claimed_seat(): void {
		$occId = $this->gridEvent();
		// With A1 gone, row A frees A2 (a run of one - A3 sits across the aisle) and A3+A4. The
		// house must seat the pair at A3+A4, not split them A2/A3 across the aisle.
		$this->claim( $occId, 'A1' );

		$booking = $this->holdEvent( $occId, 2 );
		self::assertSame( $this->ids( array( 'A3', 'A4' ) ), $this->claims( $booking ) );
	}

	public function test_scattered_free_seats_fall_back_to_reading_order_rather_than_refuse(): void {
		$occId = $this->gridEvent();
		// Free after this: A2, A3, B1, B4 - no two of them adjacent anywhere on the map.
		$this->claim( $occId, 'A1', 'A4', 'B2', 'B3' );

		// Adjacency is a preference, never a guarantee: the pair is seated
		// front-most instead of being turned away.
		$booking = $this->holdEvent( $occId, 2 );
		self::assertSame( 'pending', $booking['status'] );
		self::assertSame( $this->ids( array( 'A2', 'A3' ) ), $this->claims( $booking ) );
	}

	public function test_the_last_free_seat_books_and_the_next_request_is_refused_capacity(): void {
		$occId = $this->gridEvent();
		$this->claim( $occId, 'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3' );

		$booking = $this->holdEvent( $occId, 1 );
		self::assertSame( array( $this->seat['B4'] ), $this->claims( $booking ) );

		// Full is `capacity`, not `bad_seat`: nothing about the request is malformed, the room
		// is full - the same refusal an over-booked capacity-only occurrence answers.
		$this->assertConflict( 'capacity', fn () => $this->holdEvent( $occId, 1 ) );
	}

	public function test_a_party_larger_than_the_free_count_is_refused_capacity(): void {
		$occId = $this->gridEvent();
		$this->claim( $occId, 'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3' );

		$this->assertConflict( 'capacity', fn () => $this->holdEvent( $occId, 2 ) );
	}

	public function test_more_seats_than_the_map_holds_is_capacity_even_past_the_occurrence_ceiling(): void {
		// An occurrence whose capacity (10) was set above what the map physically holds (8): the
		// blockingSeatSum arm passes 9 of 10, so this is the assignment's own defensive refusal.
		$this->assertConflict( 'capacity', fn () => $this->holdEvent( $this->gridEvent( 10 ), 9 ) );
	}

	public function test_two_sequential_auto_assignments_never_collide_on_a_seat(): void {
		$occId  = $this->gridEvent();
		$claims = array();
		foreach ( array( 2, 2, 2, 2 ) as $party ) {
			$claims = array_merge( $claims, $this->claims( $this->holdEvent( $occId, $party ) ) );
		}
		self::assertCount( 8, array_unique( $claims ), 'Auto-assignments on one occurrence must never share a seat.' );
	}

	// ---------------------------------------------------------------- named seats keep the old contract

	public function test_a_named_seat_booking_behaves_exactly_as_before(): void {
		global $wpdb;
		$occId = $this->gridEvent();

		// Names are honoured verbatim.
		$booking = $this->holdEvent( $occId, 2, $this->ids( array( 'B3', 'B4' ) ) );
		self::assertSame( $this->ids( array( 'B3', 'B4' ) ), $this->claims( $booking ) );

		// A taken seat is `seat_taken`; a vanished id and a foreign map's seat are `bad_seat`.
		$this->assertConflict( 'seat_taken', fn () => $this->holdEvent( $occId, 1, array( $this->seat['B3'] ) ) );
		$this->assertConflict( 'bad_seat', fn () => $this->holdEvent( $occId, 1, array( 999999 ) ) );
		$wpdb->insert( $wpdb->prefix . 'reservant_seat_maps', array( 'name' => 'Elsewhere', 'grid_rows' => 1, 'grid_cols' => 1 ) );
		$foreignMap = (int) $wpdb->insert_id;
		$wpdb->insert(
			$wpdb->prefix . 'reservant_seats',
			array( 'seat_map_id' => $foreignMap, 'seat_label' => 'A1', 'named' => 0, 'sort_row' => 0, 'sort_col' => 0, 'zone_id' => null )
		);
		$foreignSeat = (int) $wpdb->insert_id;
		$this->assertConflict( 'bad_seat', fn () => $this->holdEvent( $occId, 1, array( $foreignSeat ) ) );
	}

	// ---------------------------------------------------------------- zones steer the pick

	public function test_the_house_seats_a_party_in_the_cheapest_tier(): void {
		// Row A is VIP: the front run exists, and loses to row B's base-price run - the
		// cheapest-tier rule (`SeatAssignment::choose()`), proven here through the full stack so
		// the zone JOIN and the surcharge resolution are on the hook too.
		$this->zone( 'VIP', 'flat', 500, array( 'A1', 'A2', 'A3', 'A4' ) );

		$booking = $this->holdEvent( $this->gridEvent(), 2 );
		self::assertSame( $this->ids( array( 'B1', 'B2' ) ), $this->claims( $booking ) );
		foreach ( $booking['items'] as $item ) {
			self::assertSame( self::PRICE_MINOR, $item['price_minor'], 'A base-tier seat must be priced at base.' );
		}
		self::assertSame( 2 * self::PRICE_MINOR, $booking['total_minor'] );
	}

	public function test_the_house_never_assigns_a_seat_another_booking_claimed_by_name(): void {
		$occId = $this->gridEvent();
		$this->claim( $occId, 'A1', 'B1' );

		$claims = $this->claims( $this->holdEvent( $occId, 6 ) );
		self::assertCount( 6, array_unique( $claims ) );
		self::assertNotContains( $this->seat['A1'], $claims );
		self::assertNotContains( $this->seat['B1'], $claims );
	}
}

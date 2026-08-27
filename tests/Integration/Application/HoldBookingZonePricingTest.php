<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Application;

use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\EventRequest;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\HoldBooking;
use Reservant\Infrastructure\Db\BookingRepository;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * Zone pricing through the full stack: a claimed seat's item price is base + its zone's
 * surcharge, resolved UNDER the occurrence lock (`HoldBooking::priceSeats()`), and the booking
 * total is the sum of the final items - never the plan-time base preview. The maths is
 * integer half-up on the surcharge (`Zone::surcharge()`); its unit home is
 * `SeatMapLayoutTest::test_zone_surcharge_maths()`, so this file proves the JOIN and the lock
 * placement, not the arithmetic table.
 *
 * The fixture is one row of four: A1 A2 in a flat +5.00 zone, A3 in a percent zone, A4 unzoned.
 */
final class HoldBookingZonePricingTest extends ReservantTestCase {

	private int $mapId;

	/** @var array<string, int> seat label => reservant_seats id */
	private array $seat;

	/**
	 * One row of four seats: A1+A2 in $frontZone, A3 in $sideZone, A4 unzoned.
	 *
	 * @param array{kind: string, amount: int} $front
	 * @param array{kind: string, amount: int} $side
	 */
	private function seatMap( array $front, array $side ): void {
		global $wpdb;
		$wpdb->insert( $wpdb->prefix . 'reservant_seat_maps', array( 'name' => 'Hall', 'grid_rows' => 1, 'grid_cols' => 4 ) );
		$this->mapId = (int) $wpdb->insert_id;

		$zones = array();
		foreach ( array( 'Front' => $front, 'Side' => $side ) as $name => $modifier ) {
			$wpdb->insert(
				$wpdb->prefix . 'reservant_seat_map_zones',
				array( 'seat_map_id' => $this->mapId, 'name' => $name, 'palette_slot' => count( $zones ), 'kind' => $modifier['kind'], 'amount' => $modifier['amount'] )
			);
			$zones[ $name ] = (int) $wpdb->insert_id;
		}

		$this->seat = array();
		$byLabel    = array(
			'A1' => $zones['Front'],
			'A2' => $zones['Front'],
			'A3' => $zones['Side'],
			'A4' => null,
		);
		$col        = 0;
		foreach ( $byLabel as $label => $zoneId ) {
			$wpdb->insert(
				$wpdb->prefix . 'reservant_seats',
				array( 'seat_map_id' => $this->mapId, 'seat_label' => $label, 'named' => 0, 'sort_row' => 0, 'sort_col' => $col, 'zone_id' => $zoneId )
			);
			$this->seat[ $label ] = (int) $wpdb->insert_id;
			++$col;
		}
	}

	/** @return int occurrence_id */
	private function gridEvent( int $priceMinor ): int {
		global $wpdb;
		$eventId = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'GridShow', 'type' => 'event', 'price_minor' => $priceMinor, 'payment_mode' => 'onsite', 'seat_map_id' => $this->mapId, 'capacity' => 4 )
		);
		return ( new OccurrenceRepository( $wpdb ) )->insert(
			array( 'service_id' => $eventId, 'start_utc' => $this->sql( 3, '18:00' ), 'end_utc' => $this->sql( 3, '20:00' ), 'capacity' => 4 )
		);
	}

	/**
	 * @param list<int> $seatIds
	 * @return array<string, mixed>
	 */
	private function holdEvent( int $occurrenceId, int $seats, array $seatIds = array() ): array {
		global $wpdb;
		return HoldBooking::make( $wpdb )->execute(
			new HoldRequest( new Customer( 'Maria', 'maria@example.com' ), null, new EventRequest( $occurrenceId, $seats, $seatIds ) ),
			$this->utc( 0 )
		);
	}

	/** @param array<string, mixed> $booking @return array<int, int> seat_claim => price_minor */
	private function pricesByClaim( array $booking ): array {
		$prices = array();
		foreach ( $booking['items'] as $item ) {
			$prices[ (int) $item['seat_claim'] ] = (int) $item['price_minor'];
		}
		return $prices;
	}

	public function test_named_seats_price_each_item_by_its_zone_and_the_total_is_their_sum(): void {
		// Base 20.00: Front is flat +5.00, Side is +10% (= +2.00).
		$this->seatMap( array( 'kind' => 'flat', 'amount' => 500 ), array( 'kind' => 'percent', 'amount' => 10 ) );
		$occId = $this->gridEvent( 2000 );

		$booking = $this->holdEvent( $occId, 3, array( $this->seat['A1'], $this->seat['A3'], $this->seat['A4'] ) );

		$prices = $this->pricesByClaim( $booking );
		self::assertSame( 2500, $prices[ $this->seat['A1'] ] );
		self::assertSame( 2200, $prices[ $this->seat['A3'] ] );
		self::assertSame( 2000, $prices[ $this->seat['A4'] ] );
		self::assertSame( 2500 + 2200 + 2000, $booking['total_minor'] );
		foreach ( $booking['items'] as $item ) {
			self::assertSame( 1, $item['seats'], 'A grid item claims one seat, so its price IS the seat price.' );
		}
	}

	public function test_a_percent_surcharge_rounds_half_up_on_the_item(): void {
		// 15% of 10.10 is 1.515 - the item must carry 11.62, never 11.61: the engine's price
		// and the layout's advertised price (`Zone::surcharge()`) have to agree to the cent.
		$this->seatMap( array( 'kind' => 'percent', 'amount' => 15 ), array( 'kind' => 'flat', 'amount' => 100 ) );
		$occId = $this->gridEvent( 1010 );

		$booking = $this->holdEvent( $occId, 1, array( $this->seat['A1'] ) );

		self::assertSame( 1010 + 152, (int) $booking['items'][0]['price_minor'] );
		self::assertSame( 1010 + 152, $booking['total_minor'] );
	}

	public function test_a_house_assigned_party_lands_in_the_unzoned_tier_at_base_price(): void {
		$this->seatMap( array( 'kind' => 'flat', 'amount' => 500 ), array( 'kind' => 'percent', 'amount' => 10 ) );
		$occId = $this->gridEvent( 2000 );

		$booking = $this->holdEvent( $occId, 1 );

		self::assertSame( array( $this->seat['A4'] => 2000 ), $this->pricesByClaim( $booking ) );
		self::assertSame( 2000, $booking['total_minor'] );
	}

	public function test_the_detail_items_name_the_seat_and_its_zone(): void {
		// `itemsWithNames()` resolves the claim to its label and zone name so no surface ever
		// renders a raw seat id; an unzoned seat carries a null zone, not a missing key.
		global $wpdb;
		$this->seatMap( array( 'kind' => 'flat', 'amount' => 500 ), array( 'kind' => 'percent', 'amount' => 10 ) );
		$occId = $this->gridEvent( 2000 );

		$booking = $this->holdEvent( $occId, 2, array( $this->seat['A1'], $this->seat['A4'] ) );
		$detail  = ( new BookingRepository( $wpdb ) )->findDetailByUuid( (string) $booking['uuid'] );
		self::assertNotNull( $detail );

		$byClaim = array();
		foreach ( $detail['items'] as $item ) {
			$byClaim[ (int) $item['seat_claim'] ] = $item;
		}
		self::assertSame( 'A1', $byClaim[ $this->seat['A1'] ]['seat_label'] );
		self::assertSame( 'Front', $byClaim[ $this->seat['A1'] ]['zone_name'] );
		self::assertSame( 'A4', $byClaim[ $this->seat['A4'] ]['seat_label'] );
		self::assertNull( $byClaim[ $this->seat['A4'] ]['zone_name'] );
	}
}

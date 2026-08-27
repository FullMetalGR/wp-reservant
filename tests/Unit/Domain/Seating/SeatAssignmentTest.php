<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Domain\Seating;

use PHPUnit\Framework\TestCase;
use Reservant\Domain\Seating\SeatAssignment;

/**
 * The house's pick, now price-aware: the cheapest tier first, adjacency preferred within that
 * tier only, and a greedy cheapest-by-reading-order spill when the tier cannot seat the whole
 * party. Both arms produce the minimal possible total - the property the zone feature hangs on:
 * nobody is silently charged a surcharge a cheaper free seat would have avoided.
 *
 * The fixture grid is the two-row aisle-split hall the integration suite uses, in the new
 * geometry: the aisle is an ABSENT column, so a run breaks at the sort_col jump.
 *
 *   A1 A2 | A3 A4        sort_row 0, sort_col 0 1 (2 absent) 3 4
 *   B1 B2 | B3 B4        sort_row 1, same columns
 */
final class SeatAssignmentTest extends TestCase {

	/**
	 * @param list<int> $surcharges per seat, reading order (A1 A2 A3 A4 B1 B2 B3 B4)
	 * @param list<int> $withoutIds claimed seats to filter out
	 * @return list<array{id: int, sort_row: int, sort_col: int, surcharge: int}>
	 */
	private static function hall( array $surcharges = array( 0, 0, 0, 0, 0, 0, 0, 0 ), array $withoutIds = array() ): array {
		$free = array();
		$id   = 0;
		foreach ( array( 0, 1 ) as $row ) {
			foreach ( array( 0, 1, 3, 4 ) as $col ) {
				++$id; // A1 is id 1 ... B4 is id 8.
				if ( in_array( $id, $withoutIds, true ) ) {
					continue;
				}
				$free[] = array(
					'id'        => $id,
					'sort_row'  => $row,
					'sort_col'  => $col,
					'surcharge' => $surcharges[ $id - 1 ],
				);
			}
		}
		return $free;
	}

	public function test_prefers_a_run_within_one_row(): void {
		self::assertSame( array( 1, 2 ), SeatAssignment::choose( self::hall(), 2 ) );
	}

	public function test_a_run_never_crosses_the_aisle_gap(): void {
		// A1 claimed: row A frees A2 (a run of one - the aisle column is absent, so the
		// sort_col jump 1 -> 3 breaks the run) and A3+A4. The pair sits at A3+A4.
		self::assertSame( array( 3, 4 ), SeatAssignment::choose( self::hall( array( 0, 0, 0, 0, 0, 0, 0, 0 ), array( 1 ) ), 2 ) );
	}

	public function test_scattered_seats_fall_back_to_reading_order(): void {
		// Free: A2, A3, B1, B4 - no two adjacent anywhere. Front-most wins, never a refusal.
		$free = self::hall( array( 0, 0, 0, 0, 0, 0, 0, 0 ), array( 1, 4, 6, 7 ) );
		self::assertSame( array( 2, 3 ), SeatAssignment::choose( $free, 2 ) );
	}

	public function test_the_cheapest_tier_wins_over_the_front_row(): void {
		// Row A is VIP (+500): a partyless-of-preference pair goes to row B at base price, even
		// though the front row has the same run to offer.
		$vipFront = array( 500, 500, 500, 500, 0, 0, 0, 0 );
		self::assertSame( array( 5, 6 ), SeatAssignment::choose( self::hall( $vipFront ), 2 ) );
	}

	public function test_adjacency_is_preferred_within_the_cheap_tier_only(): void {
		// Base tier: B1 and B4 (not adjacent). VIP row A offers a perfect pair - and loses:
		// minimal cost beats adjacency, so the pair splits across B1 and B4.
		$free = self::hall( array( 500, 500, 500, 500, 0, 0, 0, 0 ), array( 6, 7 ) );
		self::assertSame( array( 5, 8 ), SeatAssignment::choose( $free, 2 ) );
	}

	public function test_a_tier_too_small_spills_greedily_by_price_then_reading_order(): void {
		// One base seat left (B4); the rest is VIP. A pair takes B4 plus the FIRST VIP seat in
		// reading order - the cheapest possible total, deterministically.
		$free = self::hall( array( 500, 500, 500, 500, 0, 0, 0, 0 ), array( 5, 6, 7 ) );
		self::assertSame( array( 8, 1 ), SeatAssignment::choose( $free, 2 ) );
	}

	public function test_equal_surcharges_from_different_zones_are_one_tier(): void {
		// The whole hall costs +200 - half from a flat zone, half from a percent zone that
		// resolves to the same amount. A tier is a surcharge VALUE, not a zone, so the run
		// preference works across the zone border exactly as on an unzoned map.
		self::assertSame( array( 1, 2 ), SeatAssignment::choose( self::hall( array( 200, 200, 200, 200, 200, 200, 200, 200 ) ), 2 ) );
	}

	public function test_a_tier_with_no_run_falls_back_to_reading_order_within_the_tier(): void {
		// Cheapest tier: A4 and B4, in different rows - no run. The pair still stays in the
		// cheap tier, seated in reading order, rather than buying adjacency from the VIP rows.
		$free = self::hall( array( 200, 200, 0, 0, 200, 200, 0, 0 ), array( 3, 7 ) );
		self::assertSame( array( 4, 8 ), SeatAssignment::choose( $free, 2 ) );
	}

	public function test_the_same_free_list_always_names_the_same_seats(): void {
		$free = self::hall( array( 0, 100, 0, 100, 0, 100, 0, 100 ) );
		self::assertSame( SeatAssignment::choose( $free, 3 ), SeatAssignment::choose( $free, 3 ) );
	}
}

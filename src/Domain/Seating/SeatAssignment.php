<?php
declare( strict_types=1 );

namespace Reservant\Domain\Seating;

/**
 * The house's pick when a grid request names no seats, price-aware since zones landed: the
 * cheapest tier first, adjacency preferred within that tier only, and a greedy
 * cheapest-by-reading-order spill when the tier cannot seat the whole party. Both arms produce
 * the minimal possible total - nobody is silently charged a surcharge a cheaper free seat would
 * have avoided, which is the promise that lets zone pricing coexist with house assignment at
 * all.
 *
 * A "tier" is a surcharge VALUE, not a zone: two zones resolving to the same amount merge, and
 * the unzoned floor is the tier at zero.
 *
 * Pure and deterministic - the same free list always names the same seats, so a failure
 * reproduces in tests (the `pickResource()` ruling, carried over from the pre-zone assigner
 * this replaces).
 */
final class SeatAssignment {

	/**
	 * @param list<array{id: int, sort_row: int, sort_col: int, surcharge: int}> $free Reading
	 *              order, claimed seats already filtered out; the caller guarantees
	 *              `count($free) >= $count`.
	 * @return list<int> exactly $count seat ids
	 */
	public static function choose( array $free, int $count ): array {
		$cheapest = min( array_column( $free, 'surcharge' ) );
		$tier     = array_values( array_filter( $free, static fn ( array $seat ): bool => $cheapest === $seat['surcharge'] ) );
		if ( count( $tier ) >= $count ) {
			return self::pickRun( $tier, $count );
		}
		// The tier cannot seat the party: greedy by price, reading order inside a price. PHP's
		// sort is stable (8.0+), so equal surcharges keep the reading order they arrived in.
		usort( $free, static fn ( array $a, array $b ): int => $a['surcharge'] <=> $b['surcharge'] );
		return array_column( array_slice( $free, 0, $count ), 'id' );
	}

	/**
	 * The first N seats of the first single-row run long enough for the whole party, else the
	 * first N seats in reading order. A "run" is consecutive `sort_col` within one `sort_row`,
	 * so a gap column (an aisle is an absent tile) or an already-claimed seat breaks it - which
	 * is what makes the preference mean "actually next to each other". Adjacency is a preference
	 * and never a guarantee: when no row can seat the party together they are seated front-most,
	 * never refused.
	 *
	 * @param list<array{id: int, sort_row: int, sort_col: int}> $seats reading order
	 * @return list<int> exactly $count seat ids
	 */
	private static function pickRun( array $seats, int $count ): array {
		$run = array();
		foreach ( $seats as $seat ) {
			$last = array() === $run ? null : $run[ count( $run ) - 1 ];
			if ( null !== $last && ( $seat['sort_row'] !== $last['sort_row'] || $seat['sort_col'] !== $last['sort_col'] + 1 ) ) {
				$run = array();
			}
			$run[] = $seat;
			if ( count( $run ) === $count ) {
				return array_column( $run, 'id' );
			}
		}
		return array_column( array_slice( $seats, 0, $count ), 'id' );
	}
}

<?php
declare( strict_types=1 );

namespace Reservant\Domain\Seating;

/**
 * The validated form of the grid editor's payload: dimensions, zones, and seats with their
 * effective labels computed. Replaces `SeatMapSpec` - the map's shape is painted, not parsed.
 *
 * Auto-naming: rows letter themselves top to bottom counting only grid rows that hold at least
 * one seat, and seats number left to right across active tiles WITHOUT skipping a number at a
 * gap, so a centre aisle reads "A6 | gap | A7" the way theatres number across aisles. The rule
 * reproduces the old parser's labels exactly on lettered-row maps, which is what made the
 * migration lossless. Overrides pin to their tile and never shift a neighbour's number.
 *
 * The 26-row cap is what keeps single letters sufficient; widening to AA-style letters is a
 * decision deliberately deferred until someone needs row 27.
 */
final class SeatMapLayout {

	public const MAX_ROWS      = 26;
	public const MAX_COLS      = 40;
	public const PALETTE_SLOTS = 8;

	private const MAX_SEAT_NAME = 32;
	private const MAX_ZONE_NAME = 60;
	private const MAX_FLAT      = 1000000;
	private const MAX_PERCENT   = 1000;

	/**
	 * @param list<Zone> $zones
	 * @param list<Seat> $seats Reading order: row, then column.
	 */
	private function __construct(
		public readonly int $gridRows,
		public readonly int $gridCols,
		public readonly array $zones,
		public readonly array $seats,
	) {}

	/** How many places this map sells - only seats are stored, so no aisle to subtract. */
	public function capacity(): int {
		return count( $this->seats );
	}

	/**
	 * @param array<string, mixed> $payload The decoded request body: `grid` {rows, cols},
	 *                                      `zones` [{name, palette_slot, kind, amount}], `seats`
	 *                                      [{row, col, name?, zone?}] with `zone` indexing the
	 *                                      payload's own zone list.
	 * @throws LayoutError With the admin-facing sentence naming the offence.
	 */
	public static function fromPayload( array $payload ): self {
		$grid = is_array( $payload['grid'] ?? null ) ? $payload['grid'] : array();
		$rows = self::int( $grid['rows'] ?? null );
		$cols = self::int( $grid['cols'] ?? null );
		if ( null === $rows || null === $cols || $rows < 1 || $rows > self::MAX_ROWS || $cols < 1 || $cols > self::MAX_COLS ) {
			throw new LayoutError( sprintf( 'The grid must be within 1-%d rows and 1-%d columns.', self::MAX_ROWS, self::MAX_COLS ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
		}

		$zones = self::zones( is_array( $payload['zones'] ?? null ) ? $payload['zones'] : array() );
		$seats = self::seats( is_array( $payload['seats'] ?? null ) ? $payload['seats'] : array(), $rows, $cols, count( $zones ) );

		return new self( $rows, $cols, $zones, $seats );
	}

	/**
	 * The auto labels for arbitrary cells, aligned with the input by index whatever order it
	 * arrives in. Public and static because the migration uses the same rule to decide which
	 * stored labels are overrides (a numeric-row map's "101" is one; a lettered map's "A3" is
	 * not).
	 *
	 * @param list<array{row: int, col: int}> $cells
	 * @return list<string>
	 */
	public static function autoLabels( array $cells ): array {
		$order = array_keys( $cells );
		usort(
			$order,
			static fn ( int $a, int $b ): int =>
				array( $cells[ $a ]['row'], $cells[ $a ]['col'] ) <=> array( $cells[ $b ]['row'], $cells[ $b ]['col'] )
		);

		$labels     = array();
		$rowLetters = array();
		$rowCounts  = array();
		foreach ( $order as $index ) {
			$row = $cells[ $index ]['row'];
			if ( ! isset( $rowLetters[ $row ] ) ) {
				$rowLetters[ $row ] = chr( ord( 'A' ) + count( $rowLetters ) );
				$rowCounts[ $row ]  = 0;
			}
			++$rowCounts[ $row ];
			$labels[ $index ] = $rowLetters[ $row ] . $rowCounts[ $row ];
		}
		ksort( $labels );
		return array_values( $labels );
	}

	/**
	 * @param list<mixed> $raw
	 * @return list<Zone>
	 */
	private static function zones( array $raw ): array {
		$zones = array();
		$names = array();
		foreach ( $raw as $entry ) {
			if ( ! is_array( $entry ) ) {
				throw new LayoutError( 'Each zone must be an object.' );
			}
			$name = is_string( $entry['name'] ?? null ) ? trim( $entry['name'] ) : '';
			if ( '' === $name || strlen( $name ) > self::MAX_ZONE_NAME ) {
				throw new LayoutError( sprintf( 'A zone name must be 1-%d characters.', self::MAX_ZONE_NAME ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
			}
			if ( isset( $names[ $name ] ) ) {
				throw new LayoutError( sprintf( 'Zone names must be unique - "%s" appears twice.', $name ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
			}
			$names[ $name ] = true;

			$slot = self::int( $entry['palette_slot'] ?? null );
			if ( null === $slot || $slot < 0 || $slot >= self::PALETTE_SLOTS ) {
				throw new LayoutError( sprintf( 'A zone colour must be one of the %d palette slots.', self::PALETTE_SLOTS ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
			}

			$kind   = $entry['kind'] ?? null;
			$amount = self::int( $entry['amount'] ?? null );
			if ( 'flat' === $kind ) {
				if ( null === $amount || $amount < 1 || $amount > self::MAX_FLAT ) {
					throw new LayoutError( sprintf( 'A flat modifier must be 1-%d minor units.', self::MAX_FLAT ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
				}
			} elseif ( 'percent' === $kind ) {
				if ( null === $amount || $amount < 1 || $amount > self::MAX_PERCENT ) {
					throw new LayoutError( sprintf( 'A percent modifier must be 1-%d.', self::MAX_PERCENT ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
				}
			} else {
				throw new LayoutError( 'A zone modifier is "flat" or "percent".' );
			}

			$zones[] = new Zone( $name, $slot, $kind, $amount );
		}
		return $zones;
	}

	/**
	 * @param list<mixed> $raw
	 * @return list<Seat>
	 */
	private static function seats( array $raw, int $rows, int $cols, int $zoneCount ): array {
		if ( array() === $raw ) {
			throw new LayoutError( 'A seat map needs at least one seat.' );
		}

		$cells = array();
		$taken = array();
		foreach ( $raw as $entry ) {
			if ( ! is_array( $entry ) ) {
				throw new LayoutError( 'Each seat must be an object.' );
			}
			$row = self::int( $entry['row'] ?? null );
			$col = self::int( $entry['col'] ?? null );
			if ( null === $row || null === $col || $row < 0 || $row >= $rows || $col < 0 || $col >= $cols ) {
				throw new LayoutError( 'A seat sits outside the grid.' );
			}
			if ( isset( $taken[ $row ][ $col ] ) ) {
				throw new LayoutError( 'Two seats share the same tile.' );
			}
			$taken[ $row ][ $col ] = true;

			$zone = null;
			if ( array_key_exists( 'zone', $entry ) && null !== $entry['zone'] ) {
				$zone = self::int( $entry['zone'] );
				if ( null === $zone || $zone < 0 || $zone >= $zoneCount ) {
					throw new LayoutError( 'A seat names a zone the map does not have.' );
				}
			}

			$name = null;
			if ( array_key_exists( 'name', $entry ) && null !== $entry['name'] ) {
				$name = is_string( $entry['name'] ) ? trim( $entry['name'] ) : '';
				if ( '' === $name || strlen( $name ) > self::MAX_SEAT_NAME ) {
					throw new LayoutError( sprintf( 'A seat name must be 1-%d characters.', self::MAX_SEAT_NAME ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
				}
			}

			$cells[] = array(
				'row'  => $row,
				'col'  => $col,
				'name' => $name,
				'zone' => $zone,
			);
		}

		usort( $cells, static fn ( array $a, array $b ): int => array( $a['row'], $a['col'] ) <=> array( $b['row'], $b['col'] ) );

		$auto   = self::autoLabels(
			array_map(
				static fn ( array $cell ): array => array(
					'row' => $cell['row'],
					'col' => $cell['col'],
				),
				$cells
			)
		);
		$labels = array();
		$seats  = array();
		foreach ( $cells as $index => $cell ) {
			$label = $cell['name'] ?? $auto[ $index ];
			if ( isset( $labels[ $label ] ) ) {
				throw new LayoutError( sprintf( 'Seat names must be unique - "%s" appears twice.', $label ) ); // phpcs:ignore WordPress.Security.EscapeOutput.ExceptionNotEscaped -- An admin-facing validation sentence, never HTML output.
			}
			$labels[ $label ] = true;
			$seats[]          = new Seat( $label, null !== $cell['name'], $cell['row'], $cell['col'], $cell['zone'] );
		}
		return $seats;
	}

	/** A lenient integer read: an int, or the string a form serialised one into. */
	private static function int( mixed $value ): ?int {
		if ( is_int( $value ) ) {
			return $value;
		}
		if ( is_string( $value ) && false !== filter_var( $value, FILTER_VALIDATE_INT ) ) {
			return (int) $value;
		}
		return null;
	}
}

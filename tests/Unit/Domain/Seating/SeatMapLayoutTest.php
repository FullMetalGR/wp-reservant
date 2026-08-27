<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Domain\Seating;

use PHPUnit\Framework\TestCase;
use Reservant\Domain\Seating\LayoutError;
use Reservant\Domain\Seating\SeatMapLayout;
use Reservant\Domain\Seating\Zone;

final class SeatMapLayoutTest extends TestCase {

	/**
	 * A 2x4 grid, every tile active, no zones - the payload most tests bend one field of.
	 *
	 * @param array<string, mixed> $overrides
	 * @return array<string, mixed>
	 */
	private static function payload( array $overrides = array() ): array {
		$seats = array();
		for ( $row = 0; $row < 2; $row++ ) {
			for ( $col = 0; $col < 4; $col++ ) {
				$seats[] = array(
					'row' => $row,
					'col' => $col,
				);
			}
		}
		return array_merge(
			array(
				'grid'  => array(
					'rows' => 2,
					'cols' => 4,
				),
				'zones' => array(),
				'seats' => $seats,
			),
			$overrides
		);
	}

	public function test_builds_a_full_grid_with_auto_labels(): void {
		$layout = SeatMapLayout::fromPayload( self::payload() );

		self::assertSame( 2, $layout->gridRows );
		self::assertSame( 4, $layout->gridCols );
		self::assertSame( 8, $layout->capacity() );
		self::assertSame( 'A1', $layout->seats[0]->label );
		self::assertSame( 'A4', $layout->seats[3]->label );
		self::assertSame( 'B1', $layout->seats[4]->label );
		self::assertSame( 'B4', $layout->seats[7]->label );
		self::assertFalse( $layout->seats[0]->named );
		self::assertSame( 0, $layout->seats[0]->sortRow );
		self::assertSame( 3, $layout->seats[7]->sortCol );
		self::assertNull( $layout->seats[0]->zoneIndex );
	}

	public function test_numbering_runs_across_a_gap_without_skipping(): void {
		// A centre aisle: columns 0,1 and 3,4 active, column 2 dark. The seat past the gap is
		// A3, never A4 - theatres number across aisles and so does the auto rule.
		$layout = SeatMapLayout::fromPayload(
			self::payload(
				array(
					'grid'  => array(
						'rows' => 1,
						'cols' => 5,
					),
					'seats' => array(
						array(
							'row' => 0,
							'col' => 0,
						),
						array(
							'row' => 0,
							'col' => 1,
						),
						array(
							'row' => 0,
							'col' => 3,
						),
						array(
							'row' => 0,
							'col' => 4,
						),
					),
				)
			)
		);

		self::assertSame( array( 'A1', 'A2', 'A3', 'A4' ), array_map( static fn ( $seat ) => $seat->label, $layout->seats ) );
		self::assertSame( 3, $layout->seats[2]->sortCol );
	}

	public function test_rows_without_seats_earn_no_letter(): void {
		// Seats only on grid rows 1 and 3: the letters are A and B, not B and D - an all-dark
		// grid row is shape, not a row of the house.
		$layout = SeatMapLayout::fromPayload(
			self::payload(
				array(
					'grid'  => array(
						'rows' => 4,
						'cols' => 2,
					),
					'seats' => array(
						array(
							'row' => 1,
							'col' => 0,
						),
						array(
							'row' => 3,
							'col' => 0,
						),
					),
				)
			)
		);

		self::assertSame( array( 'A1', 'B1' ), array_map( static fn ( $seat ) => $seat->label, $layout->seats ) );
		self::assertSame( 1, $layout->seats[0]->sortRow );
		self::assertSame( 3, $layout->seats[1]->sortRow );
	}

	public function test_overrides_pin_and_zone_indices_resolve(): void {
		$payload                       = self::payload(
			array(
				'zones' => array(
					array(
						'name'         => 'VIP',
						'palette_slot' => 2,
						'kind'         => 'percent',
						'amount'       => 20,
					),
				),
			)
		);
		$payload['seats'][0]['name']   = '  Head 1  ';
		$payload['seats'][0]['zone']   = 0;
		$payload['seats'][5]['zone']   = 0;

		$layout = SeatMapLayout::fromPayload( $payload );

		self::assertSame( 'Head 1', $layout->seats[0]->label ); // Trimmed.
		self::assertTrue( $layout->seats[0]->named );
		self::assertSame( 0, $layout->seats[0]->zoneIndex );
		self::assertSame( 'A2', $layout->seats[1]->label );     // The override never shifts a neighbour's number.
		self::assertSame( 0, $layout->seats[5]->zoneIndex );
		self::assertNull( $layout->seats[1]->zoneIndex );
		self::assertSame( 'VIP', $layout->zones[0]->name );
		self::assertSame( 2, $layout->zones[0]->paletteSlot );
	}

	public function test_refuses_grids_outside_bounds(): void {
		foreach ( array( array( 0, 4 ), array( 27, 4 ), array( 2, 0 ), array( 2, 41 ) ) as [ $rows, $cols ] ) {
			try {
				SeatMapLayout::fromPayload(
					self::payload(
						array(
							'grid'  => array(
								'rows' => $rows,
								'cols' => $cols,
							),
							'seats' => array(
								array(
									'row' => 0,
									'col' => 0,
								),
							),
						)
					)
				);
				self::fail( "A {$rows}x{$cols} grid should have been refused." );
			} catch ( LayoutError $e ) {
				self::assertStringContainsString( 'grid', strtolower( $e->getMessage() ) );
			}
		}
	}

	public function test_refuses_a_map_with_no_seats(): void {
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( self::payload( array( 'seats' => array() ) ) );
	}

	public function test_refuses_a_seat_outside_the_grid(): void {
		$payload            = self::payload();
		$payload['seats'][] = array(
			'row' => 2,
			'col' => 0,
		);
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( $payload );
	}

	public function test_refuses_duplicate_cells(): void {
		$payload            = self::payload();
		$payload['seats'][] = array(
			'row' => 0,
			'col' => 0,
		);
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( $payload );
	}

	public function test_refuses_an_override_shadowing_an_auto_label(): void {
		// Naming a seat "B2" while a real B2 exists would sell two seats under one name.
		$payload                     = self::payload();
		$payload['seats'][0]['name'] = 'B2';
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( $payload );
	}

	public function test_refuses_duplicate_overrides(): void {
		$payload                     = self::payload();
		$payload['seats'][0]['name'] = 'Box 1';
		$payload['seats'][1]['name'] = 'Box 1';
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( $payload );
	}

	public function test_refuses_bad_overrides(): void {
		foreach ( array( '   ', str_repeat( 'x', 33 ) ) as $bad ) {
			$payload                     = self::payload();
			$payload['seats'][0]['name'] = $bad;
			try {
				SeatMapLayout::fromPayload( $payload );
				self::fail( 'A blank or over-long override should have been refused.' );
			} catch ( LayoutError $e ) {
				self::assertStringContainsString( 'name', strtolower( $e->getMessage() ) );
			}
		}
	}

	public function test_refuses_bad_zones(): void {
		$cases = array(
			'duplicate names' => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'flat',
					'amount'       => 100,
				),
				array(
					'name'         => 'VIP',
					'palette_slot' => 1,
					'kind'         => 'flat',
					'amount'       => 200,
				),
			),
			'bad slot'        => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 8,
					'kind'         => 'flat',
					'amount'       => 100,
				),
			),
			'bad kind'        => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'markup',
					'amount'       => 100,
				),
			),
			'percent zero'    => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'percent',
					'amount'       => 0,
				),
			),
			'percent over'    => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'percent',
					'amount'       => 1001,
				),
			),
			'flat zero'       => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'flat',
					'amount'       => 0,
				),
			),
			'flat over'       => array(
				array(
					'name'         => 'VIP',
					'palette_slot' => 0,
					'kind'         => 'flat',
					'amount'       => 1000001,
				),
			),
			'over-long name'  => array(
				array(
					'name'         => str_repeat( 'v', 61 ),
					'palette_slot' => 0,
					'kind'         => 'flat',
					'amount'       => 100,
				),
			),
		);
		foreach ( $cases as $label => $zones ) {
			try {
				SeatMapLayout::fromPayload( self::payload( array( 'zones' => $zones ) ) );
				self::fail( "Zones with {$label} should have been refused." );
			} catch ( LayoutError $e ) {
				self::assertNotSame( '', $e->getMessage() );
			}
		}
	}

	public function test_refuses_an_unknown_zone_reference(): void {
		$payload                     = self::payload();
		$payload['seats'][0]['zone'] = 3;
		$this->expectException( LayoutError::class );
		SeatMapLayout::fromPayload( $payload );
	}

	public function test_zone_surcharge_maths(): void {
		$flat    = new Zone( 'Front', 0, 'flat', 500 );
		$percent = new Zone( 'VIP', 1, 'percent', 20 );

		self::assertSame( 500, $flat->surchargeFor( 2500 ) );
		self::assertSame( 500, $flat->surchargeFor( 0 ) );      // Flat charges even on a free base.
		self::assertSame( 500, $percent->surchargeFor( 2500 ) ); // 20% of 25.00.
		self::assertSame( 0, $percent->surchargeFor( 0 ) );      // Percent of nothing is nothing.

		// Half-up rounding on the surcharge, never on the whole price: 15% of 10.10 is
		// 1.515, charged as 1.52; 5% of 10.10 is 0.505, charged as 0.51.
		$fifteen = new Zone( 'A', 0, 'percent', 15 );
		$five    = new Zone( 'B', 1, 'percent', 5 );
		self::assertSame( 152, $fifteen->surchargeFor( 1010 ) );
		self::assertSame( 51, $five->surchargeFor( 1010 ) );
	}
}

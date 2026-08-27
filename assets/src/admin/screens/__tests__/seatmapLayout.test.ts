import type { SeatMap } from '../../api/types';
import {
	dropZone,
	editorTiles,
	editorZones,
	hiddenCount,
	savePayload,
	seededTiles,
	tileKey,
	tileLabels,
	zoneAmount,
	type Tiles,
} from '../seatmaps/layout';

/**
 * The editor's pure layer. The auto-label cases deliberately mirror
 * `SeatMapLayoutTest` (PHP): the editor previews live exactly what the server will store on
 * save, and these two suites drifting apart IS the bug they exist to catch.
 */

function tiles( keys: string[] ): Tiles {
	return new Map( keys.map( ( key ) => [ key, {} ] ) );
}

describe( 'tileLabels - the auto-name rule, mirrored from the server', () => {
	it( 'letters rows top to bottom and numbers seats left to right', () => {
		const labels = tileLabels( tiles( [ '0:0', '0:1', '1:0', '1:1' ] ), { rows: 2, cols: 2 } );
		expect( labels.get( '0:0' ) ).toBe( 'A1' );
		expect( labels.get( '0:1' ) ).toBe( 'A2' );
		expect( labels.get( '1:0' ) ).toBe( 'B1' );
		expect( labels.get( '1:1' ) ).toBe( 'B2' );
	} );

	it( 'numbers across a gap without skipping - the centre aisle reads A2 | gap | A3', () => {
		const labels = tileLabels( tiles( [ '0:0', '0:1', '0:3', '0:4' ] ), { rows: 1, cols: 5 } );
		expect( labels.get( '0:3' ) ).toBe( 'A3' );
		expect( labels.get( '0:4' ) ).toBe( 'A4' );
	} );

	it( 'gives an all-dark grid row no letter - it is shape, not a row of the house', () => {
		const labels = tileLabels( tiles( [ '1:0', '3:0' ] ), { rows: 4, cols: 1 } );
		expect( labels.get( '1:0' ) ).toBe( 'A1' );
		expect( labels.get( '3:0' ) ).toBe( 'B1' );
	} );

	it( 'shows an override in place without shifting a neighbour', () => {
		const withName: Tiles = new Map( [
			[ '0:0', { name: 'Head 1' } ],
			[ '0:1', {} ],
		] );
		const labels = tileLabels( withName, { rows: 1, cols: 2 } );
		expect( labels.get( '0:0' ) ).toBe( 'Head 1' );
		expect( labels.get( '0:1' ) ).toBe( 'A2' );
	} );

	it( 'ignores tiles outside the grid - a shrink renumbers what remains', () => {
		const labels = tileLabels( tiles( [ '0:0', '0:5' ] ), { rows: 1, cols: 3 } );
		expect( labels.get( '0:0' ) ).toBe( 'A1' );
		expect( labels.has( '0:5' ) ).toBe( false );
	} );
} );

describe( 'the stored map into editor state and back', () => {
	const stored: SeatMap = {
		id: 7,
		name: 'Hall',
		grid: { rows: 2, cols: 2 },
		zones: [ { id: 31, seat_map_id: 7, name: 'VIP', palette_slot: 2, kind: 'percent', amount: 20 } ],
		seats: [
			{ id: 1, seat_map_id: 7, seat_label: 'A1', named: false, sort_row: 0, sort_col: 0, zone_id: 31 },
			{ id: 2, seat_map_id: 7, seat_label: 'Box 1', named: true, sort_row: 0, sort_col: 1, zone_id: null },
		],
	};

	it( 'resolves zone ids to indices and keeps overrides only where named', () => {
		const state = editorTiles( stored );
		expect( state.get( tileKey( 0, 0 ) ) ).toEqual( { zone: 0 } );
		expect( state.get( tileKey( 0, 1 ) ) ).toEqual( { name: 'Box 1' } );
	} );

	it( 'round-trips into the save payload in reading order, converting typed amounts once', () => {
		const zones = editorZones( stored, 'EUR' );
		expect( zones[ 0 ]?.amountText ).toBe( '20' );

		const payload = savePayload( 'Hall', stored.grid, zones, editorTiles( stored ), 'EUR' );
		expect( payload.zones ).toEqual( [ { name: 'VIP', palette_slot: 2, kind: 'percent', amount: 20 } ] );
		expect( payload.seats ).toEqual( [
			{ row: 0, col: 0, zone: 0 },
			{ row: 0, col: 1, name: 'Box 1' },
		] );
	} );

	it( 'reads a flat amount as money in the site currency', () => {
		expect( zoneAmount( { name: 'Front', palette_slot: 0, kind: 'flat', amountText: '5.50' }, 'EUR' ) ).toBe( 550 );
		expect( zoneAmount( { name: 'Front', palette_slot: 0, kind: 'percent', amountText: '15' }, 'EUR' ) ).toBe( 15 );
	} );
} );

describe( 'dropZone - deleting a zone remaps every tile', () => {
	it( 'clears the deleted index and shifts the ones above it', () => {
		const state: Tiles = new Map( [
			[ '0:0', { zone: 0 } ],
			[ '0:1', { zone: 1 } ],
			[ '0:2', { zone: 2 } ],
			[ '0:3', {} ],
		] );
		const next = dropZone( state, 1 );
		expect( next.get( '0:0' ) ).toEqual( { zone: 0 } );
		expect( next.get( '0:1' ) ).toEqual( { zone: undefined } );
		expect( next.get( '0:2' ) ).toEqual( { zone: 1 } );
		expect( next.get( '0:3' ) ).toEqual( {} );
	} );
} );

describe( 'the crop-by-shrink accounting', () => {
	it( 'counts tiles outside the grid without destroying them', () => {
		const state = tiles( [ '0:0', '0:4', '3:0' ] );
		expect( hiddenCount( state, { rows: 4, cols: 5 } ) ).toBe( 0 );
		expect( hiddenCount( state, { rows: 2, cols: 3 } ) ).toBe( 2 );
		expect( state.size ).toBe( 3 );
	} );
} );

describe( 'seededTiles - the fill helper', () => {
	it( 'builds rows with an inactive column per gap, the old "aisle after 6" in grid form', () => {
		const built = seededTiles( 2, 4, [ 2 ] );
		expect( built.grid ).toEqual( { rows: 2, cols: 5 } );
		expect( built.tiles.size ).toBe( 8 );
		// The gap column (2) holds nothing; the seat after it sits at column 3.
		expect( built.tiles.has( '0:2' ) ).toBe( false );
		expect( built.tiles.has( '0:3' ) ).toBe( true );

		const labels = tileLabels( built.tiles, built.grid );
		expect( labels.get( '0:3' ) ).toBe( 'A3' );
	} );

	it( 'ignores gap positions outside 1..perRow-1', () => {
		const built = seededTiles( 1, 4, [ 0, 4, 9 ] );
		expect( built.grid.cols ).toBe( 4 );
	} );
} );

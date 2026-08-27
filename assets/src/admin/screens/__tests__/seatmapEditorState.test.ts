import type { SeatMap } from '../../api/types';
import {
	editorReducer,
	initialEditorState,
	MAX_COLS,
	MAX_ROWS,
	type EditorState,
} from '../seatmaps/editorState';
import { tileKey } from '../seatmaps/layout';

function fresh(): EditorState {
	return initialEditorState( { map: null, currency: 'EUR', locked: false } );
}

/** Three seats painted on the top row, A2 zoned to the first zone, the middle one inspected. */
function midEdit(): EditorState {
	let state = fresh();
	state = editorReducer( state, {
		type: 'zones_changed',
		zones: [ { name: 'Zone 1', palette_slot: 0, kind: 'percent', amountText: '25' } ],
	} );
	for ( let col = 0; col < 3; col++ ) {
		state = editorReducer( state, { type: 'paint', row: 0, col, dragging: false } );
	}
	state = editorReducer( state, { type: 'arm', tool: { zone: 0 } } );
	state = editorReducer( state, { type: 'paint', row: 0, col: 1, dragging: false } );
	state = editorReducer( state, { type: 'arm', tool: null } );
	return editorReducer( state, { type: 'paint', row: 0, col: 1, dragging: false } );
}

describe( 'editorReducer - a press means what the armed tool says', () => {
	it( 'the select tool inspects an active tile and ignores the floor', () => {
		const state = midEdit();
		expect( state.inspecting ).toBe( tileKey( 0, 1 ) );
		expect( editorReducer( state, { type: 'paint', row: 4, col: 4, dragging: false } ).inspecting ).toBe(
			tileKey( 0, 1 )
		);
	} );

	it( 'erasing the inspected tile closes its inspector with it', () => {
		let state = editorReducer( midEdit(), { type: 'arm', tool: 'erase' } );
		state = editorReducer( state, { type: 'paint', row: 0, col: 1, dragging: false } );
		expect( state.tiles.has( tileKey( 0, 1 ) ) ).toBe( false );
		expect( state.inspecting ).toBeNull();
	} );

	it( 'a drag sweep applies without toggling, so it never unpaints itself', () => {
		let state = editorReducer( midEdit(), { type: 'arm', tool: 'seat' } );
		state = editorReducer( state, { type: 'paint', row: 0, col: 0, dragging: true } );
		expect( state.tiles.has( tileKey( 0, 0 ) ) ).toBe( true );
	} );
} );

describe( 'editorReducer - the zone invariants the module exists for', () => {
	it( 'deleting a zone disarms its brush and remaps every tile in the same transition', () => {
		let state = editorReducer( midEdit(), { type: 'arm', tool: { zone: 0 } } );
		state = editorReducer( state, { type: 'zone_deleted', index: 0 } );
		expect( state.zones ).toHaveLength( 0 );
		expect( state.tool ).toBeNull();
		expect( state.tiles.get( tileKey( 0, 1 ) )?.zone ).toBeUndefined();
	} );

	it( 'shortening the zones list disarms only a brush pointing past its end', () => {
		const armed = editorReducer( midEdit(), { type: 'arm', tool: { zone: 1 } } );
		const shortened = editorReducer( armed, {
			type: 'zones_changed',
			zones: armed.zones.slice( 0, 1 ),
		} );
		expect( shortened.tool ).toBeNull();
		const stillArmed = editorReducer( armed, {
			type: 'zones_changed',
			zones: [ ...armed.zones, { name: 'Zone 2', palette_slot: 1, kind: 'flat', amountText: '5' } ],
		} );
		expect( stillArmed.tool ).toEqual( { zone: 1 } );
	} );
} );

describe( 'editorReducer - the grid and the save round trip', () => {
	it( 'a resize clamps to the server caps and floors at one', () => {
		const grown = editorReducer( fresh(), { type: 'resize', patch: { rows: 99, cols: 0 } } );
		expect( grown.grid ).toEqual( { rows: MAX_ROWS, cols: 1 } );
		expect( editorReducer( grown, { type: 'resize', patch: { cols: MAX_COLS } } ).grid.cols ).toBe( MAX_COLS );
	} );

	it( 'seeding replaces the layout and clears the inspector and any layout error', () => {
		let state = editorReducer( midEdit(), { type: 'save_refused', message: 'too wide' } );
		state = editorReducer( state, {
			type: 'seed',
			grid: { rows: 2, cols: 4 },
			tiles: new Map( [ [ tileKey( 0, 0 ), {} ] ] ),
		} );
		expect( state.tiles.size ).toBe( 1 );
		expect( state.inspecting ).toBeNull();
		expect( state.layoutError ).toBeNull();
	} );

	it( 'a save answer re-seeds the whole layout from the server, ids resolved to indices', () => {
		const saved: SeatMap = {
			id: 7,
			name: 'Main hall',
			grid: { rows: 1, cols: 2 },
			zones: [ { id: 31, seat_map_id: 7, name: 'VIP', palette_slot: 2, kind: 'flat', amount: 550 } ],
			seats: [
				{ id: 101, seat_map_id: 7, seat_label: 'A1', named: false, sort_row: 0, sort_col: 0, zone_id: 31 },
				{ id: 102, seat_map_id: 7, seat_label: 'Throne', named: true, sort_row: 0, sort_col: 1, zone_id: null },
			],
		};
		const state = editorReducer( midEdit(), { type: 'saved', map: saved, currency: 'EUR' } );
		expect( state.name ).toBe( 'Main hall' );
		expect( state.zones ).toEqual( [ { name: 'VIP', palette_slot: 2, kind: 'flat', amountText: '5.50' } ] );
		expect( state.tiles.get( tileKey( 0, 0 ) ) ).toEqual( { zone: 0 } );
		expect( state.tiles.get( tileKey( 0, 1 ) ) ).toEqual( { name: 'Throne' } );
		expect( state.inspecting ).toBeNull();
	} );

	it( 'an inspector edit patches the inspected tile alone, and only while one is open', () => {
		const renamed = editorReducer( midEdit(), { type: 'edit_tile', patch: { name: 'Box seat' } } );
		expect( renamed.tiles.get( tileKey( 0, 1 ) )?.name ).toBe( 'Box seat' );
		const closed = editorReducer( renamed, { type: 'close_inspector' } );
		expect( editorReducer( closed, { type: 'edit_tile', patch: { name: 'Lost' } } ) ).toBe( closed );
	} );

	it( 'the save flow owns the layout sentence, and a 409 referenced locks for good', () => {
		let state = editorReducer( fresh(), { type: 'save_refused', message: 'Row 3 is empty.' } );
		expect( state.layoutError ).toBe( 'Row 3 is empty.' );
		state = editorReducer( state, { type: 'save_started' } );
		expect( state.layoutError ).toBeNull();
		expect( editorReducer( state, { type: 'lock_refused' } ).locked ).toBe( true );
	} );
} );

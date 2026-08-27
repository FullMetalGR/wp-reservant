/**
 * The seat-map editor's one state: the eight atoms the editor used to hold separately (name,
 * grid, zones, tiles, tool, inspector, layout error, lock), folded into a reducer whose actions
 * enforce the invariants that were previously a calling convention. Deleting a zone MUST disarm
 * its brush and remap every tile in the same act - `zone_deleted` is that act - where the screen
 * previously had to remember `retoolAfterZonesChange` and `dropZone` together or leave a stale
 * brush painting garbage.
 *
 * The pure rules over tiles and labels stay in `layout.ts` (the reducer's own internal seam,
 * tested there); this module owns which rules run together and what each press means.
 */
import { useMemo, useReducer } from '@wordpress/element';
import type { SeatMap, SeatMapGrid } from '../../api/types';
import {
	dropZone,
	editorTiles,
	editorZones,
	paintTiles,
	patchTile,
	tileKey,
	type EditorZone,
	type Tiles,
	type Tool,
} from './layout';

/** The server's caps (`SeatMapLayout`), enforced here too so a resize cannot promise an unsavable grid. */
export const MAX_ROWS = 26;
export const MAX_COLS = 40;

export interface EditorState {
	name: string;
	grid: SeatMapGrid;
	zones: EditorZone[];
	tiles: Tiles;
	tool: Tool;
	/** The inspected tile's key, or null while the inspector is closed. */
	inspecting: string | null;
	/** The layout's own refusal sentence (`LayoutError` via a 400), shown beside the grid. */
	layoutError: string | null;
	locked: boolean;
}

export type EditorAction =
	| { type: 'rename'; name: string }
	| { type: 'resize'; patch: Partial< SeatMapGrid > }
	| { type: 'arm'; tool: Tool }
	| { type: 'paint'; row: number; col: number; dragging: boolean }
	| { type: 'seed'; grid: SeatMapGrid; tiles: Tiles }
	| { type: 'seed_overflow'; message: string }
	| { type: 'zones_changed'; zones: EditorZone[] }
	| { type: 'zone_deleted'; index: number }
	| { type: 'edit_tile'; patch: { name?: string; zone?: number | undefined } }
	| { type: 'close_inspector' }
	| { type: 'save_started' }
	| { type: 'saved'; map: SeatMap; currency: string }
	| { type: 'save_refused'; message: string }
	| { type: 'lock_refused' };

export interface InitialEditorArgs {
	/** The persisted map the editor opens on, or null for `#/new`. */
	map: SeatMap | null;
	currency: string;
	/** Whether a 409 `referenced` already locked this map earlier in the session. */
	locked: boolean;
}

export function initialEditorState( args: InitialEditorArgs ): EditorState {
	const { map, currency } = args;
	return {
		name: map?.name ?? '',
		grid: map?.grid ?? { rows: 5, cols: 8 },
		zones: null === map ? [] : editorZones( map, currency ),
		tiles: null === map ? new Map() : editorTiles( map ),
		// A fresh map opens with the seat brush armed - painting is the first act. An existing one
		// opens on Select: reading and renaming are likelier than repainting.
		tool: null === map ? 'seat' : null,
		inspecting: null,
		layoutError: null,
		locked: args.locked,
	};
}

function clampAxis( value: number | undefined, current: number, max: number ): number {
	return undefined === value ? current : Math.min( Math.max( value, 1 ), max );
}

/**
 * One press (toggling) or drag-over (applying, so a sweep never unpaints itself): the select
 * tool inspects an active tile, an armed tool paints, and an inspected tile the paint just
 * removed closes its inspector with it.
 */
function withPaint( state: EditorState, row: number, col: number, dragging: boolean ): EditorState {
	const key = tileKey( row, col );
	if ( null === state.tool ) {
		return state.tiles.has( key ) ? { ...state, inspecting: key } : state;
	}
	const tiles = paintTiles( state.tiles, state.tool, key, dragging );
	return {
		...state,
		tiles,
		inspecting: state.inspecting === key && ! tiles.has( key ) ? null : state.inspecting,
	};
}

/** The armed tool after a zones-list change: a zone brush pointing past the shortened list disarms. */
function retooled( tool: Tool, zoneCount: number ): Tool {
	if ( null !== tool && 'seat' !== tool && 'erase' !== tool && tool.zone >= zoneCount ) {
		return null;
	}
	return tool;
}

export function editorReducer( state: EditorState, action: EditorAction ): EditorState {
	switch ( action.type ) {
		case 'rename':
			return { ...state, name: action.name };
		case 'resize':
			return {
				...state,
				grid: {
					rows: clampAxis( action.patch.rows, state.grid.rows, MAX_ROWS ),
					cols: clampAxis( action.patch.cols, state.grid.cols, MAX_COLS ),
				},
			};
		case 'arm':
			return { ...state, tool: action.tool };
		case 'paint':
			return withPaint( state, action.row, action.col, action.dragging );
		case 'seed':
			return { ...state, grid: action.grid, tiles: action.tiles, inspecting: null, layoutError: null };
		case 'seed_overflow':
			return { ...state, layoutError: action.message };
		case 'zones_changed':
			return { ...state, zones: action.zones, tool: retooled( state.tool, action.zones.length ) };
		case 'zone_deleted':
			// The invariant this module exists for: the zone's brush disarms and every tile's
			// reference remaps in the same transition - no state where a stale brush can paint.
			return {
				...state,
				zones: state.zones.filter( ( _zone, at ) => at !== action.index ),
				tiles: dropZone( state.tiles, action.index ),
				tool: null,
			};
		case 'edit_tile':
			return null === state.inspecting
				? state
				: { ...state, tiles: patchTile( state.tiles, state.inspecting, action.patch ) };
		case 'close_inspector':
			return { ...state, inspecting: null };
		case 'save_started':
			return { ...state, layoutError: null };
		case 'saved':
			// The server's answer re-seeds the whole layout, so what is on screen is exactly what
			// is stored - auto labels, zone ids and all.
			return {
				...state,
				name: action.map.name,
				grid: action.map.grid,
				zones: editorZones( action.map, action.currency ),
				tiles: editorTiles( action.map ),
				inspecting: null,
			};
		case 'save_refused':
			return { ...state, layoutError: action.message };
		case 'lock_refused':
			return { ...state, locked: true };
	}
}

export interface EditorActions {
	rename( name: string ): void;
	resize( patch: Partial< SeatMapGrid > ): void;
	arm( tool: Tool ): void;
	paint( row: number, col: number, dragging: boolean ): void;
	seed( grid: SeatMapGrid, tiles: Tiles ): void;
	seedOverflow( message: string ): void;
	zonesChanged( zones: EditorZone[] ): void;
	zoneDeleted( index: number ): void;
	editTile( patch: { name?: string; zone?: number | undefined } ): void;
	closeInspector(): void;
	saveStarted(): void;
	saved( map: SeatMap ): void;
	saveRefused( message: string ): void;
	lockRefused(): void;
}

/** The reducer wired for the screen: `{ state, actions }`, currency closed over for `saved`. */
export function useSeatMapEditor( args: InitialEditorArgs ): { state: EditorState; actions: EditorActions } {
	const [ state, dispatch ] = useReducer( editorReducer, args, initialEditorState );
	const { currency } = args;
	const actions = useMemo< EditorActions >(
		() => ( {
			rename: ( name ) => dispatch( { type: 'rename', name } ),
			resize: ( patch ) => dispatch( { type: 'resize', patch } ),
			arm: ( tool ) => dispatch( { type: 'arm', tool } ),
			paint: ( row, col, dragging ) => dispatch( { type: 'paint', row, col, dragging } ),
			seed: ( grid, tiles ) => dispatch( { type: 'seed', grid, tiles } ),
			seedOverflow: ( message ) => dispatch( { type: 'seed_overflow', message } ),
			zonesChanged: ( zones ) => dispatch( { type: 'zones_changed', zones } ),
			zoneDeleted: ( index ) => dispatch( { type: 'zone_deleted', index } ),
			editTile: ( patch ) => dispatch( { type: 'edit_tile', patch } ),
			closeInspector: () => dispatch( { type: 'close_inspector' } ),
			saveStarted: () => dispatch( { type: 'save_started' } ),
			saved: ( map ) => dispatch( { type: 'saved', map, currency } ),
			saveRefused: ( message ) => dispatch( { type: 'save_refused', message } ),
			lockRefused: () => dispatch( { type: 'lock_refused' } ),
		} ),
		[ currency ]
	);
	return { state, actions };
}

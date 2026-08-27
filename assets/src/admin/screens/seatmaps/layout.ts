import { __, sprintf } from '@wordpress/i18n';
import { formatMoney } from '../../../shared';
import type { SeatMap, SeatMapGrid, ZoneKind } from '../../api/types';
import type { SeatMapSaveInput, SeatMapSaveSeat } from '../../api/queries';
import { minorToPrice, priceToMinor } from '../services/serviceForm';

/**
 * The grid editor's client state and the pure rules over it.
 *
 * The editor holds the layout the way the SAVE payload spells it - zones as an ordered list a
 * tile references by INDEX, tiles keyed by coordinate - not the way a stored map does (zone
 * ids). `editorZones()`/`editorTiles()` translate a stored map in; `savePayload()` writes the
 * state back out. The auto-label rule is a deliberate mirror of
 * `SeatMapLayout::autoLabels()` so what the editor shows while painting is what the server will
 * store on save.
 */

/**
 * One zone as the editor edits it. The amount is the TYPED TEXT, not the wire integer: a flat
 * modifier is money a person is mid-typing ("5.5"), and round-tripping every keystroke through
 * minor units mangles the caret. `savePayload()` converts once, at the edge.
 */
export interface EditorZone {
	name: string;
	palette_slot: number;
	kind: ZoneKind;
	amountText: string;
}

/** The typed amount as the wire integer: money via the currency's scale for flat, a bare int for percent. */
export function zoneAmount( zone: EditorZone, currency: string ): number {
	if ( 'percent' === zone.kind ) {
		const parsed = parseInt( zone.amountText, 10 );
		return Number.isNaN( parsed ) ? 0 : parsed;
	}
	return priceToMinor( zone.amountText, currency );
}

/** An active tile. A missing `name` means the auto label; a missing `zone` means base price. */
export interface EditorTile {
	name?: string;
	zone?: number;
}

/** Keyed by `tileKey()`; presence IS activeness - the floor is every key not in the map. */
export type Tiles = Map< string, EditorTile >;

/**
 * What the armed tool DOES is `applyPaint()`'s business; `null` is the select tool, whose press
 * opens the seat inspector instead of painting.
 */
export type Tool = 'seat' | 'erase' | { zone: number } | null;

/**
 * One press (`dragging` false, toggling) or drag-over (`dragging` true, applying without
 * toggling, so a sweep never unpaints itself) of an ARMED tool. The seat brush toggles or
 * paints; the eraser removes; a zone brush assigns its zone, painting a fresh seat where it
 * crosses floor.
 */
function paintTiles( tiles: Tiles, tool: Exclude< Tool, null >, key: string, dragging: boolean ): Tiles {
	const next: Tiles = new Map( tiles );
	if ( 'seat' === tool ) {
		if ( ! dragging && tiles.has( key ) ) {
			next.delete( key );
		} else {
			next.set( key, tiles.get( key ) ?? {} );
		}
	} else if ( 'erase' === tool ) {
		next.delete( key );
	} else {
		const tile = tiles.get( key ) ?? {};
		next.set( key, { ...tile, zone: tool.zone } );
	}
	return next;
}

/**
 * The whole press/drag decision, state writes included, so the editor's own handler is a single
 * call: the select tool inspects an active tile, an armed tool paints, and an inspected tile
 * that the paint just removed closes its inspector.
 */
export function applyPaint(
	tiles: Tiles,
	tool: Tool,
	key: string,
	dragging: boolean,
	inspecting: string | null,
	set: { tiles: ( next: Tiles ) => void; inspect: ( key: string | null ) => void }
): void {
	if ( null === tool ) {
		if ( tiles.has( key ) ) {
			set.inspect( key );
		}
		return;
	}
	const next = paintTiles( tiles, tool, key, dragging );
	set.tiles( next );
	if ( inspecting === key && ! next.has( key ) ) {
		set.inspect( null );
	}
}

/** The armed tool after a zones-list change: a zone brush pointing past the shortened list disarms. */
export function retoolAfterZonesChange( tool: Tool, zoneCount: number ): Tool {
	if ( null !== tool && 'seat' !== tool && 'erase' !== tool && tool.zone >= zoneCount ) {
		return null;
	}
	return tool;
}

/** One tile's inspector edit applied; a key that is no longer a seat leaves the map untouched. */
export function patchTile( tiles: Tiles, key: string, patch: { name?: string; zone?: number | undefined } ): Tiles {
	const tile = tiles.get( key );
	if ( undefined === tile ) {
		return tiles;
	}
	const next: Tiles = new Map( tiles );
	next.set( key, { ...tile, ...patch } );
	return next;
}

/** What lets the save bar act: a named map with at least one seat inside the grid, on an editable map. */
export function canSaveMap( name: string, seatTotal: number, locked: boolean ): boolean {
	return '' !== name.trim() && seatTotal > 0 && ! locked;
}

export function tileKey( row: number, col: number ): string {
	return `${ row }:${ col }`;
}

function parseTileKey( key: string ): { row: number; col: number } {
	const parts = key.split( ':' );
	return {
		row: Number( parts[ 0 ] ?? 0 ),
		col: Number( parts[ 1 ] ?? 0 ),
	};
}

/** The stored zones as the editor's list - the row order IS the index a tile references. */
export function editorZones( map: SeatMap, currency: string ): EditorZone[] {
	return map.zones.map( ( zone ) => ( {
		name: zone.name,
		palette_slot: zone.palette_slot,
		kind: zone.kind,
		amountText: 'percent' === zone.kind ? String( zone.amount ) : minorToPrice( zone.amount, currency ),
	} ) );
}

/** The stored seats as tiles, zone ids resolved to indices through the stored zone order. */
export function editorTiles( map: SeatMap ): Tiles {
	const zoneIndex = new Map< number, number >( map.zones.map( ( zone, index ) => [ zone.id, index ] ) );
	const tiles: Tiles = new Map();
	for ( const seat of map.seats ) {
		const tile: EditorTile = {};
		if ( seat.named ) {
			tile.name = seat.seat_label;
		}
		if ( null !== seat.zone_id && zoneIndex.has( seat.zone_id ) ) {
			tile.zone = zoneIndex.get( seat.zone_id );
		}
		tiles.set( tileKey( seat.sort_row, seat.sort_col ), tile );
	}
	return tiles;
}

/** Reading order over the ACTIVE, in-bounds tiles - the order labels number in and payloads list. */
export function orderedKeys( tiles: Tiles, grid: SeatMapGrid ): string[] {
	return Array.from( tiles.keys() )
		.filter( ( key ) => {
			const { row, col } = parseTileKey( key );
			return row < grid.rows && col < grid.cols;
		} )
		.sort( ( a, b ) => {
			const ka = parseTileKey( a );
			const kb = parseTileKey( b );
			return ka.row - kb.row || ka.col - kb.col;
		} );
}

/**
 * Row letter by POSITION AMONG OCCUPIED ROWS, not by grid row - an all-dark grid row is shape,
 * not a row of the house. Rows past Z cannot be saved (the server caps the grid at 26) but a
 * legacy over-tall map still needs to render something rather than punctuation.
 */
function rowLetter( index: number ): string {
	return index < 26 ? String.fromCharCode( 65 + index ) : `R${ index + 1 }`;
}

/**
 * Effective label per tile key: the override where one is pinned, else the auto name - rows
 * lettered top to bottom over occupied rows, seats numbered left to right WITHOUT skipping a
 * number at a gap (`SeatMapLayout`'s rule, mirrored). Recomputed live as tiles toggle, which is
 * the editor behaviour the design settled: names shift before your eyes, safely, because an
 * editable map has no claims watching.
 */
export function tileLabels( tiles: Tiles, grid: SeatMapGrid ): Map< string, string > {
	const labels = new Map< string, string >();
	const letters = new Map< number, string >();
	const counts = new Map< number, number >();
	for ( const key of orderedKeys( tiles, grid ) ) {
		const { row } = parseTileKey( key );
		if ( ! letters.has( row ) ) {
			letters.set( row, rowLetter( letters.size ) );
			counts.set( row, 0 );
		}
		const n = ( counts.get( row ) ?? 0 ) + 1;
		counts.set( row, n );
		const override = tiles.get( key )?.name;
		labels.set( key, undefined === override ? `${ letters.get( row ) }${ n }` : override );
	}
	return labels;
}

/** How many active tiles sit OUTSIDE the grid - kept in state so growing back restores them, excluded from save. */
export function hiddenCount( tiles: Tiles, grid: SeatMapGrid ): number {
	let hidden = 0;
	for ( const key of tiles.keys() ) {
		const { row, col } = parseTileKey( key );
		if ( row >= grid.rows || col >= grid.cols ) {
			++hidden;
		}
	}
	return hidden;
}

/** The whole layout as POST/PUT /admin/seat-maps takes it - in-bounds tiles only, reading order. */
export function savePayload( name: string, grid: SeatMapGrid, zones: EditorZone[], tiles: Tiles, currency: string ): SeatMapSaveInput {
	const seats: SeatMapSaveSeat[] = orderedKeys( tiles, grid ).map( ( key ) => {
		const { row, col } = parseTileKey( key );
		const tile = tiles.get( key ) ?? {};
		const seat: SeatMapSaveSeat = { row, col };
		if ( undefined !== tile.name ) {
			seat.name = tile.name;
		}
		if ( undefined !== tile.zone && tile.zone < zones.length ) {
			seat.zone = tile.zone;
		}
		return seat;
	} );
	return {
		name,
		grid,
		zones: zones.map( ( zone ) => ( {
			name: zone.name,
			palette_slot: zone.palette_slot,
			kind: zone.kind,
			amount: zoneAmount( zone, currency ),
		} ) ),
		seats,
	};
}

/**
 * Tiles with every reference to a deleted zone dropped and the indices above it shifted down -
 * the tile map's half of a zone deletion, so no tile points past the end of the shortened list.
 */
export function dropZone( tiles: Tiles, zoneIndex: number ): Tiles {
	const next: Tiles = new Map();
	for ( const [ key, tile ] of tiles ) {
		if ( undefined === tile.zone || tile.zone < zoneIndex ) {
			next.set( key, tile );
		} else if ( tile.zone === zoneIndex ) {
			next.set( key, { ...tile, zone: undefined } );
		} else {
			next.set( key, { ...tile, zone: tile.zone - 1 } );
		}
	}
	return next;
}

/** The legend's line for one zone: "+20%" or the flat surcharge in the site's currency. */
export function zoneModifierLabel( zone: EditorZone, currency: string ): string {
	if ( 'percent' === zone.kind ) {
		/* translators: %d: the percent a zone adds on the base price. */
		return sprintf( __( '+%d%%', 'reservant' ), zoneAmount( zone, currency ) );
	}
	/* translators: %s: the flat amount a zone adds, already formatted with its currency. */
	return sprintf( __( '+%s', 'reservant' ), formatMoney( zoneAmount( zone, currency ), currency ) );
}

/** The next palette slot no zone wears yet, wrapping when all eight are taken. */
export function nextPaletteSlot( zones: EditorZone[] ): number {
	for ( let slot = 0; slot < 8; slot++ ) {
		if ( ! zones.some( ( zone ) => zone.palette_slot === slot ) ) {
			return slot;
		}
	}
	return zones.length % 8;
}

/**
 * The seed helper's output: `rows` x `perRow` seats with an inactive column after each listed
 * gap position (1-based, the old text spec's "aisle after 6" in grid form).
 */
export function seededTiles( rows: number, perRow: number, gapsAfter: number[] ): { grid: SeatMapGrid; tiles: Tiles } {
	const gaps = gapsAfter.filter( ( gap ) => gap >= 1 && gap < perRow ).sort( ( a, b ) => a - b );
	const tiles: Tiles = new Map();
	for ( let row = 0; row < rows; row++ ) {
		let col = 0;
		for ( let n = 1; n <= perRow; n++ ) {
			tiles.set( tileKey( row, col ), {} );
			++col;
			if ( gaps.includes( n ) ) {
				++col;
			}
		}
	}
	return {
		grid: {
			rows,
			cols: perRow + gaps.length,
		},
		tiles,
	};
}

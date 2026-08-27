import type { CSSProperties } from 'react';
import { __, sprintf } from '@wordpress/i18n';
import type { SeatMapGrid } from '../../api/types';
import type { EditorZone, Tiles, Tool } from './layout';
import { tileKey } from './layout';

export type { Tool } from './layout';

export interface GridEditorProps {
	grid: SeatMapGrid;
	tiles: Tiles;
	zones: EditorZone[];
	/** `tileLabels()`'s answer, computed by the parent so the inspector shares it. */
	labels: Map< string, string >;
	/** A locked map renders spans - the room is readable, nothing is paintable. */
	locked: boolean;
	tool: Tool;
	onPress: ( row: number, col: number ) => void;
	onDragOver: ( row: number, col: number ) => void;
}

/**
 * The paintable canvas: EVERY grid position rendered - a seat as `.rv-seat` wearing its zone's
 * hue, dark floor as a dashed `.rv-tile` - because in the editor the floor is exactly as
 * pressable as a seat (pressing it paints one). Dragging with a tool held sweeps: `onDragOver`
 * fires on every cell the pointer crosses while the primary button is down, and the parent
 * applies the tool NON-toggling there, so sweeping back over freshly painted seats does not
 * unpaint them.
 */
export function GridEditor( { grid, tiles, zones, labels, locked, tool, onPress, onDragOver }: GridEditorProps ) {
	const cells = [];
	for ( let row = 0; row < grid.rows; row++ ) {
		for ( let col = 0; col < grid.cols; col++ ) {
			const key = tileKey( row, col );
			const tile = tiles.get( key );

			if ( undefined === tile ) {
				cells.push(
					locked ? (
						<span key={ key } aria-hidden="true" />
					) : (
						<button
							key={ key }
							type="button"
							className="rv-tile"
							/* translators: 1: the tile's row number. 2: its column number. */
							aria-label={ sprintf( __( 'Empty tile, row %1$d, column %2$d', 'reservant' ), row + 1, col + 1 ) }
							onPointerDown={ () => onPress( row, col ) }
							onPointerEnter={ ( event ) => {
								if ( 1 === event.buttons ) {
									onDragOver( row, col );
								}
							} }
						/>
					)
				);
				continue;
			}

			const slot = undefined === tile.zone ? null : zones[ tile.zone ]?.palette_slot ?? null;
			const className = [ 'rv-seat', null === slot ? '' : `rv-seat--zone-${ slot }` ].filter( Boolean ).join( ' ' );
			const label = labels.get( key ) ?? '';
			cells.push(
				locked ? (
					<span key={ key } className={ className }>
						{ label }
					</span>
				) : (
					<button
						key={ key }
						type="button"
						className={ className }
						aria-label={ label }
						aria-haspopup={ null === tool ? 'true' : undefined }
						onPointerDown={ () => onPress( row, col ) }
						onPointerEnter={ ( event ) => {
							if ( 1 === event.buttons ) {
								onDragOver( row, col );
							}
						} }
					>
						{ label }
					</button>
				)
			);
		}
	}

	return (
		<div className="rv-seatgrid-wrap">
			<div className="rv-seatgrid" style={ { '--rv-seatgrid-cols': grid.cols } as CSSProperties }>
				{ cells }
			</div>
		</div>
	);
}

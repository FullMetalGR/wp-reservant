import { useState } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, Notice, SelectControl, TextControl } from '../../components/ui';
import type { SeatMapGrid } from '../../api/types';
import { GridEditor } from './GridEditor';
import { seededTiles, zoneModifierLabel, type EditorTile, type EditorZone, type Tiles, type Tool } from './layout';

/** Whether the armed tool is the zone brush for `index` - the one Tool shape needing a discriminant. */
function isZoneTool( tool: Tool, index: number ): boolean {
	return null !== tool && 'seat' !== tool && 'erase' !== tool && tool.zone === index;
}

/** The detail page's title row: the map's name, and the lock spelled out where it applies. */
export function EditorHeader( { title, locked }: { title: string; locked: boolean } ) {
	return (
		<>
			<header className="rv-titlerow">
				<h2 className="rv-titlerow__name">{ title }</h2>
				{ locked && <span className="rv-chip rv-chip--past">{ __( 'Locked (in use)', 'reservant' ) }</span> }
			</header>
			{ locked && (
				<Notice status="warning" isDismissible={ false }>
					{ __( 'This seat map is locked: a seat on it is already claimed by an active booking, so it can no longer be edited.', 'reservant' ) }
				</Notice>
			) }
		</>
	);
}

export interface LayoutPanelSectionProps {
	locked: boolean;
	zones: EditorZone[];
	tool: Tool;
	onArm: ( tool: Tool ) => void;
	grid: SeatMapGrid;
	tiles: Tiles;
	labels: Map< string, string >;
	onPress: ( row: number, col: number ) => void;
	onDragOver: ( row: number, col: number ) => void;
	currency: string;
	seatTotal: number;
	hidden: number;
	layoutError: string | null;
}

/**
 * The Layout panel's whole body: the toolbar (editable maps only), the paintable grid, the
 * legend, the seat count, the crop warning and the save's 400 sentence - everything below the
 * panel title, so the editor itself stays a coordinator.
 */
export function LayoutPanelSection( {
	locked,
	zones,
	tool,
	onArm,
	grid,
	tiles,
	labels,
	onPress,
	onDragOver,
	currency,
	seatTotal,
	hidden,
	layoutError,
}: LayoutPanelSectionProps ) {
	return (
		<>
			{ ! locked && <EditorToolbar zones={ zones } tool={ tool } onArm={ onArm } /> }
			<GridEditor
				grid={ grid }
				tiles={ tiles }
				zones={ zones }
				labels={ labels }
				locked={ locked }
				tool={ tool }
				onPress={ onPress }
				onDragOver={ onDragOver }
			/>
			<ZoneLegend zones={ zones } currency={ currency } />
			<p className="rv-faint">
				{ sprintf(
					/* translators: %d: how many seats the grid currently holds. */
					_n( '%d seat.', '%d seats.', seatTotal, 'reservant' ),
					seatTotal
				) }
			</p>
			{ hidden > 0 && (
				<Notice status="warning" isDismissible={ false }>
					{ sprintf(
						/* translators: %d: how many painted seats sit outside the shrunken grid. */
						_n(
							'%d seat sits outside the grid and will not be saved - grow the grid to bring it back.',
							'%d seats sit outside the grid and will not be saved - grow the grid to bring them back.',
							hidden,
							'reservant'
						),
						hidden
					) }
				</Notice>
			) }
			{ null !== layoutError && (
				<Notice status="error" isDismissible={ false }>
					{ layoutError }
				</Notice>
			) }
		</>
	);
}

/**
 * The painting toolbar: Select (the inspector's opener), the seat brush, one brush per zone
 * wearing its colour dot, and the eraser. Rendered only on an editable map - a locked one has
 * nothing to arm.
 */
function EditorToolbar( { zones, tool, onArm }: { zones: EditorZone[]; tool: Tool; onArm: ( tool: Tool ) => void } ) {
	return (
		<div className="rv-seg" role="group" aria-label={ __( 'Painting tool', 'reservant' ) }>
			<button type="button" className="rv-seg__option" aria-pressed={ null === tool } onClick={ () => onArm( null ) }>
				{ __( 'Select', 'reservant' ) }
			</button>
			<button type="button" className="rv-seg__option" aria-pressed={ 'seat' === tool } onClick={ () => onArm( 'seat' ) }>
				{ __( 'Seats', 'reservant' ) }
			</button>
			{ zones.map( ( zone, index ) => (
				<button
					key={ index }
					type="button"
					className="rv-seg__option"
					aria-pressed={ isZoneTool( tool, index ) }
					onClick={ () => onArm( { zone: index } ) }
				>
					<span className={ `rv-zonelegend__dot rv-zonelegend__dot--${ zone.palette_slot }` } aria-hidden="true" />
					{ ' ' }
					{ zone.name }
				</button>
			) ) }
			<button type="button" className="rv-seg__option" aria-pressed={ 'erase' === tool } onClick={ () => onArm( 'erase' ) }>
				{ __( 'Erase', 'reservant' ) }
			</button>
		</div>
	);
}

/** The legend under the grid: each zone's dot, name and resolved modifier. */
function ZoneLegend( { zones, currency }: { zones: EditorZone[]; currency: string } ) {
	if ( 0 === zones.length ) {
		return null;
	}
	return (
		<div className="rv-zonelegend">
			{ zones.map( ( zone, index ) => (
				<span className="rv-zonelegend__chip" key={ index }>
					<span className={ `rv-zonelegend__dot rv-zonelegend__dot--${ zone.palette_slot }` } aria-hidden="true" />
					{ zone.name } { zoneModifierLabel( zone, currency ) }
				</span>
			) ) }
		</div>
	);
}

export interface SeedPanelProps {
	/** A locked map has nothing to fill - the panel renders itself away. */
	locked: boolean;
	/** An existing grid demands the armed double-press before it is replaced. */
	hasTiles: boolean;
	maxRows: number;
	maxCols: number;
	onFill: ( built: { grid: SeatMapGrid; tiles: Tiles } ) => void;
	/** A fill too wide for the editor's caps - surfaced where the editor's other layout errors show. */
	onOverflow: ( message: string ) => void;
}

/**
 * The fill helper, whole: its three inputs, the armed double-press confirm, and the build. It
 * replaces the old spec text's one virtue - speed on boring layouts - so a plain theatre takes
 * five seconds and a U takes clicks from there. Owns its own input state; only a completed fill
 * (or an impossible one) leaves the panel.
 */
export function SeedPanel( { locked, hasTiles, maxRows, maxCols, onFill, onOverflow }: SeedPanelProps ) {
	const [ rows, setRows ] = useState( '8' );
	const [ perRow, setPerRow ] = useState( '10' );
	const [ gaps, setGaps ] = useState( '' );
	const [ armed, setArmed ] = useState( false );

	if ( locked ) {
		return null;
	}

	function fill(): void {
		if ( hasTiles && ! armed ) {
			setArmed( true );
			return;
		}
		const built = seededTiles(
			Math.min( Math.max( parseInt( rows, 10 ) || 1, 1 ), maxRows ),
			Math.max( parseInt( perRow, 10 ) || 1, 1 ),
			gaps
				.split( ',' )
				.map( ( gap ) => parseInt( gap.trim(), 10 ) )
				.filter( ( gap ) => ! Number.isNaN( gap ) )
		);
		setArmed( false );
		if ( built.grid.cols > maxCols ) {
			onOverflow( sprintf(
				/* translators: %d: the widest grid the editor allows. */
				__( 'That fill needs more than %d columns.', 'reservant' ),
				maxCols
			) );
			return;
		}
		onFill( built );
	}

	return (
		<div className="rv-row">
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 1 }
				label={ __( 'Rows to fill', 'reservant' ) }
				value={ rows }
				onChange={ setRows }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 1 }
				label={ __( 'Seats per row', 'reservant' ) }
				value={ perRow }
				onChange={ setPerRow }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Gaps after seats', 'reservant' ) }
				help={ __( 'Comma-separated, e.g. "6" for a centre aisle.', 'reservant' ) }
				value={ gaps }
				onChange={ setGaps }
			/>
			<Button variant="secondary" onClick={ fill }>
				{ armed ? __( 'Click again to replace the grid', 'reservant' ) : __( 'Fill rows', 'reservant' ) }
			</Button>
		</div>
	);
}

export interface SeatInspectorProps {
	tile: EditorTile;
	zones: EditorZone[];
	locked: boolean;
	onEdit: ( patch: { name?: string; zone?: number | undefined } ) => void;
	onClose: () => void;
}

/**
 * The Select tool's landing: rename the one seat (blank returns it to the auto rule) or assign
 * its zone one-off, without arming a brush for it. The seat's identity is the wrapping
 * `PanelSection`'s title - the editor owns that.
 */
export function SeatInspector( { tile, zones, locked, onEdit, onClose }: SeatInspectorProps ) {
	return (
		<>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Seat name', 'reservant' ) }
				help={ __( 'Leave blank for the automatic name.', 'reservant' ) }
				value={ tile.name ?? '' }
				disabled={ locked }
				onChange={ ( value ) => onEdit( { name: '' === value ? undefined : value } ) }
			/>
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Zone', 'reservant' ) }
				value={ undefined === tile.zone ? '' : String( tile.zone ) }
				options={ [
					{ label: __( 'No zone', 'reservant' ), value: '' },
					...zones.map( ( zone, index ) => ( { label: zone.name, value: String( index ) } ) ),
				] }
				disabled={ locked }
				onChange={ ( value ) => onEdit( { zone: '' === value ? undefined : Number( value ) } ) }
			/>
			<div>
				<Button variant="tertiary" onClick={ onClose }>
					{ __( 'Close', 'reservant' ) }
				</Button>
			</div>
		</>
	);
}

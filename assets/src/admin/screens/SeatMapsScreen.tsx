import { useState } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, Notice, Spinner, TextControl } from '../components/ui';
import { isReferencedConflict } from '../api/client';
import { useSaveSeatMap, useSeatMaps, useSettings } from '../api/queries';
import type { SeatMap, SeatMapGrid } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts, type ToastContextValue } from '../components/Toasts';
import { ApiError, errorMessage } from '../../shared';
import { PanelSection } from './services/pageChrome';
import { ZonesPanel } from './seatmaps/ZonesPanel';
import { EditorHeader, LayoutPanelSection, SeatInspector, SeedPanel } from './seatmaps/editorPanels';
import {
	applyPaint,
	canSaveMap,
	dropZone,
	editorTiles,
	editorZones,
	hiddenCount,
	orderedKeys,
	patchTile,
	retoolAfterZonesChange,
	savePayload,
	tileKey,
	tileLabels,
	type EditorZone,
	type Tiles,
	type Tool,
} from './seatmaps/layout';

/** The server's caps (`SeatMapLayout`), enforced here too so the steppers cannot promise an unsavable grid. */
const MAX_ROWS = 26;
const MAX_COLS = 40;

/**
 * The maps a 409 `referenced` has been observed for this session. Module-level rather than screen
 * state on purpose: the screen remounts between the list and a map's page (the route-keyed error
 * boundary), and a lock that evaporated on navigation would invite retrying the same doomed edit.
 * There is no "is this map locked" GET field to read instead - save-time discovery is all there
 * is. `resetSeatMapLocks()` exists for tests, which share module state.
 */
const lockedMapIds = new Set< number >();

export function resetSeatMapLocks(): void {
	lockedMapIds.clear();
}

function mapTitle( map: SeatMap | null ): string {
	return null === map ? __( 'New seat map', 'reservant' ) : map.name;
}

/** The editor state a save answer or failure writes back into - named once, so the two handlers cannot drift. */
interface EditorSetters {
	setName: ( value: string ) => void;
	setGrid: ( value: SeatMapGrid ) => void;
	setZones: ( value: EditorZone[] ) => void;
	setTiles: ( value: Tiles ) => void;
	setInspecting: ( value: string | null ) => void;
}

/**
 * A save's landing: the first save of a new map routes to `#/{id}` (the create-then-detail
 * motion every create form shares); an existing map re-seeds the whole editor from the server's
 * answer, so what is on screen is exactly what is stored - auto labels, zone ids and all.
 */
function applySavedMap(
	saved: SeatMap,
	map: SeatMap | null,
	currency: string,
	addToast: ToastContextValue[ 'addToast' ],
	set: EditorSetters
): void {
	addToast( __( 'Seat map saved.', 'reservant' ) );
	if ( null === map ) {
		window.location.hash = `#/${ saved.id }`;
		return;
	}
	set.setName( saved.name );
	set.setGrid( saved.grid );
	set.setZones( editorZones( saved, currency ) );
	set.setTiles( editorTiles( saved ) );
	set.setInspecting( null );
}

/**
 * A save's refusals, each to its own surface: a 400 is the layout's own sentence
 * (`LayoutError` - `Errors::badRequest()` puts it in `detail`, which `errorMessage()` prefers),
 * shown beside the grid it is about; a 409 `referenced` locks the map for the session; anything
 * else is an ordinary error toast.
 */
function saveMapFailure(
	error: Error,
	map: SeatMap | null,
	addToast: ToastContextValue[ 'addToast' ],
	set: { setLayoutError: ( value: string | null ) => void; setLocked: ( value: boolean ) => void }
): void {
	if ( error instanceof ApiError && 400 === error.status ) {
		set.setLayoutError( errorMessage( error ) );
		return;
	}
	if ( isReferencedConflict( error ) && null !== map ) {
		lockedMapIds.add( map.id );
		set.setLocked( true );
		addToast( errorMessage( error ), 'error' );
		return;
	}
	addToast( errorMessage( error ), 'error' );
}

/** "Seat maps / Main hall" - the trail ends where the operator stands, and the first crumb is the way back. */
function SeatMapCrumbs( { name }: { name: string } ) {
	return (
		<nav className="rv-crumbs" aria-label={ __( 'Breadcrumb', 'reservant' ) }>
			<a
				href="#/"
				onClick={ ( event ) => {
					event.preventDefault();
					window.location.hash = '';
				} }
			>
				{ __( 'Seat maps', 'reservant' ) }
			</a>
			<span aria-hidden="true">/</span>
			<span>{ name }</span>
		</nav>
	);
}

interface SeatMapDetailPageProps {
	/** The persisted map this page edits, or null for `#/new`. */
	map: SeatMap | null;
}

/**
 * The settings gate in front of the editor: flat zone modifiers are money, and money display
 * needs the site currency BEFORE the editor seeds its typed-amount state - seeding on a EUR
 * guess and re-scaling when a JPY answer lands would corrupt what the admin is mid-typing.
 */
function SeatMapDetailPage( { map }: SeatMapDetailPageProps ) {
	const settingsQuery = useSettings();
	if ( settingsQuery.isLoading ) {
		return <Spinner />;
	}
	if ( undefined === settingsQuery.data ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ __( 'Could not load settings.', 'reservant' ) }
			</Notice>
		);
	}
	return <SeatMapEditor map={ map } currency={ settingsQuery.data.currency } />;
}

/**
 * One seat map, on its own page: `admin.php?page=reservant-seat-maps#/{id}`, or `#/new` while
 * creating - the same shell every other Set up record edits in. The grid IS the editor: every
 * tile is a paintable button, the toolbar arms what a press paints (seats, a zone, the eraser -
 * or Select, which opens a seat's inspector), auto names recompute live as tiles toggle, and the
 * whole layout saves in one act. Shrinking the grid HIDES out-of-bounds tiles rather than
 * destroying them - growing back restores, only a save forgets - which is why the crop needs a
 * notice, not a confirm.
 *
 * The 409 lock survives from the text-spec era unchanged: once any seat is claimed by an active
 * booking the map renders read-only, because repainting would renumber seats a live claim still
 * names (`SeatMapsAdminController`'s own class docblock).
 */
function SeatMapEditor( { map, currency }: { map: SeatMap | null; currency: string } ) {
	const { addToast } = useToasts();
	const saveSeatMap = useSaveSeatMap();

	const [ name, setName ] = useState( map?.name ?? '' );
	const [ grid, setGrid ] = useState< SeatMapGrid >( map?.grid ?? { rows: 5, cols: 8 } );
	const [ zones, setZones ] = useState< EditorZone[] >( null === map ? [] : editorZones( map, currency ) );
	const [ tiles, setTiles ] = useState< Tiles >( null === map ? new Map() : editorTiles( map ) );
	// A fresh map opens with the seat brush armed - painting is the first act. An existing one
	// opens on Select: reading and renaming are likelier than repainting.
	const [ tool, setTool ] = useState< Tool >( null === map ? 'seat' : null );
	const [ inspecting, setInspecting ] = useState< string | null >( null );
	const [ layoutError, setLayoutError ] = useState< string | null >( null );
	const [ locked, setLocked ] = useState( () => null !== map && lockedMapIds.has( map.id ) );

	const labels = tileLabels( tiles, grid );
	const seatTotal = orderedKeys( tiles, grid ).length;

	// The press/drag decision is `applyPaint()`'s, whole - this handler only names the setters.
	const paint = ( row: number, col: number, dragging: boolean ): void =>
		applyPaint( tiles, tool, tileKey( row, col ), dragging, inspecting, {
			tiles: setTiles,
			inspect: setInspecting,
		} );

	function resize( patch: Partial< SeatMapGrid > ): void {
		setGrid( { ...grid, ...patch } );
	}

	function handleSave(): void {
		setLayoutError( null );
		saveSeatMap.mutate(
			{ id: map?.id, ...savePayload( name, grid, zones, tiles, currency ) },
			{
				onSuccess: ( saved ) =>
					applySavedMap( saved, map, currency, addToast, { setName, setGrid, setZones, setTiles, setInspecting } ),
				onError: ( error ) => saveMapFailure( error, map, addToast, { setLayoutError, setLocked } ),
			}
		);
	}

	const title = mapTitle( map );
	const inspected = null === inspecting ? undefined : tiles.get( inspecting );

	return (
		<div className="rv-form rv-stack">
			<SeatMapCrumbs name={ title } />
			<EditorHeader title={ title } locked={ locked } />

			<PanelSection title={ __( 'Basics', 'reservant' ) }>
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Name', 'reservant' ) }
					value={ name }
					disabled={ locked }
					onChange={ setName }
				/>
				<div className="rv-row">
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 1 }
						max={ MAX_ROWS }
						label={ __( 'Grid rows', 'reservant' ) }
						value={ String( grid.rows ) }
						disabled={ locked }
						onChange={ ( value ) => resize( { rows: Math.min( Math.max( parseInt( value, 10 ) || 1, 1 ), MAX_ROWS ) } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 1 }
						max={ MAX_COLS }
						label={ __( 'Grid columns', 'reservant' ) }
						value={ String( grid.cols ) }
						disabled={ locked }
						onChange={ ( value ) => resize( { cols: Math.min( Math.max( parseInt( value, 10 ) || 1, 1 ), MAX_COLS ) } ) }
					/>
				</div>
				<SeedPanel
					locked={ locked }
					hasTiles={ tiles.size > 0 }
					maxRows={ MAX_ROWS }
					maxCols={ MAX_COLS }
					onFill={ ( built ) => {
						setLayoutError( null );
						setGrid( built.grid );
						setTiles( built.tiles );
						setInspecting( null );
					} }
					onOverflow={ setLayoutError }
				/>
			</PanelSection>

			<PanelSection title={ __( 'Zones', 'reservant' ) }>
				<ZonesPanel
					zones={ zones }
					currency={ currency }
					disabled={ locked }
					onChange={ ( next ) => {
						setZones( next );
						// A zone brush pointing past the shortened list would paint garbage.
						setTool( retoolAfterZonesChange( tool, next.length ) );
					} }
					onDelete={ ( index ) => {
						setZones( zones.filter( ( _, at ) => at !== index ) );
						setTiles( dropZone( tiles, index ) );
						setTool( null );
					} }
				/>
			</PanelSection>

			<PanelSection title={ __( 'Layout', 'reservant' ) }>
				<LayoutPanelSection
					locked={ locked }
					zones={ zones }
					tool={ tool }
					onArm={ setTool }
					grid={ grid }
					tiles={ tiles }
					labels={ labels }
					onPress={ ( row, col ) => paint( row, col, false ) }
					onDragOver={ ( row, col ) => paint( row, col, true ) }
					currency={ currency }
					seatTotal={ seatTotal }
					hidden={ hiddenCount( tiles, grid ) }
					layoutError={ layoutError }
				/>
			</PanelSection>

			{ null !== inspecting && undefined !== inspected && (
				<PanelSection
					/* translators: %s: the seat's current name. */
					title={ sprintf( __( 'Seat %s', 'reservant' ), labels.get( inspecting ) ?? '' ) }
				>
					<SeatInspector
						tile={ inspected }
						zones={ zones }
						locked={ locked }
						onEdit={ ( patch ) => setTiles( patchTile( tiles, inspecting, patch ) ) }
						onClose={ () => setInspecting( null ) }
					/>
				</PanelSection>
			) }

			<div className="rv-savebar">
				<Button
					variant="primary"
					disabled={ ! canSaveMap( name, seatTotal, locked ) }
					isBusy={ saveSeatMap.isPending }
					onClick={ handleSave }
				>
					{ __( 'Save seat map', 'reservant' ) }
				</Button>
			</div>
		</div>
	);
}

/** The hash id resolved to its page - `#/new`, a map's own page, or the not-found notice. */
function SeatMapDetailRoute( { id }: { id: string } ) {
	const seatMapsQuery = useSeatMaps();

	if ( 'new' === id ) {
		return <SeatMapDetailPage map={ null } />;
	}

	if ( seatMapsQuery.isLoading ) {
		return <Spinner />;
	}
	if ( seatMapsQuery.isError ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ __( 'Could not load seat maps.', 'reservant' ) }
			</Notice>
		);
	}

	const map = ( seatMapsQuery.data ?? [] ).find( ( row ) => row.id === Number( id ) );
	if ( undefined === map ) {
		return (
			<div className="rv-stack">
				<div>
					<Button variant="link" onClick={ () => ( window.location.hash = '' ) }>
						{ __( 'Back to the list', 'reservant' ) }
					</Button>
				</div>
				<Notice status="warning" isDismissible={ false }>
					{ __( 'No seat map with this id.', 'reservant' ) }
				</Notice>
			</div>
		);
	}

	return <SeatMapDetailPage map={ map } />;
}

export interface SeatMapsScreenProps {
	/** The detail hash's id, from `App.parseHash` - absent on the bare list URL. */
	id?: string;
}

export function SeatMapsScreen( { id }: SeatMapsScreenProps ) {
	// Branch before any hook: the list and a detail page each own their own hook set, and the
	// route key App puts on the error boundary remounts this component when the hash id changes.
	if ( undefined !== id ) {
		return <SeatMapDetailRoute id={ id } />;
	}
	return <SeatMapList />;
}

/**
 * The seat map catalog screen: the list alone - a row routes to the map's own page
 * (`SeatMapEditor`), where the grid, the zones and the 409 lock live.
 */
function SeatMapList() {
	const seatMapsQuery = useSeatMaps();
	const seatMaps = seatMapsQuery.data ?? [];

	return (
		<div className="rv-stack">
			{ seatMapsQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load seat maps.', 'reservant' ) }
				</Notice>
			) }
			{ seatMapsQuery.isLoading && <Spinner /> }

			<div>
				<Button variant="primary" onClick={ () => ( window.location.hash = '#/new' ) }>
					{ __( 'New seat map', 'reservant' ) }
				</Button>
			</div>

			{ 0 === seatMaps.length ? (
				<div className="rv-panel rv-empty">
					<p className="rv-empty__title">{ __( 'No seat maps yet', 'reservant' ) }</p>
					<p>{ __( 'A seat map gives an event named seats instead of a headcount.', 'reservant' ) }</p>
				</div>
			) : (
				<div className="rv-tablewrap">
					{ /* The list-screen head every catalog card carries: what this table is, and how
					     many rows it holds. The count is of MAPS, not seats - the Seats column already
					     counts those per row. */ }
					<div className="rv-panel__head">
						<h2 className="rv-panel__title">{ __( 'Seat maps', 'reservant' ) }</h2>
						<span className="rv-panel__meta">
							{ sprintf(
								/* translators: %d: how many seat maps the table is showing. */
								_n( '%d seat map', '%d seat maps', seatMaps.length, 'reservant' ),
								seatMaps.length
							) }
						</span>
					</div>
					<table className="rv-table">
						<thead>
							<tr>
								<th>{ __( 'Name', 'reservant' ) }</th>
								<th className="rv-table__num">{ __( 'Seats', 'reservant' ) }</th>
								<th className="rv-table__num">{ __( 'Zones', 'reservant' ) }</th>
								<th>{ __( 'Status', 'reservant' ) }</th>
							</tr>
						</thead>
						<tbody>
							{ seatMaps.map( ( map ) => (
								<tr
									key={ map.id }
									className="rv-table__row--pick"
									onClick={ () => ( window.location.hash = `#/${ map.id }` ) }
								>
									<td>
										<RowSelectButton label={ map.name } onSelect={ () => ( window.location.hash = `#/${ map.id }` ) } />
									</td>
									<td className="rv-table__num">{ map.seats.length }</td>
									<td className="rv-table__num">{ map.zones.length }</td>
									<td>
										<span className={ lockedMapIds.has( map.id ) ? 'rv-chip rv-chip--past' : 'rv-chip' }>
											{ lockedMapIds.has( map.id ) ? __( 'Locked (in use)', 'reservant' ) : __( 'Editable', 'reservant' ) }
										</span>
									</td>
								</tr>
							) ) }
						</tbody>
					</table>
				</div>
			) }
		</div>
	);
}

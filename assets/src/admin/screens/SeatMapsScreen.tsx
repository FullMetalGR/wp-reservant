import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, Notice, Spinner, TextControl } from '../components/ui';
import { isReferencedConflict } from '../api/client';
import { useSaveSeatMap, useSeatMaps, useSettings } from '../api/queries';
import type { SeatMap } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts, type ToastContextValue } from '../components/Toasts';
import { ApiError, errorMessage } from '../../shared';
import { PanelSection } from './services/pageChrome';
import { ZonesPanel } from './seatmaps/ZonesPanel';
import { EditorHeader, LayoutPanelSection, SeatInspector, SeedPanel } from './seatmaps/editorPanels';
import { MAX_COLS, MAX_ROWS, useSeatMapEditor, type EditorActions } from './seatmaps/editorState';
import { canSaveMap, hiddenCount, orderedKeys, savePayload, tileLabels } from './seatmaps/layout';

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

/**
 * A save's landing: the first save of a new map routes to `#/{id}` (the create-then-detail
 * motion every create form shares); an existing map re-seeds the whole editor from the server's
 * answer through the state module's `saved` transition, so what is on screen is exactly what is
 * stored - auto labels, zone ids and all.
 */
function applySavedMap(
	saved: SeatMap,
	map: SeatMap | null,
	addToast: ToastContextValue[ 'addToast' ],
	actions: EditorActions
): void {
	addToast( __( 'Seat map saved.', 'reservant' ) );
	if ( null === map ) {
		window.location.hash = `#/${ saved.id }`;
		return;
	}
	actions.saved( saved );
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
	actions: EditorActions
): void {
	if ( error instanceof ApiError && 400 === error.status ) {
		actions.saveRefused( errorMessage( error ) );
		return;
	}
	if ( isReferencedConflict( error ) && null !== map ) {
		lockedMapIds.add( map.id );
		actions.lockRefused();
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

	// The whole editor state and its invariants, one module (`editorState.ts`): a press paints or
	// inspects, a zone deletion disarms its brush and remaps tiles in the same transition, and a
	// save answer re-seeds the layout - the screen only renders and dispatches.
	const { state, actions } = useSeatMapEditor( {
		map,
		currency,
		locked: null !== map && lockedMapIds.has( map.id ),
	} );

	const labels = tileLabels( state.tiles, state.grid );
	const seatTotal = orderedKeys( state.tiles, state.grid ).length;

	function handleSave(): void {
		actions.saveStarted();
		saveSeatMap.mutate(
			{ id: map?.id, ...savePayload( state.name, state.grid, state.zones, state.tiles, currency ) },
			{
				onSuccess: ( saved ) => applySavedMap( saved, map, addToast, actions ),
				onError: ( error ) => saveMapFailure( error, map, addToast, actions ),
			}
		);
	}

	const title = mapTitle( map );
	const inspected = null === state.inspecting ? undefined : state.tiles.get( state.inspecting );

	return (
		<div className="rv-form rv-stack">
			<SeatMapCrumbs name={ title } />
			<EditorHeader title={ title } locked={ state.locked } />

			<PanelSection title={ __( 'Basics', 'reservant' ) }>
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Name', 'reservant' ) }
					value={ state.name }
					disabled={ state.locked }
					onChange={ actions.rename }
				/>
				<div className="rv-row">
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 1 }
						max={ MAX_ROWS }
						label={ __( 'Grid rows', 'reservant' ) }
						value={ String( state.grid.rows ) }
						disabled={ state.locked }
						onChange={ ( value ) => actions.resize( { rows: parseInt( value, 10 ) || 1 } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 1 }
						max={ MAX_COLS }
						label={ __( 'Grid columns', 'reservant' ) }
						value={ String( state.grid.cols ) }
						disabled={ state.locked }
						onChange={ ( value ) => actions.resize( { cols: parseInt( value, 10 ) || 1 } ) }
					/>
				</div>
				<SeedPanel
					locked={ state.locked }
					hasTiles={ state.tiles.size > 0 }
					maxRows={ MAX_ROWS }
					maxCols={ MAX_COLS }
					onFill={ ( built ) => actions.seed( built.grid, built.tiles ) }
					onOverflow={ actions.seedOverflow }
				/>
			</PanelSection>

			<PanelSection title={ __( 'Zones', 'reservant' ) }>
				<ZonesPanel
					zones={ state.zones }
					currency={ currency }
					disabled={ state.locked }
					onChange={ actions.zonesChanged }
					onDelete={ actions.zoneDeleted }
				/>
			</PanelSection>

			<PanelSection title={ __( 'Layout', 'reservant' ) }>
				<LayoutPanelSection
					locked={ state.locked }
					zones={ state.zones }
					tool={ state.tool }
					onArm={ actions.arm }
					grid={ state.grid }
					tiles={ state.tiles }
					labels={ labels }
					onPress={ ( row, col ) => actions.paint( row, col, false ) }
					onDragOver={ ( row, col ) => actions.paint( row, col, true ) }
					currency={ currency }
					seatTotal={ seatTotal }
					hidden={ hiddenCount( state.tiles, state.grid ) }
					layoutError={ state.layoutError }
				/>
			</PanelSection>

			{ null !== state.inspecting && undefined !== inspected && (
				<PanelSection
					/* translators: %s: the seat's current name. */
					title={ sprintf( __( 'Seat %s', 'reservant' ), labels.get( state.inspecting ) ?? '' ) }
				>
					<SeatInspector
						tile={ inspected }
						zones={ state.zones }
						locked={ state.locked }
						onEdit={ actions.editTile }
						onClose={ actions.closeInspector }
					/>
				</PanelSection>
			) }

			<div className="rv-savebar">
				<Button
					variant="primary"
					disabled={ ! canSaveMap( state.name, seatTotal, state.locked ) }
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

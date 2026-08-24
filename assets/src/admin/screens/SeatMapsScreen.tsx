import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Modal, Notice, Spinner, TextControl, TextareaControl } from '../components/ui';
import { isReferencedConflict } from '../api/client';
import { useSaveSeatMap, useSeatMaps } from '../api/queries';
import type { Seat, SeatMap } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts } from '../components/Toasts';
import { ApiError, errorMessage } from '../../shared';

const EXAMPLE_SPEC = 'rows A-J, 12 per row, aisle after 6';

interface SeatRow {
	sortRow: number;
	seats: Seat[];
}

/**
 * Groups a map's seats into rows by `sort_row` (never assumed contiguous or 1-based - a spec's
 * rows are lettered, `SeatMapSpec::seats()` numbers `sort_row` off that label range), each row's
 * own seats ordered by `sort_col` - the shape `SeatMapPreview` renders.
 */
function groupIntoRows( seats: Seat[] ): SeatRow[] {
	const byRow = new Map< number, Seat[] >();
	for ( const seat of seats ) {
		const row = byRow.get( seat.sort_row ) ?? [];
		row.push( seat );
		byRow.set( seat.sort_row, row );
	}
	return Array.from( byRow.entries() )
		.sort( ( [ a ], [ b ] ) => a - b )
		.map( ( [ sortRow, rowSeats ] ) => ( { sortRow, seats: [ ...rowSeats ].sort( ( a, b ) => a.sort_col - b.sort_col ) } ) );
}

/**
 * How many places this map actually sells. `seats` carries every CELL, aisles included (see
 * `SeatMapSpec::seats()`), so a plain `length` over-reports a map with aisles by one per aisle and
 * disagrees with the capacity the server derives for an occurrence, which is seats only.
 */
function seatCount( seats: Seat[] ): number {
	return seats.filter( ( seat ) => 'seat' === seat.kind ).length;
}

function cellLabel( seat: Seat ): string {
	return 'seat' === seat.kind ? seat.seat_label : '';
}

/**
 * The live grid preview (Task 16 brief): one row element per distinct `sort_row`, one cell per
 * seat - chips for `kind` (seat/aisle/blocked), the aisle/blocked ones marked distinctly via both
 * `data-kind` and a `--{kind}` class. Server-driven, not a client-side spec parser: it renders
 * whatever `seats` the currently loaded map carries, which only changes once a save round-trips
 * through `SeatMapSpec::parse()` on the server - there is no local grammar for the spec text here,
 * so a brand-new, unsaved map has nothing to preview yet.
 */
export function SeatMapPreview( { seats }: { seats: Seat[] } ) {
	const rows = groupIntoRows( seats );
	return (
		<div className="reservant-seatmap-preview">
			{ rows.map( ( row ) => (
				<div className="reservant-seatmap-preview__row" data-testid="seatmap-row" key={ row.sortRow }>
					{ row.seats.map( ( seat ) => (
						<span
							key={ seat.id }
							data-testid="seatmap-cell"
							data-kind={ seat.kind }
							className={ `reservant-seatmap-preview__cell reservant-seatmap-preview__cell--${ seat.kind }` }
						>
							{ cellLabel( seat ) }
						</span>
					) ) }
				</div>
			) ) }
		</div>
	);
}

interface SeatMapListProps {
	seatMaps: SeatMap[];
	selectedId: number | null;
	lockedIds: ReadonlySet< number >;
	onSelect: ( id: number ) => void;
	onNew: () => void;
}

function SeatMapList( { seatMaps, selectedId, lockedIds, onSelect, onNew }: SeatMapListProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			<Button variant="primary" onClick={ onNew }>
				{ __( 'New seat map', 'reservant' ) }
			</Button>
			{ 0 === seatMaps.length ? (
				<div className="rv-panel rv-empty">
					<p className="rv-empty__title">{ __( 'No seat maps yet', 'reservant' ) }</p>
					<p>{ __( 'A seat map gives an event named seats instead of a headcount.', 'reservant' ) }</p>
				</div>
			) : (
				<div className="rv-tablewrap">
					<table className="rv-table">
						<thead>
							<tr>
								<th>{ __( 'Name', 'reservant' ) }</th>
								<th className="rv-table__num">{ __( 'Seats', 'reservant' ) }</th>
								<th>{ __( 'Status', 'reservant' ) }</th>
							</tr>
						</thead>
						<tbody>
							{ seatMaps.map( ( map ) => (
								<tr
									key={ map.id }
									className={ map.id === selectedId ? 'rv-table__row--pick rv-table__row--selected' : 'rv-table__row--pick' }
									onClick={ () => onSelect( map.id ) }
								>
									<td>
										<RowSelectButton label={ map.name } isSelected={ map.id === selectedId } onSelect={ () => onSelect( map.id ) } />
									</td>
									<td className="rv-table__num">{ seatCount( map.seats ) }</td>
									<td>
										<span className={ lockedIds.has( map.id ) ? 'rv-chip rv-chip--past' : 'rv-chip' }>
											{ lockedIds.has( map.id ) ? __( 'Locked (in use)', 'reservant' ) : __( 'Editable', 'reservant' ) }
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

/**
 * The seat map catalog screen (Task 16 brief): a list, a name/spec editor with the live
 * `SeatMapPreview`, inline parse errors surfaced from a 400 (`SpecParseError`'s own message,
 * forwarded verbatim in `ApiError.detail`), and an edit lock once a save answers 409 `referenced` -
 * some seat on the map is already claimed by an active booking, so re-parsing it would silently
 * renumber a seat a live claim still names (`SeatMapsAdminController`'s own class docblock). The
 * lock is per-map and client-side only (there is no "is this map locked" GET field); it persists
 * for the rest of this session once observed, so a caller cannot retry the same doomed edit twice.
 *
 * The editor lives in a right-hand drawer (the `BookingDrawer` pattern) rather than below the
 * list, with Save pinned in the footer. Unlike the services drawer it STAYS OPEN after a save:
 * the preview is server-parsed, so saving is the only way to see what a spec means, and writing
 * one is a type-save-look loop - a drawer that closed on every save would have to be reopened for
 * every iteration of the one workflow this screen exists for.
 */
export function SeatMapsScreen() {
	const { addToast } = useToasts();
	const seatMapsQuery = useSeatMaps();
	const saveSeatMap = useSaveSeatMap();

	// `selectedId` outlives the drawer: it doubles as the list's highlight, so the map just edited
	// stays marked after the drawer closes. `editorOpen` is its own flag for the same reason as in
	// `ServicesScreen` - highlight and editor stopped being one fact when the editor gained a
	// lifecycle of its own.
	const [ editorOpen, setEditorOpen ] = useState( false );
	const [ selectedId, setSelectedId ] = useState< number | null >( null );
	const [ name, setName ] = useState( '' );
	const [ spec, setSpec ] = useState( '' );
	// What the drawer opened with (or last saved) - the reference the discard prompt compares
	// against before letting an Escape or backdrop click throw typed input away.
	const [ baseline, setBaseline ] = useState( { name: '', spec: '' } );
	const [ parseError, setParseError ] = useState< string | null >( null );
	const [ lockedIds, setLockedIds ] = useState< ReadonlySet< number > >( new Set() );
	// The map a save just answered with, kept only until another row is selected. `GET
	// /admin/seat-maps` carries every row's `seats` (`SeatMapsAdminController::index()`), so the
	// selected row's grid is normally read straight off the list - but a save's own invalidation
	// refetch is asynchronous, and a re-parsed spec's NEW grid is already in hand before it lands.
	// Preferring it here is what makes the preview show what was just saved rather than the previous
	// parse for the width of that refetch.
	const [ savedMap, setSavedMap ] = useState< SeatMap | null >( null );

	const seatMaps = seatMapsQuery.data ?? [];
	const listed = seatMaps.find( ( map ) => map.id === selectedId ) ?? null;
	const selected = null !== savedMap && savedMap.id === selectedId ? savedMap : listed;
	const isLocked = null !== selectedId && lockedIds.has( selectedId );

	function selectMap( id: number ): void {
		const map = seatMaps.find( ( entry ) => entry.id === id );
		if ( undefined === map ) {
			return;
		}
		setSelectedId( id );
		setName( map.name );
		setSpec( map.spec );
		setBaseline( { name: map.name, spec: map.spec } );
		setParseError( null );
		setSavedMap( null );
		setEditorOpen( true );
	}

	function startNew(): void {
		setSelectedId( null );
		setName( '' );
		setSpec( '' );
		setBaseline( { name: '', spec: '' } );
		setParseError( null );
		setSavedMap( null );
		setEditorOpen( true );
	}

	/**
	 * Every way out of the drawer funnels through here. A drawer dismisses on Escape and backdrop
	 * clicks - accidents the old always-on-screen editor could not have - so unsaved input is
	 * guarded by a prompt rather than discarded silently. A LOCKED map is exempt: its inputs are
	 * disabled and a 409-locked edit can never be saved, so there is nothing a prompt could help
	 * the admin keep - asking would only make the lock feel like a fault of theirs.
	 */
	function requestCloseEditor(): void {
		const dirty = ! isLocked && ( name !== baseline.name || spec !== baseline.spec );
		if ( dirty && ! window.confirm( __( 'Discard unsaved changes to this seat map?', 'reservant' ) ) ) {
			return;
		}
		setEditorOpen( false );
	}

	function handleSave(): void {
		setParseError( null );
		saveSeatMap.mutate(
			{ id: selectedId ?? undefined, name, spec },
			{
				onSuccess: ( saved ) => {
					addToast( __( 'Seat map saved.', 'reservant' ) );
					setSelectedId( saved.id );
					setSavedMap( saved );
					// The drawer stays open (see the class docblock) with the form re-seeded from
					// the server's answer, so what is on screen is exactly what is stored - and the
					// baseline moves with it, so closing after a landed save never prompts about
					// changes that are not, in fact, unsaved.
					setName( saved.name );
					setSpec( saved.spec );
					setBaseline( { name: saved.name, spec: saved.spec } );
				},
				onError: ( error ) => {
					// A 400 here is a `SpecParseError` - `Rest\Errors::badRequest()` puts the parser's
					// own sentence in `detail` (its `message` is the useless literal
					// `invalid_request`), which `errorMessage()` is precisely what prefers.
					if ( error instanceof ApiError && 400 === error.status ) {
						setParseError( errorMessage( error ) );
						return;
					}
					if ( isReferencedConflict( error ) && null !== selectedId ) {
						setLockedIds( ( current ) => new Set( current ).add( selectedId ) );
						addToast( errorMessage( error ), 'error' );
						return;
					}
					addToast( errorMessage( error ), 'error' );
				},
			}
		);
	}

	const canSave = '' !== name.trim() && '' !== spec.trim() && ! isLocked;

	return (
		<div className="rv-stack">
			{ seatMapsQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load seat maps.', 'reservant' ) }
				</Notice>
			) }
			{ seatMapsQuery.isLoading && <Spinner /> }

			<SeatMapList seatMaps={ seatMaps } selectedId={ selectedId } lockedIds={ lockedIds } onSelect={ selectMap } onNew={ startNew } />

			{ editorOpen && (
				<Modal
					title={ null === selectedId ? __( 'New seat map', 'reservant' ) : __( 'Edit seat map', 'reservant' ) }
					onRequestClose={ requestCloseEditor }
					variant="drawer"
					// Save alone is pinned. No paired "Cancel": this drawer outlives its saves, so
					// after the first one lands that word would promise an undo it cannot deliver -
					// the header's X and Escape are the honest ways out.
					footer={
						<Button variant="primary" disabled={ ! canSave } isBusy={ saveSeatMap.isPending } onClick={ handleSave }>
							{ __( 'Save seat map', 'reservant' ) }
						</Button>
					}
				>
					{ isLocked && (
						<Notice status="warning" isDismissible={ false }>
							{ __( 'This seat map is locked: a seat on it is already claimed by an active booking, so it can no longer be edited.', 'reservant' ) }
						</Notice>
					) }

					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Name', 'reservant' ) }
						value={ name }
						disabled={ isLocked }
						onChange={ setName }
					/>
					<TextareaControl
						__nextHasNoMarginBottom
						label={ __( 'Spec', 'reservant' ) }
						help={ __( 'e.g. "rows A-J, 12 per row, aisle after 6"', 'reservant' ) }
						placeholder={ EXAMPLE_SPEC }
						value={ spec }
						disabled={ isLocked }
						onChange={ setSpec }
					/>

					{ null !== parseError && (
						<Notice status="error" isDismissible={ false }>
							{ parseError }
						</Notice>
					) }

					<h3>{ __( 'Preview', 'reservant' ) }</h3>
					{ /* Usable at drawer width because the preview scrolls horizontally inside its
					     own container (`.reservant-seatmap-preview { overflow-x: auto }`) - a wide
					     row pans rather than squashing its cells below their min-width. */ }
					<SeatMapPreview seats={ selected?.seats ?? [] } />
				</Modal>
			) }
		</div>
	);
}

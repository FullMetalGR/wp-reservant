import { useEffect, useMemo, useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, DateField, Notice, SelectControl, Spinner, TextControl } from '../components/ui';
import { bootConfig } from '../boot';
import { formatWhen } from '../format';
import { useBookings, useResources, useServices } from '../api/queries';
import type { BookingFilters, BookingListResponse, BookingSummary, Resource, Service } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { BookingModal, statusChipClass, statusLabel } from './BookingModal';
import { TypeFilterControl, type BookingTypeChoice } from './bookings/TypeFilterControl';
import { appointmentsOnlyView, isEventItems, staffFilterShown, typeFilterShown } from './bookings/filterRules';
import { readFilterMemory, writeFilterMemory } from './bookings/filterMemory';
import { statusOptions } from './bookings/statusOptions';
import { catalogFilterLabel } from './bookings/catalogFilterLabel';
import { formatMoney } from '../../shared';

const PER_PAGE = 20;

/**
 * The booking's own start for the list column - `items[0]` is the chain's first segment
 * (`sort ASC` server-side; chain segments run forward in time), so it is the booking's
 * own start. `null` for a booking whose items somehow came back empty (never expected in practice).
 */
function summaryStart( booking: BookingSummary ): string | null {
	return booking.items[ 0 ]?.start_utc ?? null;
}

/** `useBookings()`'s data, defaulted for the loading/error window before it arrives. */
function totalPagesFor( data: BookingListResponse | undefined ): number {
	return Math.max( 1, Math.ceil( ( data?.total ?? 0 ) / PER_PAGE ) );
}

/**
 * The staff cell: each name once, in item order - a chain served by one person reads as that
 * person, not as the same name per segment. An unassigned item contributes nothing; there is no
 * fallback string, because the column only renders where every row is an appointment and its
 * items are staffed.
 */
function summaryStaff( booking: BookingSummary ): string {
	const names = booking.items
		.map( ( item ) => item.resource_name )
		.filter( ( name ): name is string => 'string' === typeof name && '' !== name );
	return Array.from( new Set( names ) ).join( ', ' );
}

/**
 * The service cell - each name once, in item order, by the same rule as `summaryStaff`: a chain
 * booked as two segments of one service is one service to the customer, not two. Unlike the staff
 * cell this one fills on every row, event rows included, which is why the column belongs on every
 * tab: it is the list's answer to "what was booked".
 */
function summaryServices( booking: BookingSummary ): string {
	const names = booking.items
		.map( ( item ) => item.service_name )
		.filter( ( name ): name is string => 'string' === typeof name && '' !== name );
	return Array.from( new Set( names ) ).join( ', ' );
}

interface FilterBarState {
	type: BookingTypeChoice;
	from: string;
	to: string;
	status: string;
	resourceId: number;
	serviceId: number;
	search: string;
}

const FILTER_MEMORY_KEY = 'reservant.filters.bookings';

/** Everything off: All types, unbounded dates, any status, anyone, any service, no search. */
const DEFAULT_FILTERS: FilterBarState = { type: 'all', from: '', to: '', status: '', resourceId: 0, serviceId: 0, search: '' };

/**
 * The saved filters over the defaults, each field taken only when it still has the right shape -
 * `sessionStorage` outlives deploys within a tab, so a stale or hand-edited entry degrades to the
 * default field rather than a filter bar holding a value no control can express.
 */
function restoredFilters(): FilterBarState {
	const defaults = DEFAULT_FILTERS;
	const saved = readFilterMemory( FILTER_MEMORY_KEY );
	if ( null === saved ) {
		return defaults;
	}
	return {
		type: 'appointment' === saved.type || 'event' === saved.type ? saved.type : defaults.type,
		from: 'string' === typeof saved.from ? saved.from : defaults.from,
		to: 'string' === typeof saved.to ? saved.to : defaults.to,
		status: 'string' === typeof saved.status ? saved.status : defaults.status,
		resourceId: 'number' === typeof saved.resourceId ? saved.resourceId : defaults.resourceId,
		serviceId: 'number' === typeof saved.serviceId ? saved.serviceId : defaults.serviceId,
		search: 'string' === typeof saved.search ? saved.search : defaults.search,
	};
}

interface FilterBarProps {
	state: FilterBarState;
	/** Whether the type control renders at all - `false` on a single-module site. */
	typeShown: boolean;
	/** Whether the staff select renders at all - `false` without the staff addon. */
	staffShown: boolean;
	/** `undefined` while `useResources()`/`useServices()` are still loading. */
	resources: Resource[] | undefined;
	services: Service[] | undefined;
	onChange: ( patch: Partial< FilterBarState > ) => void;
	onApprovalInbox: () => void;
	onClear: () => void;
}

/** The type row with "Approval inbox" and "Clear", over the date range, status, staff, service and search fields. */
function BookingsFilterBar( { state, typeShown, staffShown, resources = [], services = [], onChange, onApprovalInbox, onClear }: FilterBarProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			{ /* One row above the labelled controls holds the whole-list gestures. On the left the
			     type choice - the catalog's tab strip said again over bookings, not a seventh
			     field in the grid; where the segment hides, a caption names the only scope left,
			     so the right-hand actions cannot drift into its place. On the right the "Approval
			     inbox" preset and "Clear", which act on the filter SET and therefore do not
			     belong in among the fields they act on. */ }
			<div className="rv-row rv-row--spread">
				{ typeShown ? (
					<TypeFilterControl value={ state.type } onChange={ ( value ) => onChange( { type: value } ) } />
				) : (
					<span className="rv-faint">{ __( 'All bookings', 'reservant' ) }</span>
				) }
				<div className="rv-row">
					<Button
						variant={ 'awaiting_approval' === state.status ? 'primary' : 'secondary' }
						onClick={ onApprovalInbox }
					>
						{ __( 'Approval inbox', 'reservant' ) }
					</Button>
					<Button variant="link" onClick={ onClear }>
						{ __( 'Clear', 'reservant' ) }
					</Button>
				</div>
			</div>
			<div className="rv-grid">
			{ /* Both bounds start empty, and empty means UNBOUNDED - which is why the control
			     here must be `DateField`: it treats the empty string as a legal value and clears
			     back to it, where a native date input's own clearing is browser chrome the site's
			     `date_format` never reaches. */ }
			<DateField
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'From', 'reservant' ) }
				value={ state.from }
				onChange={ ( value ) => onChange( { from: value } ) }
			/>
			<DateField
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'To', 'reservant' ) }
				value={ state.to }
				onChange={ ( value ) => onChange( { to: value } ) }
			/>
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Status', 'reservant' ) }
				value={ state.status }
				options={ statusOptions() }
				onChange={ ( value ) => onChange( { status: value } ) }
			/>
			{ staffShown && (
				<SelectControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Staff', 'reservant' ) }
					value={ String( state.resourceId ) }
					options={ [
						{ label: __( 'All staff', 'reservant' ), value: '0' },
						...resources.map( ( resource ) => ( {
							label: catalogFilterLabel( resource.name, resource.status ),
							value: String( resource.id ),
						} ) ),
					] }
					onChange={ ( value ) => onChange( { resourceId: Number( value ) } ) }
				/>
			) }
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Service', 'reservant' ) }
				value={ String( state.serviceId ) }
				options={ [
					{ label: __( 'All services', 'reservant' ), value: '0' },
					...services.map( ( service ) => ( {
						label: catalogFilterLabel( service.name, service.status ),
						value: String( service.id ),
					} ) ),
				] }
				onChange={ ( value ) => onChange( { serviceId: Number( value ) } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Search', 'reservant' ) }
				value={ state.search }
				onChange={ ( value ) => onChange( { search: value } ) }
			/>
			</div>

		</div>
	);
}

interface PagerProps {
	page: number;
	totalPages: number;
	onPrevious: () => void;
	onNext: () => void;
}

interface BookingsTableProps {
	/** `undefined` while `useBookings()` is still loading. */
	bookings: BookingSummary[] | undefined;
	/**
	 * Whether the table carries a Type column: only while the choice is All, because on a typed
	 * tab every cell would repeat the pressed segment above it, and on a single-type site the
	 * ambiguity the column resolves does not exist.
	 */
	typeColumn: boolean;
	/** The server's match count across every page - `undefined` until the first response lands. */
	total: number | undefined;
	/** The foot's paging state and controls: the pager pages THIS table, so it rides in the card. */
	pager: PagerProps;
	/**
	 * Whether the table carries a Staff column: only where every row is an appointment
	 * (`appointmentsOnlyView`), and only with the staff addon - the one place "Any staff" could
	 * print against an event row therefore no longer exists (an event draws no
	 * staff choice, because none exists for it).
	 */
	staffColumn: boolean;
	timezone: string;
	onRowClick: ( uuid: string ) => void;
}

/** The plain (no `DataViews`) results table - a row click hash-routes to that booking's dialog. */
function BookingsTable( { bookings = [], typeColumn, total, staffColumn, timezone, onRowClick, pager }: BookingsTableProps ) {
	return (
		<div className="rv-tablewrap">
			{ /* The head lives inside the tablewrap rather than in a panel of its own, so the
			     count and the rows it counts share one card and one border. The count is the page
			     against every match - the one thing a paged table under a filter bar never says
			     on its own - and it waits for the first response rather than counting a guess. */ }
			<div className="rv-panel__head">
				<h2 className="rv-panel__title">{ __( 'Bookings', 'reservant' ) }</h2>
				{ undefined !== total && (
					<span className="rv-panel__meta">
						{ sprintf(
							/* translators: 1: bookings on this page, 2: bookings matching the filters in all. */
							__( '%1$d of %2$d', 'reservant' ),
							bookings.length,
							total
						) }
					</span>
				) }
			</div>
			<table className="rv-table">
				<thead>
					<tr>
						<th>{ __( 'Customer', 'reservant' ) }</th>
						{ typeColumn && <th>{ __( 'Type', 'reservant' ) }</th> }
						<th>{ __( 'Service', 'reservant' ) }</th>
						{ staffColumn && <th>{ __( 'Staff', 'reservant' ) }</th> }
						<th>{ __( 'When', 'reservant' ) }</th>
						<th>{ __( 'Status', 'reservant' ) }</th>
						<th className="rv-table__num">{ __( 'Total', 'reservant' ) }</th>
					</tr>
				</thead>
				<tbody>
					{ bookings.map( ( booking ) => {
						const start = summaryStart( booking );
						// A cancelled or rejected booking is struck through and faded rather than
						// recoloured, so the row reads as void even with the colour taken away.
						const isVoid = 'cancelled' === booking.status || 'rejected' === booking.status;
						return (
							<tr
								key={ booking.uuid }
								className={ isVoid ? 'rv-table__row--void' : undefined }
								onClick={ () => onRowClick( booking.uuid ) }
							>
								<td className="rv-table__strong">
									<RowSelectButton label={ booking.customer_name } onSelect={ () => onRowClick( booking.uuid ) } />
								</td>
								{ /* The base chip, uncoloured: the word is the whole signal here, and
								     colour stays reserved for the status column beside it. */ }
								{ typeColumn && (
									<td>
										<span className="rv-chip">
											{ isEventItems( booking.items ) ? __( 'Event', 'reservant' ) : __( 'Appointment', 'reservant' ) }
										</span>
									</td>
								) }
								<td>{ summaryServices( booking ) }</td>
								{ staffColumn && <td>{ summaryStaff( booking ) }</td> }
								<td className="rv-mono">
									{ null === start ? '' : formatWhen( start, timezone ) }
								</td>
								<td>
									<span className={ statusChipClass( booking.status ) }>{ statusLabel( booking.status ) }</span>
								</td>
								<td className="rv-table__num">{ formatMoney( booking.total_minor, booking.currency ) }</td>
							</tr>
						);
					} ) }
				</tbody>
			</table>
			{ 0 === bookings.length && (
				<div className="rv-empty">
					<div className="rv-empty__title">{ __( 'No bookings match', 'reservant' ) }</div>
					{ __( 'Widen the dates, or clear a filter.', 'reservant' ) }
				</div>
			) }
			{ /* The card's foot, closing the prototype's head-rows-foot shape: the page label
			     holds the left edge and the controls the right. `--spread` does the separating,
			     so no control needs a margin of its own and the stylesheet keeps deciding all
			     layout. */ }
			<div className="rv-panel__foot rv-row--spread">
				<span className="rv-mono">
					{ sprintf(
						/* translators: 1: current page, 2: total pages. */
						__( 'Page %1$d of %2$d', 'reservant' ),
						pager.page,
						pager.totalPages
					) }
				</span>
				<div className="rv-row">
					<Button disabled={ pager.page <= 1 } onClick={ pager.onPrevious }>
						{ __( 'Previous', 'reservant' ) }
					</Button>
					<Button disabled={ pager.page >= pager.totalPages } onClick={ pager.onNext }>
						{ __( 'Next', 'reservant' ) }
					</Button>
				</div>
			</div>
		</div>
	);
}

export interface BookingsScreenProps {
	/** The hash route's detail id (`#/{uuid}`) - when present, `BookingModal` opens over the table. */
	id?: string;
}

/**
 * The bookings list + approval inbox (Task 15 brief): `BookingsFilterBar` (a type control with
 * the "Approval inbox" preset and "Clear" over date range, status, staff, service and search),
 * `BookingsTable` (a plain paged table - no `DataViews`, per the brief - under a panel head
 * that counts the page against every match), and a row click that hash-routes to `#/{uuid}` -
 * `App`'s router then re-renders this same screen with `id` set, which is all `BookingModal`
 * needs to open.
 *
 * The type choice is a server-side `type` parameter, never a client-side cut: the list is paged
 * server-side, so filtering within a page would leave `total` and the pager lying. Which controls
 * exist at all follows the packaging, and the filters survive a reload through
 * per-screen `sessionStorage` - reopening a booking must not dump the owner at page 1 of
 * everything.
 */
export function BookingsScreen( { id }: BookingsScreenProps ) {
	const { timezone } = bootConfig();
	const [ filterState, setFilterState ] = useState< FilterBarState >( restoredFilters );
	const [ page, setPage ] = useState( 1 );

	useEffect( () => {
		writeFilterMemory( FILTER_MEMORY_KEY, { ...filterState } );
	}, [ filterState ] );

	function updateFilters( patch: Partial< FilterBarState > ): void {
		setFilterState( ( current ) => ( { ...current, ...patch } ) );
		setPage( 1 );
	}

	const resourcesQuery = useResources();
	const servicesQuery = useServices();
	const staffShown = staffFilterShown( ( resourcesQuery.data ?? [] ).length );

	const filters: BookingFilters = useMemo(
		() => ( {
			type: 'all' === filterState.type ? undefined : filterState.type,
			from: '' === filterState.from ? undefined : filterState.from,
			to: '' === filterState.to ? undefined : filterState.to,
			status: '' === filterState.status ? undefined : filterState.status,
			// Applied only while the select is rendered: a remembered choice behind a hidden
			// control would narrow the list with nothing on screen saying so, or able to clear it.
			resource_id: ! staffShown || 0 === filterState.resourceId ? undefined : filterState.resourceId,
			service_id: 0 === filterState.serviceId ? undefined : filterState.serviceId,
			search: '' === filterState.search ? undefined : filterState.search,
			page,
			per_page: PER_PAGE,
		} ),
		[ filterState, page, staffShown ]
	);

	const bookingsQuery = useBookings( filters );

	const loadedBookings = bookingsQuery.data?.bookings ?? [];
	const hasEventRows = loadedBookings.some( ( booking ) => isEventItems( booking.items ) );
	const typeShown = typeFilterShown(
		filterState.type,
		loadedBookings.some( ( booking ) => ! isEventItems( booking.items ) ),
		hasEventRows
	);
	const staffColumn = staffShown && appointmentsOnlyView( typeShown, filterState.type, hasEventRows );

	return (
		<div className="rv-stack">
			<BookingsFilterBar
				state={ filterState }
				typeShown={ typeShown }
				staffShown={ staffShown }
				resources={ resourcesQuery.data }
				services={ servicesQuery.data }
				onChange={ updateFilters }
				onApprovalInbox={ () => updateFilters( { status: 'awaiting_approval' } ) }
				onClear={ () => updateFilters( { ...DEFAULT_FILTERS } ) }
			/>

			{ bookingsQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load bookings.', 'reservant' ) }
				</Notice>
			) }
			{ bookingsQuery.isLoading && <Spinner /> }

			<BookingsTable
				bookings={ bookingsQuery.data?.bookings }
				typeColumn={ typeShown && 'all' === filterState.type }
				total={ bookingsQuery.data?.total }
				staffColumn={ staffColumn }
				timezone={ timezone }
				onRowClick={ ( uuid ) => {
					window.location.hash = `#/${ uuid }`;
				} }
				pager={ {
					page,
					totalPages: totalPagesFor( bookingsQuery.data ),
					onPrevious: () => setPage( ( current ) => current - 1 ),
					onNext: () => setPage( ( current ) => current + 1 ),
				} }
			/>

			{ undefined !== id && '' !== id && (
				<BookingModal
					uuid={ id }
					onClose={ () => {
						window.location.hash = '#/';
					} }
				/>
			) }
		</div>
	);
}

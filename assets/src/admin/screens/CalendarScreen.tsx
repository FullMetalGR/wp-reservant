import { useEffect, useId, useMemo, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Notice, SelectControl } from '../components/ui';
import { addDays, format } from 'date-fns';
import { bootConfig } from '../boot';
import { useCalendar, useResources, useServices } from '../api/queries';
import type { CalendarBooking, CalendarOccurrence, CalendarResponse, Resource, Service } from '../api/types';
import { toEvents, type CalEvent } from '../calendar/adapter';
import { CalendarLegend } from '../calendar/CalendarLegend';
import { CalendarNav, rangeFor, type CalView } from '../calendar/navigation';
import { ReservantCalendar, type CalendarSlot } from '../calendar/ReservantCalendar';
import { BookingModal } from './BookingModal';
import { ManualBookingModal } from './ManualBookingModal';
import { TypeFilterControl, type BookingTypeChoice } from './bookings/TypeFilterControl';
import { staffFilterShown, typeFilterShown } from './bookings/filterRules';
import { entitled } from '../entitlements';
import { statusOptions } from './bookings/statusOptions';
import { catalogFilterLabel } from './bookings/catalogFilterLabel';
import { readFilterMemory, writeFilterMemory } from './bookings/filterMemory';
import { siteNow } from '../../shared';

/**
 * "All staff" plus every ACTIVE resource, in the shape `<SelectControl>` wants.
 *
 * `useResources()` deliberately returns inactive rows too (the catalog screen needs them to be
 * reactivatable at all), so this filter is load-bearing rather than decorative: a departed staff
 * member must not be offered as the target of a NEW booking made from an empty calendar slot.
 * `BookingsScreen`'s own staff filter makes the opposite choice, and correctly - filtering the
 * booking HISTORY by a since-deactivated staff member is exactly what you want to be able to do.
 */
function staffOptions( resources: Resource[] ): { label: string; value: string }[] {
	return [
		{ label: __( 'All staff', 'reservant' ), value: 'all' },
		...resources
			.filter( ( resource ) => 'active' === resource.status )
			.map( ( resource ) => ( { label: resource.name, value: String( resource.id ) } ) ),
	];
}

type Selection = { kind: 'slot'; slot: CalendarSlot } | { kind: 'booking'; uuid: string };

/**
 * The window's rows under the type filter. Client-side, unlike the list's server-side `type`
 * parameter, because the calendar already holds its whole window - there is no page and no
 * `total` for a client-side cut to put in the wrong. A booking here is an appointment (the
 * controller draws an event as its occurrence and nothing else), an occurrence is an event.
 */
function visibleWindow(
	data: CalendarResponse | undefined,
	type: BookingTypeChoice,
	status: string,
	serviceId: number
): { bookings: CalendarBooking[]; occurrences: CalendarOccurrence[] } {
	let bookings = 'event' === type ? [] : data?.bookings ?? [];
	let occurrences = 'appointment' === type ? [] : data?.occurrences ?? [];
	if ( '' !== status ) {
		// Status is a booking axis. An occurrence carries none, so the status filter passes
		// occurrences through untouched rather than answering a question they cannot be asked.
		bookings = bookings.filter( ( booking ) => booking.status === status );
	}
	if ( 0 !== serviceId ) {
		// A whole chain stays when any of its segments matches: half a chain on the grid would
		// misdraw the schedule the block exists to show.
		bookings = bookings.filter( ( booking ) => booking.items.some( ( item ) => item.service_id === serviceId ) );
		occurrences = occurrences.filter( ( occurrence ) => occurrence.service_id === serviceId );
	}
	return { bookings, occurrences };
}

const FILTER_MEMORY_KEY = 'reservant.filters.calendar';

interface CalendarFilterState {
	type: BookingTypeChoice;
	status: string;
	serviceId: number;
	staff: number | 'all';
}

/**
 * The saved filters over the defaults, field by field with shape checks - the same degradation
 * rule as the Bookings screen's `restoredFilters`, against the same hand-editable storage. The
 * view and the date deliberately do not persist: they are where the owner IS, not what they are
 * looking for, and a calendar that reopens on last week reads as broken.
 */
function restoredCalendarFilters(): CalendarFilterState {
	const defaults: CalendarFilterState = { type: 'all', status: '', serviceId: 0, staff: 'all' };
	const saved = readFilterMemory( FILTER_MEMORY_KEY );
	if ( null === saved ) {
		return defaults;
	}
	return {
		type: 'appointment' === saved.type || 'event' === saved.type ? saved.type : defaults.type,
		status: 'string' === typeof saved.status ? saved.status : defaults.status,
		serviceId: 'number' === typeof saved.serviceId ? saved.serviceId : defaults.serviceId,
		staff: 'number' === typeof saved.staff ? saved.staff : defaults.staff,
	};
}

/** "All services" plus the full catalog, inactive rows marked - the booking-history convention. */
function serviceFilterOptions( services: Service[] ): { label: string; value: string }[] {
	return [
		{ label: __( 'All services', 'reservant' ), value: '0' },
		...services.map( ( service ) => ( { label: catalogFilterLabel( service.name, service.status ), value: String( service.id ) } ) ),
	];
}

/**
 * `CalEvent.id` is uuid-based (`adapter.ts`): `${uuid}:${index}` for a `booking` event,
 * `${uuid}:${index}:gap` for the processing gap that follows one - both belong to a real booking,
 * so the uuid is always the id's first `:`-separated segment. An `occurrence` event
 * (`occurrence:${id}`) names no booking at all; its click routes to the event's page instead
 * (`handleSelectEvent`).
 */
function bookingUuidFor( event: CalEvent ): string | null {
	if ( 'occurrence' === event.kind ) {
		return null;
	}
	return event.id.split( ':' )[ 0 ] ?? null;
}

/** The service behind an `occurrence:{id}` event, read off the loaded window - null if it left. */
function occurrenceServiceId( occurrences: CalendarOccurrence[], event: CalEvent ): number | null {
	const id = Number( event.id.split( ':' )[ 1 ] );
	return occurrences.find( ( occurrence ) => occurrence.id === id )?.service_id ?? null;
}

/** Whichever dialog the current selection calls for - `null` when nothing is selected. */
function SelectionDialog( {
	selection,
	staffFilter,
	onClose,
}: {
	selection: Selection | null;
	staffFilter: number | 'all';
	onClose: () => void;
} ) {
	if ( null === selection ) {
		return null;
	}
	if ( 'booking' === selection.kind ) {
		return <BookingModal uuid={ selection.uuid } onClose={ onClose } />;
	}
	return (
		<ManualBookingModal
			onClose={ onClose }
			initialDate={ format( selection.slot.start, 'yyyy-MM-dd' ) }
			initialResourceId={ 'all' === staffFilter ? undefined : staffFilter }
		/>
	);
}

/**
 * The owner's whole schedule (Task 14 brief): the status, staff and service filters in a
 * labelled bar above the grid, the type filter in the grid's own toolbar beside the view toggle
 * (the t08 resolution's split), date nav, the week/day grid, and the staff colour legend under
 * it. Which filters exist at all follows the packaging, and they survive a reload through
 * per-screen `sessionStorage`. Type, status and service cut the loaded window client-side
 * (`visibleWindow`); staff stays a server-side `resource_id`, as it always was.
 *
 * Selecting a booking block opens `BookingModal`; selecting an occurrence block routes to that
 * event's page in the catalog, inert without the events entitlement (`handleSelectEvent`);
 * selecting an empty slot opens `ManualBookingModal` prefilled with that slot's date and the
 * screen's own staff filter - `CalendarSlot.resourceId` itself is unreliable (undefined outside a
 * resource-per-row view, per `ReservantCalendar`), so the filter is the prefill source of truth,
 * not the slot payload.
 */
export function CalendarScreen() {
	const { timezone, startOfWeek, adminUrl } = bootConfig();
	const [ view, setView ] = useState< CalView >( 'week' );
	const [ date, setDate ] = useState< Date >( () => siteNow( timezone ) );
	const [ typeFilter, setTypeFilter ] = useState< BookingTypeChoice >( () => restoredCalendarFilters().type );
	const [ statusFilter, setStatusFilter ] = useState( () => restoredCalendarFilters().status );
	const [ serviceFilter, setServiceFilter ] = useState( () => restoredCalendarFilters().serviceId );
	const [ staffFilter, setStaffFilter ] = useState< number | 'all' >( () => restoredCalendarFilters().staff );
	const [ selection, setSelection ] = useState< Selection | null >( null );
	const titleId = useId();

	useEffect( () => {
		writeFilterMemory( FILTER_MEMORY_KEY, { type: typeFilter, status: statusFilter, serviceId: serviceFilter, staff: staffFilter } );
	}, [ typeFilter, statusFilter, serviceFilter, staffFilter ] );

	const range = useMemo( () => rangeFor( date, view, startOfWeek ), [ date, view, startOfWeek ] );
	const resourcesQuery = useResources();
	const servicesQuery = useServices();

	// The staff picker follows the one-value rule: without the addon the only
	// member is the implicit one, never rendered while the addon is off. While the picker is
	// hidden, a held choice must not keep narrowing the grid with nothing on screen to clear it,
	// so the EFFECTIVE filter falls back to "all" rather than the state.
	const staffShown = staffFilterShown( ( resourcesQuery.data ?? [] ).length );
	const effectiveStaff = staffShown ? staffFilter : 'all';
	const resourceId = 'all' === effectiveStaff ? undefined : effectiveStaff;
	const calendarQuery = useCalendar( range, resourceId );

	const events = useMemo( () => {
		const visible = visibleWindow( calendarQuery.data, typeFilter, statusFilter, serviceFilter );
		return toEvents( visible.bookings, visible.occurrences, timezone );
	}, [ calendarQuery.data, typeFilter, statusFilter, serviceFilter, timezone ] );

	// The rows halves of the one-value rule: a calendar booking item is an appointment item (the
	// controller sends event bookings as their occurrence, never as items), and an occurrence is
	// an event row by definition.
	const typeShown = typeFilterShown(
		typeFilter,
		( calendarQuery.data?.bookings ?? [] ).length > 0,
		( calendarQuery.data?.occurrences ?? [] ).length > 0
	);

	const step = 'day' === view ? 1 : 7;

	function handleSelectEvent( event: CalEvent ): void {
		if ( 'occurrence' === event.kind ) {
			// An occurrence block routes to its event's page in the catalog - EXCEPT where the
			// events entitlement is absent, when it is drawn but inert: hiding it
			// is how an owner double-books a room that already has eighteen people coming, and
			// linking it would open a page that no longer exists.
			if ( ! entitled( 'events' ) ) {
				return;
			}
			const serviceId = occurrenceServiceId( calendarQuery.data?.occurrences ?? [], event );
			if ( null === serviceId ) {
				return;
			}
			window.location.assign( `${ adminUrl }?page=reservant-services#/${ serviceId }` );
			return;
		}
		const uuid = bookingUuidFor( event );
		if ( null !== uuid ) {
			setSelection( { kind: 'booking', uuid } );
		}
	}

	// What the legend under the grid decodes. Staff swatches only where the palette is actually
	// in play: the addon (or its leftover roster) by `staffShown`, appointments possible by the
	// same entitlement-or-rows union the type filter reads, and a type filter not narrowed to
	// events - narrowed there, every block is the one neutral grey and a key would explain a
	// colour that never draws. The event key rides along on the mirrored condition. The list is
	// the ACTIVE roster, matching the staff select beside it; a departed member's historical
	// block stays decodable by clicking it open.
	const appointmentsPossible = entitled( 'appointments' ) || ( calendarQuery.data?.bookings ?? [] ).length > 0;
	const eventsPossible = entitled( 'events' ) || ( calendarQuery.data?.occurrences ?? [] ).length > 0;
	const legendStaff =
		staffShown && appointmentsPossible && 'event' !== typeFilter
			? ( resourcesQuery.data ?? [] ).filter( ( resource ) => 'active' === resource.status )
			: [];
	const legendShowsEvents = eventsPossible && 'appointment' !== typeFilter;

	// A labelled `<section>`, so the toolbar's date title is the accessible NAME of the whole
	// calendar region: "23 - 29 August 2026, region" is what is being displayed, not a heading
	// floating near a grid.
	//
	// Two cards on the canvas, the t08 prototype's own split: the labelled filters (WHAT is
	// shown) in a panel of their own, and the calendar card holding the toolbar (WHERE and HOW),
	// the grid, and the legend that decodes it. Only the type control stays in the toolbar - the
	// t08 resolution puts it beside the view toggle so the type choice looks the same here as the
	// catalog's tab strip, not like a fourth select.
	return (
		<section className="rv-calendar-screen" aria-labelledby={ titleId }>
			<div className="rv-panel">
				<div className="rv-panel__body rv-grid">
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Status', 'reservant' ) }
						value={ statusFilter }
						options={ statusOptions() }
						onChange={ setStatusFilter }
					/>
					{ staffShown && (
						<SelectControl
							__next40pxDefaultSize
							__nextHasNoMarginBottom
							label={ __( 'Staff', 'reservant' ) }
							value={ 'all' === staffFilter ? 'all' : String( staffFilter ) }
							options={ staffOptions( resourcesQuery.data ?? [] ) }
							onChange={ ( value ) => setStaffFilter( 'all' === value ? 'all' : Number( value ) ) }
						/>
					) }
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Service', 'reservant' ) }
						value={ String( serviceFilter ) }
						options={ serviceFilterOptions( servicesQuery.data ?? [] ) }
						onChange={ ( value ) => setServiceFilter( Number( value ) ) }
					/>
				</div>
			</div>

			{ calendarQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load the calendar.', 'reservant' ) }
				</Notice>
			) }

			<div className="rv-panel rv-calendar-card">
				<div className="rv-calendar-toolbar">
					<CalendarNav
						view={ view }
						date={ date }
						titleId={ titleId }
						onChangeView={ setView }
						onNavigate={ ( direction ) => setDate( ( current ) => addDays( current, direction * step ) ) }
						onToday={ () => setDate( siteNow( timezone ) ) }
						filter={ typeShown ? <TypeFilterControl value={ typeFilter } onChange={ setTypeFilter } /> : undefined }
					/>
				</div>

				<ReservantCalendar
					events={ events }
					view={ view }
					date={ date }
					staffFilter={ effectiveStaff }
					monochrome={ ! staffShown }
					onSelectSlot={ ( slot ) => setSelection( { kind: 'slot', slot } ) }
					onSelectEvent={ handleSelectEvent }
				/>

				<CalendarLegend
					staff={ legendStaff.map( ( resource ) => ( { id: resource.id, name: resource.name } ) ) }
					showEventKey={ legendShowsEvents }
				/>
			</div>

			<SelectionDialog selection={ selection } staffFilter={ effectiveStaff } onClose={ () => setSelection( null ) } />
		</section>
	);
}

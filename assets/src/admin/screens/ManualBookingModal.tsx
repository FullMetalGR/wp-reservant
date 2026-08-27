import { Fragment, useEffect, useMemo, useState } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, Modal, Notice, SelectControl, Spinner, TextControl } from '../components/ui';
import { addDays, format } from 'date-fns';
import { DayPicker } from 'react-day-picker';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { bootConfig, siteFormats } from '../boot';
import { CAL_CLASSNAMES, parseYmd } from '../components/ui/DateField';
import { formatDay } from '../format';
import {
	useAdminAvailability,
	useManualBooking,
	useOccurrences,
	useOccurrenceSeats,
	useResources,
	useServices,
} from '../api/queries';
import type {
	AvailabilityResponse,
	AvailabilityStart,
	ManualBookingSegment,
	Occurrence,
	OccurrenceSeatsResponse,
	Resource,
	Service,
} from '../api/types';
import { siteToday } from '../calendar/navigation';
import { useToasts, type ToastContextValue } from '../components/Toasts';
import { SeatGrid, seatPrice } from '../components/SeatGrid';
import { staffFilterShown } from './bookings/filterRules';
import { siteTime, timeRange } from './events/DatesList';
import { ApiError, errorMessage, formatMoney, utcToSite, ymd } from '../../shared';

interface SegmentState {
	serviceId: number;
	resourceId: number | undefined;
}

/** `SelectControl`'s "unselected" placeholder - `0` is never a real service id. */
const NO_SERVICE = '0';
/** `SelectControl`'s "no pin" option for the per-segment staff select. */
const ANY_STAFF = '';
/** The server's own per-booking ceiling (`BookingsAdminController::MAX_SEATS`), enforced at the picker too. */
const MAX_EVENT_SEATS = 20;

/**
 * Both selects below filter on `status === 'active'`, and those filters are load-bearing:
 * `useServices()`/`useResources()` fetch the FULL catalog (`include_inactive=1` - the catalog
 * screens need inactive rows to be reactivatable, and `BookingsScreen` needs them to filter history
 * by a departed staff member). A retired service or a departed staff member must never be offered
 * as the target of a booking being created right now.
 */
function activeOptions( services: Service[], type: Service[ 'type' ] ): { label: string; value: string }[] {
	return services
		.filter( ( service ) => type === service.type && 'active' === service.status )
		.map( ( service ) => ( { label: service.name, value: String( service.id ) } ) );
}

/**
 * Segments PAST the first offer appointments alone: a chain cannot contain an event - an event
 * is a single fixed occurrence, not a chainable segment.
 */
function serviceOptions( services: Service[] ): { label: string; value: string }[] {
	return [ { label: __( 'Select a service', 'reservant' ), value: NO_SERVICE }, ...activeOptions( services, 'appointment' ) ];
}

/**
 * The FIRST segment's select carries both kinds under labelled groups - one door, forking inside
 * (the catalog's one "New service" button, again): choosing an event flips the whole wizard into
 * event mode. The Events group renders only where the site has bookable events at all.
 */
function serviceGroups( services: Service[] ): { label: string; options: { label: string; value: string }[] }[] {
	return [
		{ label: __( 'Appointments', 'reservant' ), options: activeOptions( services, 'appointment' ) },
		{ label: __( 'Events', 'reservant' ), options: activeOptions( services, 'event' ) },
	];
}

/** The active staff members who perform this service - the pin's real choices. */
function eligibleStaff( resources: Resource[], serviceId: number ): Resource[] {
	return resources.filter( ( resource ) => 'active' === resource.status && resource.service_ids.includes( serviceId ) );
}

function staffOptionsForService( resources: Resource[], serviceId: number ): { label: string; value: string }[] {
	return [
		{ label: __( 'Any staff', 'reservant' ), value: ANY_STAFF },
		...eligibleStaff( resources, serviceId ).map( ( resource ) => ( { label: resource.name, value: String( resource.id ) } ) ),
	];
}

/**
 * Reads the wall-clock hour:minute straight off the server's own `local` ISO string
 * (`AvailabilityAdminController`: `$start->setTimezone($display)->format('c')`) rather than
 * round-tripping the instant through a `Date` - `date-fns`'s `format()` only ever reads a `Date`
 * through the HOST machine's local getters (the same caveat `shared/time.ts`'s `utcToSite`
 * docblock explains at length), which would silently show the wrong hour on any runner not
 * already in the site's own timezone. The string already carries the right wall-clock digits;
 * this only ever extracts them, then SPELLS them in the site's `time_format`
 * (`siteFormats().time`) - a fixed `HH:MM` here put `14:30` slot buttons under a calendar gutter
 * reading `2:00 pm` on any 12-hour site: same screen, two clocks. The `Date` handed to `format()`
 * is a plain carrier packed with the LOCAL constructor - the exact inverse of the local getters -
 * so the digits survive on any host; no instant, no conversion.
 */
function formatSlotLabel( start: AvailabilityStart ): string {
	const match = /T(\d{2}):(\d{2})/.exec( start.local );
	if ( null === match ) {
		return start.local;
	}
	return format( new Date( 1970, 0, 1, Number( match[ 1 ] ), Number( match[ 2 ] ) ), siteFormats().time );
}

/**
 * The chain's span in customer minutes, mirroring `HoldBooking::segmentGeometry` digit for digit:
 * every value rounds UP to the granularity grid, each segment advances the chain by its duration
 * plus its processing tail, and the LAST segment's customer-facing end excludes that tail (the
 * server files it separately as `processing_ends_utc`). Summing `duration_min` alone would show a
 * colour-then-cut chain ending too early; a second definition of the geometry would drift, so
 * this one cites the first and follows it exactly.
 */
function chainSpanMinutes( segments: SegmentState[], services: Service[] ): number {
	const granularity = bootConfig().granularityMin;
	const roundUp = ( minutes: number ): number => Math.ceil( minutes / granularity ) * granularity;
	return segments.reduce( ( total, segment, index ) => {
		const service = services.find( ( row ) => row.id === segment.serviceId );
		if ( undefined === service ) {
			return total;
		}
		const tail = index < segments.length - 1 ? roundUp( service.processing_time_min ) : 0;
		return total + roundUp( service.duration_min ) + tail;
	}, 0 );
}

/**
 * The chain's end as a wall-clock label: the start's own site-local digits (the same extraction
 * `formatSlotLabel` performs) advanced by the chain's span on a plain carrier `Date` - the
 * constructor normalises the overflow, so a span crossing midnight still spells a real time.
 */
function chainEndLabel( start: AvailabilityStart, spanMinutes: number ): string {
	const match = /T(\d{2}):(\d{2})/.exec( start.local );
	if ( null === match ) {
		return '';
	}
	return format( new Date( 1970, 0, 1, Number( match[ 1 ] ), Number( match[ 2 ] ) + spanMinutes ), siteFormats().time );
}

/** The calendar date one day after `dateStr` (`yyyy-MM-dd`), computed on real calendar dates only. */
function nextDay( dateStr: string ): string {
	const [ year, month, day ] = dateStr.split( '-' ).map( Number );
	return format( addDays( new Date( year ?? 1970, ( month ?? 1 ) - 1, day ?? 1 ), 1 ), 'yyyy-MM-dd' );
}

// -----------------------------------------------------------------------------
// The wizard strip
// -----------------------------------------------------------------------------

interface WizardStepMeta {
	name: string;
	/** The step's answer so far, shown under the name; the empty string keeps the line's height. */
	value: string;
	/** The answer's machine form, carried as the button's DOM `value` (the `DateField` trigger trick). */
	machine?: string;
}

/**
 * The strip across the top: one segment per step, the rail coloured as far as the work has gone.
 * A FINISHED step is a button back to itself - re-opening a decision is a click on the decision,
 * not a march back through Back - while the current and the not-yet-reached steps are inert:
 * forward travel is `Continue`'s job alone, because each step gates the next.
 */
function WizardSteps( { steps, current, onVisit }: { steps: WizardStepMeta[]; current: number; onVisit: ( index: number ) => void } ) {
	return (
		<div className="rv-steps">
			{ steps.map( ( step, index ) => (
				<button
					key={ step.name }
					type="button"
					className={ [ 'rv-steps__step', index < current ? 'rv-steps__step--done' : '' ].filter( Boolean ).join( ' ' ) }
					aria-current={ index === current ? 'step' : undefined }
					aria-label={ step.name }
					value={ step.machine }
					disabled={ index >= current }
					onClick={ () => onVisit( index ) }
				>
					{ /* The number-dot prefix is notation, not prose - concatenated rather than run
					     through a placeholder-only translatable string, like the `+N` chain count. */ }
					<span className="rv-steps__name">{ `${ index + 1 }. ${ step.name }` }</span>
					{ /* A no-break space where there is no answer yet - an empty line collapses,
					     and the strip's height would jump as answers arrive. */ }
					<span className="rv-steps__value">{ '' === step.value ? '\u00a0' : step.value }</span>
				</button>
			) ) }
		</div>
	);
}

// -----------------------------------------------------------------------------
// Step 1: the chain builder
// -----------------------------------------------------------------------------

interface SegmentsEditorProps {
	segments: SegmentState[];
	services: Service[];
	resources: Resource[];
	sameStaff: boolean;
	/** Event mode: the first select chose an event, so the chain machinery hides - see the component docblock. */
	mode: 'appointment' | 'event';
	onUpdateSegment: ( index: number, patch: Partial< SegmentState > ) => void;
	onAddSegment: () => void;
	onRemoveSegment: ( index: number ) => void;
	onSameStaffChange: ( value: boolean ) => void;
}

/**
 * The chain builder: one row per segment (service + optional staff pin + remove), add, and the
 * "same staff throughout" preference - offered only once there is a chain to prefer it for. The
 * FIRST segment's select is the wizard's fork: appointments and events under labelled groups,
 * and an event choice collapses everything chain-shaped ("Add segment", the staff pin - an event
 * has no staff to pin anyway - and the preference), because the API books exactly one of
 * appointment or event, never a mixture.
 */
function SegmentsEditor( {
	segments,
	services,
	resources,
	sameStaff,
	mode,
	onUpdateSegment,
	onAddSegment,
	onRemoveSegment,
	onSameStaffChange,
}: SegmentsEditorProps ) {
	return (
		<>
			{ segments.map( ( segment, index ) => (
				<div className="rv-panel rv-panel__body rv-stack rv-stack--tight" key={ index }>
					{ segments.length > 1 && (
						<span className="rv-caps">
							{ sprintf(
								/* translators: %d: position of this segment in the chain, starting at 1. */
								__( 'Segment %d', 'reservant' ),
								index + 1
							) }
						</span>
					) }
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Service', 'reservant' ) }
						value={ String( segment.serviceId ) }
						options={
							0 === index
								? [ { label: __( 'Select a service', 'reservant' ), value: NO_SERVICE } ]
								: serviceOptions( services )
						}
						groups={ 0 === index ? serviceGroups( services ) : undefined }
						onChange={ ( value ) => onUpdateSegment( index, { serviceId: Number( value ) } ) }
					/>
					{ /* The one-value rule reaches form controls too: without the
					     staff addon the only person who could serve is the implicit member, so
					     "Any staff" against that one member is no choice - the select goes, and
					     the engine assigns as it always has. Left visible on a lapsed-addon site
					     where several people still perform the service: pinning one of them is a
					     real decision. Never in EVENT mode: an event names nobody, so its
					     "Any staff" select would be a control with one answer and no question. */ }
					{ 'appointment' === mode && staffFilterShown( eligibleStaff( resources, segment.serviceId ).length ) && (
						<SelectControl
							__next40pxDefaultSize
							__nextHasNoMarginBottom
							label={ __( 'Staff', 'reservant' ) }
							value={ undefined === segment.resourceId ? ANY_STAFF : String( segment.resourceId ) }
							options={ staffOptionsForService( resources, segment.serviceId ) }
							onChange={ ( value ) => onUpdateSegment( index, { resourceId: ANY_STAFF === value ? undefined : Number( value ) } ) }
						/>
					) }
					{ segments.length > 1 && (
						<Button variant="tertiary" onClick={ () => onRemoveSegment( index ) }>
							{ __( 'Remove', 'reservant' ) }
						</Button>
					) }
				</div>
			) ) }

			{ 'appointment' === mode && (
				<Button variant="secondary" onClick={ onAddSegment }>
					{ __( 'Add segment', 'reservant' ) }
				</Button>
			) }

			{ segments.length > 1 && (
				<CheckboxControl
					__nextHasNoMarginBottom
					label={ __( 'Prefer the same staff member for the whole chain', 'reservant' ) }
					checked={ sameStaff }
					onChange={ onSameStaffChange }
				/>
			) }
		</>
	);
}

// -----------------------------------------------------------------------------
// Step 2: when - the calendar and the day's open times, one panel
// -----------------------------------------------------------------------------

/**
 * The month grid INLINE - `DateField`'s own grid (`CAL_CLASSNAMES`), not a field that opens one:
 * the date is half of this step's one answer and deserves the grid itself. Same site-first rules
 * as the popover: weeks start on the site's `start_of_week`, and no day is disabled, because
 * admin backdating is allowed by design - completed and no-show bookings are filed after the fact.
 */
function InlineCalendar( {
	date,
	onPick,
	disabledDay,
}: {
	date: string;
	onPick: ( value: string ) => void;
	/**
	 * Days with nothing behind them, greyed out - the EVENT branch passes "no occurrence sits on
	 * this day". Absent on the appointment branch, where no day is disabled by design: admin
	 * backdating is allowed, completed and no-show bookings are filed after the fact.
	 */
	disabledDay?: ( day: Date ) => boolean;
} ) {
	const { startOfWeek } = bootConfig();
	const selected = parseYmd( date );
	return (
		<DayPicker
			mode="single"
			required
			selected={ selected ?? undefined }
			defaultMonth={ selected ?? undefined }
			weekStartsOn={ startOfWeek }
			disabled={ disabledDay }
			classNames={ { ...CAL_CLASSNAMES, root: 'rv-cal rv-cal--inline' } }
			labels={ {
				labelPrevious: () => __( 'Previous month', 'reservant' ),
				labelNext: () => __( 'Next month', 'reservant' ),
			} }
			onSelect={ ( day ) => onPick( format( day, 'yyyy-MM-dd' ) ) }
		/>
	);
}

type DayPeriod = 'morning' | 'afternoon' | 'evening';

/** The site-local hour off the server's `local` string - the same digits `formatSlotLabel` reads. */
function slotHour( start: AvailabilityStart ): number {
	const match = /T(\d{2}):/.exec( start.local );
	return null === match ? 0 : Number( match[ 1 ] );
}

/**
 * The day's starts in three walks: before noon, noon to five, five onward. Somebody placing a
 * booking is holding half of a sentence - "she asked for something in the afternoon" - and a
 * flat list of forty starts makes them do the sectioning in their head; empty periods are
 * omitted rather than shown empty, because "Morning" over nothing reads as a loading failure.
 */
function groupByPeriod( starts: AvailabilityStart[] ): { period: DayPeriod; starts: AvailabilityStart[] }[] {
	const groups: { period: DayPeriod; starts: AvailabilityStart[] }[] = [
		{ period: 'morning', starts: [] },
		{ period: 'afternoon', starts: [] },
		{ period: 'evening', starts: [] },
	];
	for ( const start of starts ) {
		const hour = slotHour( start );
		const index = hour < 12 ? 0 : hour < 17 ? 1 : 2;
		groups[ index ]?.starts.push( start );
	}
	return groups.filter( ( group ) => group.starts.length > 0 );
}

function periodLabel( period: DayPeriod ): string {
	if ( 'morning' === period ) {
		return __( 'Morning', 'reservant' );
	}
	if ( 'afternoon' === period ) {
		return __( 'Afternoon', 'reservant' );
	}
	return __( 'Evening', 'reservant' );
}

/**
 * The step the wizard exists for, in the shape of the user's second ruling: the date and the
 * time are halves of ONE answer, chosen in one panel - the month grid on the left, the day's
 * open times on the right - so moving the day redraws the times in place instead of marching
 * the wizard backward. The times pane renders the starts as period sections (morning, afternoon,
 * evening) over a fluid grid; empty day, load failure and loading each say so in place, and the
 * fix for an empty day - another day - is already on screen, which is why the old empty state's
 * "Pick another day" button went.
 */
function WhenStep( {
	date,
	onPickDate,
	query,
	timezone,
	selected,
	onSelect,
}: {
	date: string;
	onPickDate: ( value: string ) => void;
	query: UseQueryResult< AvailabilityResponse, Error >;
	timezone: string;
	selected: AvailabilityStart | null;
	onSelect: ( start: AvailabilityStart ) => void;
} ) {
	return (
		<div className="rv-when">
			<InlineCalendar date={ date } onPick={ onPickDate } />
			<div className="rv-when__times">
				<p className="rv-faint">{ `${ __( 'Times shown in', 'reservant' ) } ${ timezone }` }</p>
				{ query.isLoading && <Spinner /> }
				{ query.isError && (
					<Notice status="error" isDismissible={ false }>
						{ __( 'Could not load availability.', 'reservant' ) }
					</Notice>
				) }
				{ query.data && 0 === query.data.starts.length && (
					<Notice status="info" isDismissible={ false }>
						{ __( 'No open times on this day - pick another on the calendar.', 'reservant' ) }
					</Notice>
				) }
				{ groupByPeriod( query.data?.starts ?? [] ).map( ( group ) => (
					<section key={ group.period }>
						<h3 className="rv-slotgroup__title">
							{ periodLabel( group.period ) }
							<span className="rv-slotgroup__count">{ group.starts.length }</span>
						</h3>
						<div className="rv-slotgrid">
							{ group.starts.map( ( start ) => (
								<button
									key={ start.utc }
									type="button"
									className="rv-slot"
									aria-pressed={ selected?.utc === start.utc }
									onClick={ () => onSelect( start ) }
								>
									{ formatSlotLabel( start ) }
								</button>
							) ) }
						</div>
					</section>
				) ) }
			</div>
		</div>
	);
}

// -----------------------------------------------------------------------------
// Step 2, event branch: the occurrence and its places - the same panel shape
// -----------------------------------------------------------------------------

/** The occurrence's site-local day, for filtering the pane and disabling empty calendar days. */
function occurrenceDay( occurrence: Occurrence, timezone: string ): string {
	return ymd( utcToSite( occurrence.start_utc, timezone ) );
}

/**
 * The event mirror of `WhenStep`: the month grid left with every day that holds no active
 * occurrence disabled - an event's bookable days ARE its filed dates, there is nothing honest to
 * offer elsewhere - and the day's sittings right, each a slot-shaped button carrying its time
 * span and how many places remain. Choosing a sitting reveals the third element BELOW the panel,
 * full width (the seat grid wants more columns than the times pane has): the seat picker on a
 * mapped event, a places count on an open one - rendered by the caller as `children`, because
 * which of the two it is depends on queries this component has no business running.
 */
function EventWhenStep( {
	date,
	onPickDate,
	occurrences,
	timezone,
	occurrenceId,
	onPickOccurrence,
	children,
}: {
	date: string;
	onPickDate: ( value: string ) => void;
	occurrences: Occurrence[];
	timezone: string;
	occurrenceId: number | null;
	onPickOccurrence: ( id: number ) => void;
	children?: React.ReactNode;
} ) {
	const active = occurrences.filter( ( occurrence ) => 'active' === occurrence.status );
	const days = new Set( active.map( ( occurrence ) => occurrenceDay( occurrence, timezone ) ) );
	const dayOccurrences = active.filter( ( occurrence ) => occurrenceDay( occurrence, timezone ) === date );

	return (
		<div className="rv-stack">
			<div className="rv-when">
				<InlineCalendar
					date={ date }
					onPick={ onPickDate }
					disabledDay={ ( day ) => ! days.has( format( day, 'yyyy-MM-dd' ) ) }
				/>
				<div className="rv-when__times">
					<p className="rv-faint">{ `${ __( 'Times shown in', 'reservant' ) } ${ timezone }` }</p>
					{ 0 === dayOccurrences.length && (
						<Notice status="info" isDismissible={ false }>
							{ __( 'No sittings on this day - pick one of the open days on the calendar.', 'reservant' ) }
						</Notice>
					) }
					<div className="rv-slotgrid">
						{ dayOccurrences.map( ( occurrence ) => (
							<button
								key={ occurrence.id }
								type="button"
								className="rv-slot"
								aria-pressed={ occurrence.id === occurrenceId }
								onClick={ () => onPickOccurrence( occurrence.id ) }
							>
								{ sprintf(
									/* translators: 1: the sitting's time span, e.g. "18:00 - 20:00". 2: how many places remain. */
									__( '%1$s (%2$d free)', 'reservant' ),
									timeRange( occurrence.start_utc, occurrence.end_utc, timezone ),
									Math.max( occurrence.capacity - occurrence.booked, 0 )
								) }
							</button>
						) ) }
					</div>
				</div>
			</div>
			{ children }
		</div>
	);
}

/** A pick toggled against the cap: off if present, on if the ceiling allows, unchanged otherwise. */
function toggleSeat( current: number[], seatId: number ): number[] {
	if ( current.includes( seatId ) ) {
		return current.filter( ( id ) => id !== seatId );
	}
	return current.length >= MAX_EVENT_SEATS ? current : [ ...current, seatId ];
}

interface EventSeatLegProps {
	mapped: boolean;
	chosenService: Service | undefined;
	seatsQuery: UseQueryResult< OccurrenceSeatsResponse, Error >;
	pickedSeats: number[];
	onPickedSeats: ( picked: number[] ) => void;
	places: string;
	onPlaces: ( value: string ) => void;
}

/**
 * What a chosen sitting reveals below the occurrence panel: the seat grid on a mapped event
 * (loading and failure said in place), a places count on an open one. Rendered by the wizard
 * only once a sitting is chosen.
 */
function EventSeatLeg( { mapped, chosenService, seatsQuery, pickedSeats, onPickedSeats, places, onPlaces }: EventSeatLegProps ) {
	if ( ! mapped ) {
		return (
			<div className="rv-row">
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					type="number"
					min={ 1 }
					max={ MAX_EVENT_SEATS }
					label={ __( 'Places', 'reservant' ) }
					value={ places }
					onChange={ onPlaces }
				/>
			</div>
		);
	}
	if ( seatsQuery.isLoading ) {
		return <Spinner />;
	}
	if ( seatsQuery.isError ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ __( 'Could not load the seat grid.', 'reservant' ) }
			</Notice>
		);
	}
	if ( undefined === seatsQuery.data || undefined === chosenService ) {
		return null;
	}
	return (
		<SeatGrid
			data={ seatsQuery.data }
			basePriceMinor={ chosenService.price_minor }
			currency={ chosenService.currency }
			picked={ pickedSeats }
			onToggle={ ( seatId ) => onPickedSeats( toggleSeat( pickedSeats, seatId ) ) }
		/>
	);
}

/**
 * The strip's running record: each step's answer so far, in the site's own spelling. `+N` is
 * notation for the strip's one cramped line, not a sentence to translate; the Date & time
 * entry's machine `yyyy-MM-dd` rides as the button's DOM value (the `DateField` trigger trick).
 */
function stripMetas(
	segments: SegmentState[],
	services: Service[],
	whenAnswered: string,
	date: string,
	customerName: string
): WizardStepMeta[] {
	const chosen = segments
		.filter( ( segment ) => segment.serviceId > 0 )
		.map( ( segment ) => services.find( ( service ) => service.id === segment.serviceId )?.name ?? '' )
		.filter( ( label ) => '' !== label );
	const first = chosen[ 0 ] ?? '';
	return [
		{
			name: __( 'Services', 'reservant' ),
			value: chosen.length > 1 ? `${ first } +${ chosen.length - 1 }` : first,
		},
		{
			name: __( 'Date & time', 'reservant' ),
			value: whenAnswered,
			machine: date,
		},
		{ name: __( 'Customer', 'reservant' ), value: customerName.trim() },
	];
}

/**
 * Defaults the first segment to the first bookable appointment service once the catalog loads,
 * so a single-service business never has to touch the select at all.
 */
function useDefaultService(
	services: Service[] | undefined,
	setSegments: ( update: ( current: SegmentState[] ) => SegmentState[] ) => void
): void {
	useEffect( () => {
		const firstService = services?.find( ( service ) => 'appointment' === service.type && 'active' === service.status );
		if ( undefined === firstService ) {
			return;
		}
		setSegments( ( current ) => {
			const first = current[ 0 ];
			return undefined !== first && 0 === first.serviceId
				? [ { ...first, serviceId: firstService.id }, ...current.slice( 1 ) ]
				: current;
		} );
		// eslint-disable-next-line react-hooks/exhaustive-deps -- setSegments is a state setter, stable by contract.
	}, [ services ] );
}

/**
 * A refetched grid may report seats claimed since they were picked (another phone, the widget, a
 * lost `seat_taken` race) - prune them rather than submit a doomed pick, and say so.
 */
function usePrunedPicks(
	claimed: number[] | undefined,
	setPickedSeats: ( update: ( current: number[] ) => number[] ) => void,
	addToast: ToastContextValue[ 'addToast' ]
): void {
	// Keyed by the claim list's CONTENT, not the array identity a refetch mints anew.
	const claimedKey = JSON.stringify( claimed ?? [] );
	useEffect( () => {
		if ( undefined === claimed ) {
			return;
		}
		setPickedSeats( ( current ) => {
			const kept = current.filter( ( id ) => ! claimed.includes( id ) );
			if ( kept.length < current.length ) {
				addToast( __( 'A picked seat was just taken by someone else - pick another.', 'reservant' ), 'error' );
			}
			return kept;
		} );
		// eslint-disable-next-line react-hooks/exhaustive-deps -- see claimedKey above.
	}, [ claimedKey ] );
}

/**
 * One segment edited, with the fork applied: choosing an event in the FIRST select collapses
 * the chain to that one segment with no staff pin - the API books exactly one of appointment or
 * event, so trailing segments would be a promise the submit cannot keep.
 */
function segmentsAfterUpdate(
	current: SegmentState[],
	index: number,
	patch: Partial< SegmentState >,
	services: Service[]
): SegmentState[] {
	const next = current.map( ( segment, i ) => ( i === index ? { ...segment, ...patch } : segment ) );
	if ( 0 === index && undefined !== patch.serviceId ) {
		const picked = services.find( ( service ) => service.id === patch.serviceId );
		if ( 'event' === picked?.type ) {
			const first = next[ 0 ];
			return undefined === first ? next : [ { ...first, resourceId: undefined } ];
		}
	}
	return next;
}

/** Which wizard the first segment's service makes this, and the facts every branch reads off it. */
function wizardFork(
	services: Service[],
	segments: SegmentState[]
): {
	chosenService: Service | undefined;
	mode: 'appointment' | 'event';
	mapped: boolean;
	firstServiceId: number;
} {
	const firstServiceId = segments[ 0 ]?.serviceId ?? 0;
	const chosenService = services.find( ( service ) => service.id === firstServiceId );
	const mode: 'appointment' | 'event' = 'event' === chosenService?.type ? 'event' : 'appointment';
	return {
		chosenService,
		mode,
		mapped: 'event' === mode && null !== ( chosenService?.seat_map_id ?? null ),
		firstServiceId,
	};
}

/**
 * What lets `Continue` leave the when step: a slot on the appointment branch; a sitting plus its
 * places (by seat name on a mapped event) on the event branch - which is also what forces a
 * fresh pick after an edit invalidated the old.
 */
function whenStepComplete(
	mode: 'appointment' | 'event',
	mapped: boolean,
	occurrenceId: number | null,
	pickedSeats: number[],
	placesCount: number,
	selectedStart: AvailabilityStart | null
): boolean {
	if ( 'event' === mode ) {
		return null !== occurrenceId && ( mapped ? pickedSeats.length > 0 : placesCount >= 1 );
	}
	return null !== selectedStart;
}

/** The wizard's whole answer set at submit time - one bag, so the two branches read one source. */
interface SubmitAnswers {
	mode: 'appointment' | 'event';
	mapped: boolean;
	occurrenceId: number | null;
	pickedSeats: number[];
	placesCount: number;
	selectedStart: AvailabilityStart | null;
	segments: SegmentState[];
	sameStaff: boolean;
	customer: { name: string; email: string; phone: string };
}

interface SubmitDeps {
	manualBooking: ReturnType< typeof useManualBooking >;
	addToast: ToastContextValue[ 'addToast' ];
	onClose: () => void;
	queryClient: ReturnType< typeof useQueryClient >;
}

/**
 * The final press, both branches: an event body (seats by name on a mapped event) or an
 * appointment chain. A refused event submit whose reason is `seat_taken` also invalidates the
 * grid read, so the prune effect clears the dead picks and the taken seats render disabled -
 * the recovery the design promises on both pickers.
 */
function submitManualBooking( answers: SubmitAnswers, deps: SubmitDeps ): void {
	const { name, email, phone } = answers.customer;
	const customer = { name, email, phone: '' === phone.trim() ? undefined : phone };
	const done = {
		onSuccess: () => {
			deps.addToast( __( 'Booking created.', 'reservant' ) );
			deps.onClose();
		},
	};
	if ( 'event' === answers.mode ) {
		if ( null === answers.occurrenceId ) {
			return;
		}
		const occurrenceId = answers.occurrenceId;
		deps.manualBooking.mutate(
			{
				customer,
				event: {
					occurrence_id: occurrenceId,
					seats: answers.mapped ? answers.pickedSeats.length : answers.placesCount,
					...( answers.mapped ? { seat_ids: answers.pickedSeats } : {} ),
				},
			},
			{
				...done,
				onError: ( error ) => {
					deps.addToast( errorMessage( error ), 'error' );
					if ( error instanceof ApiError && 'seat_taken' === error.message ) {
						void deps.queryClient.invalidateQueries( { queryKey: [ 'occurrence-seats', occurrenceId ] } );
					}
				},
			}
		);
		return;
	}
	if ( null === answers.selectedStart ) {
		return;
	}
	deps.manualBooking.mutate(
		{
			customer,
			appointment: {
				start_utc: answers.selectedStart.utc,
				segments: answers.segments.map( ( segment ) => ( {
					service_id: segment.serviceId,
					resource_id: segment.resourceId,
				} ) ),
				same_staff: answers.sameStaff,
			},
		},
		{
			...done,
			onError: ( error ) => deps.addToast( errorMessage( error ), 'error' ),
		}
	);
}

/**
 * The strip's Date & time value: the day always answers (the site's today, or the prefill), and
 * the time joins it once the branch's own pick exists - a slot's start, or a sitting's - spelled
 * space-glued the way the Bookings list's When column spells the same pair.
 */
function whenStripValue(
	mode: 'appointment' | 'event',
	date: string,
	selectedStart: AvailabilityStart | null,
	chosenOccurrence: Occurrence | undefined,
	timezone: string
): string {
	if ( 'event' === mode ) {
		return undefined === chosenOccurrence
			? formatDay( date )
			: `${ formatDay( date ) } ${ siteTime( chosenOccurrence.start_utc, timezone ) }`;
	}
	return null === selectedStart ? formatDay( date ) : `${ formatDay( date ) } ${ formatSlotLabel( selectedStart ) }`;
}

/**
 * The event booking said back before the final press: the sitting, the places (by seat name on a
 * mapped event), and the TOTAL - computed off the seats endpoint's server-resolved zone prices,
 * never a client re-derivation of the percent maths, so the number quoted on the phone is the
 * number the engine will charge under the lock.
 */
function EventSummary( {
	service,
	occurrence,
	timezone,
	seatsData,
	pickedSeats,
	places,
}: {
	service: Service;
	occurrence: Occurrence;
	timezone: string;
	seatsData: OccurrenceSeatsResponse | undefined;
	pickedSeats: number[];
	places: number;
} ) {
	const mapped = null !== service.seat_map_id;
	const seatLabels = pickedSeats
		.map( ( id ) => seatsData?.seats.find( ( seat ) => seat.id === id )?.label ?? '' )
		.filter( ( label ) => '' !== label );
	const total = mapped
		? pickedSeats.reduce(
			( sum, id ) => sum + ( undefined === seatsData ? 0 : seatPrice( seatsData, service.price_minor, id ) ),
			0
		)
		: service.price_minor * places;

	return (
		<div className="rv-panel rv-panel__body">
			<dl className="rv-facts">
				<dt>{ __( 'Date', 'reservant' ) }</dt>
				<dd>{ formatDay( occurrenceDay( occurrence, timezone ) ) }</dd>
				<dt>{ __( 'Time', 'reservant' ) }</dt>
				<dd>{ timeRange( occurrence.start_utc, occurrence.end_utc, timezone ) }</dd>
				<dt>{ __( 'Service', 'reservant' ) }</dt>
				<dd>{ service.name }</dd>
				<dt>{ mapped ? _n( 'Seat', 'Seats', seatLabels.length, 'reservant' ) : __( 'Places', 'reservant' ) }</dt>
				<dd>
					{ mapped
						? seatLabels.join( ', ' )
						: sprintf(
							/* translators: %d: how many places the booking takes. */
							_n( '%d place', '%d places', places, 'reservant' ),
							places
						) }
				</dd>
				<dt>{ __( 'Total', 'reservant' ) }</dt>
				<dd>{ formatMoney( total, service.currency ) }</dd>
			</dl>
		</div>
	);
}

// -----------------------------------------------------------------------------
// Step 3: the customer, over a summary of everything already decided
// -----------------------------------------------------------------------------

/**
 * What the final press will create, said back before it is pressed: the two earlier steps'
 * answers as one facts list, with the Time fact running start TO END - the end computed on the
 * server's own geometry (`chainSpanMinutes`), because "11:30" tells the operator when the
 * customer arrives but not when the chair frees up. The staff line follows the same packaging
 * rule as the pin itself (`staffFilterShown`) - a site whose staff choice is not real is not
 * told "Any staff" about a choice it never had.
 */
function BookingSummary( {
	date,
	start,
	segments,
	services,
	resources,
}: {
	date: string;
	start: AvailabilityStart | null;
	segments: SegmentState[];
	services: Service[];
	resources: Resource[];
} ) {
	const serviceName = ( id: number ): string => services.find( ( service ) => service.id === id )?.name ?? '';
	const segmentLine = ( segment: SegmentState ): string => {
		if ( ! staffFilterShown( eligibleStaff( resources, segment.serviceId ).length ) ) {
			return serviceName( segment.serviceId );
		}
		const staff =
			undefined === segment.resourceId
				? __( 'Any staff', 'reservant' )
				: resources.find( ( resource ) => resource.id === segment.resourceId )?.name ?? '';
		return sprintf(
			/* translators: 1: service name, 2: staff member name (or "Any staff"). */
			__( '%1$s with %2$s', 'reservant' ),
			serviceName( segment.serviceId ),
			staff
		);
	};
	// The range is notation, not a sentence - two clock readings around an ASCII hyphen.
	const timeSpan =
		null === start ? '' : `${ formatSlotLabel( start ) } - ${ chainEndLabel( start, chainSpanMinutes( segments, services ) ) }`;
	return (
		<div className="rv-panel rv-panel__body">
			<dl className="rv-facts">
				<dt>{ __( 'Date', 'reservant' ) }</dt>
				<dd>{ formatDay( date ) }</dd>
				<dt>{ __( 'Time', 'reservant' ) }</dt>
				<dd>{ timeSpan }</dd>
				<dt>{ _n( 'Service', 'Services', segments.length, 'reservant' ) }</dt>
				<dd>
					{ segments.map( ( segment, index ) => (
						<Fragment key={ index }>
							{ index > 0 && <br /> }
							{ segmentLine( segment ) }
						</Fragment>
					) ) }
				</dd>
			</dl>
		</div>
	);
}

/** The customer's own fields - always required (`ManualBookingCustomer`: name and email are mandatory). */
function CustomerFields( {
	name,
	email,
	phone,
	onChangeName,
	onChangeEmail,
	onChangePhone,
}: {
	name: string;
	email: string;
	phone: string;
	onChangeName: ( value: string ) => void;
	onChangeEmail: ( value: string ) => void;
	onChangePhone: ( value: string ) => void;
} ) {
	return (
		<>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Customer name', 'reservant' ) }
				value={ name }
				onChange={ onChangeName }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Customer email', 'reservant' ) }
				type="email"
				value={ email }
				onChange={ onChangeEmail }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Customer phone', 'reservant' ) }
				value={ phone }
				onChange={ onChangePhone }
			/>
		</>
	);
}

interface WizardFooterProps {
	step: number;
	canContinue: boolean;
	canSubmit: boolean;
	busy: boolean;
	onContinue: () => void;
	onBack: () => void;
	onCancel: () => void;
	onSubmit: () => void;
}

/** Continue is the only road forward, the final step submits, and Back never appears on the first station. */
function WizardFooter( { step, canContinue, canSubmit, busy, onContinue, onBack, onCancel, onSubmit }: WizardFooterProps ) {
	return (
		<>
			{ STEP_CUSTOMER === step ? (
				<Button variant="primary" disabled={ ! canSubmit } isBusy={ busy } onClick={ onSubmit }>
					{ __( 'Create booking', 'reservant' ) }
				</Button>
			) : (
				<Button variant="primary" disabled={ ! canContinue } onClick={ onContinue }>
					{ __( 'Continue', 'reservant' ) }
				</Button>
			) }
			{ step > STEP_SERVICES && (
				<Button variant="tertiary" onClick={ onBack }>
					{ __( 'Back', 'reservant' ) }
				</Button>
			) }
			<Button variant="tertiary" className="rv-spacer" onClick={ onCancel }>
				{ __( 'Cancel', 'reservant' ) }
			</Button>
		</>
	);
}

export interface ManualBookingModalProps {
	onClose: () => void;
	/** Prefill from a calendar slot click (`yyyy-MM-dd`); defaults to the SITE's today when omitted. */
	initialDate?: string;
	/** Prefill the first segment's staff pin from the calendar's own staff filter. */
	initialResourceId?: number;
}

/** The wizard's stations, in the order of the user's second ruling: the services lead - they are
 * what availability is computed OF - then the date and time as one answer, then the customer. */
const STEP_SERVICES = 0;
const STEP_WHEN = 1;
const STEP_CUSTOMER = 2;

/**
 * The owner's manual-booking WIZARD, third shape: three steps in one wide modal, and since the
 * seat-map wave it books EVENTS too - the first thing the admin UI ever offered for taking an
 * event booking by phone. The service pick leads (`SegmentsEditor`), because the service is what
 * gives availability its meaning, and it is also the fork: an appointment builds a chain and
 * walks `WhenStep` (month grid beside the day's open times, one answer); an event walks
 * `EventWhenStep` instead (the same panel shape over the event's filed sittings, with the seat
 * grid or a places count below), and its summary quotes seat names and the server-priced total.
 * `WizardSteps` across the top is both the progress record and the way back - a done step is a
 * button to itself - while `Continue` is the only road forward, because every step gates the
 * next.
 *
 * The stations are stations of ONE state, not three forms: the availability query runs from the
 * moment the chain is complete (the default-service effect completes it on open), so by the
 * time the owner walks past the services step the default day's times are usually already
 * fetched, and going back to change an answer keeps everything the change does not invalidate.
 * A previously-chosen slot IS invalidated by any change of day, chain or staff preference - the
 * reset effect below - which also re-bars `Continue` at the when step until a slot valid for
 * the new answers is chosen; a change of DAY happens inside the when step itself, where the
 * cleared choice is simply the times pane redrawn.
 *
 * Submission always sends one of the `starts[]` entries' own `utc` string verbatim - never a
 * client-computed conversion - so the segment/staff/start combination offered is exactly what
 * `POST /admin/bookings` was already told is feasible: every start this endpoint offers is a
 * start `POST /admin/bookings` accepts.
 */
export function ManualBookingModal( { onClose, initialDate, initialResourceId }: ManualBookingModalProps ) {
	const { timezone } = bootConfig();
	const { addToast } = useToasts();
	const queryClient = useQueryClient();

	// `siteToday( timezone )`, never `format( new Date(), ... )`: the default day must be the
	// BUSINESS's today, not the admin's laptop's. See `shared/time.ts`'s `siteNow` docblock -
	// an owner in US/Pacific opening this dialog at 16:00 local is already on the next day at a
	// Europe/Athens business, and a host-local default would fetch the wrong day's slots.
	// A calendar slot click prefills the date; the wizard still opens on services - the order is
	// the ruling - and the prefill stands on the strip and in the when step's calendar.
	const [ date, setDate ] = useState( () => initialDate ?? siteToday( timezone ) );
	const [ step, setStep ] = useState( STEP_SERVICES );
	const [ segments, setSegments ] = useState< SegmentState[] >( [ { serviceId: 0, resourceId: initialResourceId } ] );
	const [ sameStaff, setSameStaff ] = useState( false );
	const [ selectedStart, setSelectedStart ] = useState< AvailabilityStart | null >( null );
	// The event branch's answers: the sitting, then its places - by name on a mapped event.
	const [ occurrenceId, setOccurrenceId ] = useState< number | null >( null );
	const [ pickedSeats, setPickedSeats ] = useState< number[] >( [] );
	const [ places, setPlaces ] = useState( '1' );
	const [ name, setName ] = useState( '' );
	const [ email, setEmail ] = useState( '' );
	const [ phone, setPhone ] = useState( '' );

	const servicesQuery = useServices();
	const resourcesQuery = useResources();

	// The fork: the FIRST segment's service decides which wizard this is. Everything below reads
	// `mode` rather than re-deriving, so the two branches cannot disagree about which one is on.
	const { chosenService, mode, mapped, firstServiceId } = wizardFork( servicesQuery.data ?? [], segments );

	useDefaultService( servicesQuery.data, setSegments );

	const items: ManualBookingSegment[] = useMemo(
		() => segments.map( ( segment ) => ( { service_id: segment.serviceId, resource_id: segment.resourceId } ) ),
		[ segments ]
	);
	const itemsKey = JSON.stringify( items );
	const range = useMemo( () => ( { from: date, to: nextDay( date ) } ), [ date ] );

	// Each branch runs only its own reads: availability means nothing for an event, occurrences
	// mean nothing for a chain, and the seats route 404s (`no_seat_map`) on an open event.
	const availabilityQuery = useAdminAvailability( items, range, { sameStaff, enabled: 'appointment' === mode } );
	const occurrencesQuery = useOccurrences( 'event' === mode ? firstServiceId : 0 );
	const seatsQuery = useOccurrenceSeats( mapped ? occurrenceId : null );
	const manualBooking = useManualBooking();

	// A previously-chosen slot is only valid for the exact chain/day/preference it was offered
	// under - if any of those change, it must be re-chosen rather than silently submitted stale.
	useEffect( () => {
		setSelectedStart( null );
	}, [ date, itemsKey, sameStaff ] );

	// The event mirror of the same staleness rule: a sitting belongs to a service and a day, and
	// the seats picked belong to a sitting - each answer dies with what it was chosen under.
	useEffect( () => {
		setOccurrenceId( null );
	}, [ date, itemsKey ] );
	useEffect( () => {
		setPickedSeats( [] );
		setPlaces( '1' );
	}, [ occurrenceId ] );

	usePrunedPicks( seatsQuery.data?.claimed, setPickedSeats, addToast );

	function updateSegment( index: number, patch: Partial< SegmentState > ): void {
		setSegments( ( current ) => segmentsAfterUpdate( current, index, patch, servicesQuery.data ?? [] ) );
	}

	function addSegment(): void {
		setSegments( ( current ) => [ ...current, { serviceId: 0, resourceId: undefined } ] );
	}

	function removeSegment( index: number ): void {
		setSegments( ( current ) => ( current.length > 1 ? current.filter( ( _segment, i ) => i !== index ) : current ) );
	}

	const chosenOccurrence = ( occurrencesQuery.data ?? [] ).find( ( occurrence ) => occurrence.id === occurrenceId );
	const placesCount = Math.max( parseInt( places, 10 ) || 0, 0 );
	const stepMetas = stripMetas(
		segments,
		servicesQuery.data ?? [],
		whenStripValue( mode, date, selectedStart, chosenOccurrence, timezone ),
		date,
		name
	);

	// What lets `Continue` leave each step: the chain must be fully chosen, and the when step
	// demands its whole answer (`whenStepComplete`).
	const whenComplete = whenStepComplete( mode, mapped, occurrenceId, pickedSeats, placesCount, selectedStart );
	const stepComplete: boolean[] = [ segments.every( ( segment ) => segment.serviceId > 0 ), whenComplete ];
	const canContinue = stepComplete[ step ] ?? false;
	const canSubmit = '' !== name.trim() && '' !== email.trim() && whenComplete;

	function handleSubmit(): void {
		submitManualBooking(
			{
				mode,
				mapped,
				occurrenceId,
				pickedSeats,
				placesCount,
				selectedStart,
				segments,
				sameStaff,
				customer: { name, email, phone },
			},
			{ manualBooking, addToast, onClose, queryClient }
		);
	}

	return (
		<Modal
			title={ __( 'New booking', 'reservant' ) }
			onRequestClose={ onClose }
			size="wide"
			className="rv-modal--wizard"
			footer={
				<WizardFooter
					step={ step }
					canContinue={ canContinue }
					canSubmit={ canSubmit }
					busy={ manualBooking.isPending }
					onContinue={ () => setStep( step + 1 ) }
					onBack={ () => setStep( step - 1 ) }
					onCancel={ onClose }
					onSubmit={ handleSubmit }
				/>
			}
		>
			<WizardSteps steps={ stepMetas } current={ step } onVisit={ setStep } />
			<WizardStations
				step={ step }
				mode={ mode }
				mapped={ mapped }
				segments={ segments }
				services={ servicesQuery.data ?? [] }
				resources={ resourcesQuery.data ?? [] }
				sameStaff={ sameStaff }
				onUpdateSegment={ updateSegment }
				onAddSegment={ addSegment }
				onRemoveSegment={ removeSegment }
				onSameStaffChange={ setSameStaff }
				date={ date }
				onPickDate={ setDate }
				availabilityQuery={ availabilityQuery }
				timezone={ timezone }
				selectedStart={ selectedStart }
				onSelectStart={ setSelectedStart }
				occurrences={ occurrencesQuery.data ?? [] }
				occurrenceId={ occurrenceId }
				onPickOccurrence={ setOccurrenceId }
				chosenOccurrence={ chosenOccurrence }
				chosenService={ chosenService }
				seatsQuery={ seatsQuery }
				pickedSeats={ pickedSeats }
				onPickedSeats={ setPickedSeats }
				places={ places }
				onPlaces={ setPlaces }
				placesCount={ placesCount }
				name={ name }
				email={ email }
				phone={ phone }
				onChangeName={ setName }
				onChangeEmail={ setEmail }
				onChangePhone={ setPhone }
			/>
		</Modal>
	);
}

interface WizardStationsProps {
	step: number;
	mode: 'appointment' | 'event';
	mapped: boolean;
	segments: SegmentState[];
	services: Service[];
	resources: Resource[];
	sameStaff: boolean;
	onUpdateSegment: ( index: number, patch: Partial< SegmentState > ) => void;
	onAddSegment: () => void;
	onRemoveSegment: ( index: number ) => void;
	onSameStaffChange: ( value: boolean ) => void;
	date: string;
	onPickDate: ( value: string ) => void;
	availabilityQuery: UseQueryResult< AvailabilityResponse, Error >;
	timezone: string;
	selectedStart: AvailabilityStart | null;
	onSelectStart: ( start: AvailabilityStart ) => void;
	occurrences: Occurrence[];
	occurrenceId: number | null;
	onPickOccurrence: ( id: number ) => void;
	chosenOccurrence: Occurrence | undefined;
	chosenService: Service | undefined;
	seatsQuery: UseQueryResult< OccurrenceSeatsResponse, Error >;
	pickedSeats: number[];
	onPickedSeats: ( picked: number[] ) => void;
	places: string;
	onPlaces: ( value: string ) => void;
	placesCount: number;
	name: string;
	email: string;
	phone: string;
	onChangeName: ( value: string ) => void;
	onChangeEmail: ( value: string ) => void;
	onChangePhone: ( value: string ) => void;
}

/**
 * The three stations' bodies, chosen by `step` and the fork's `mode` - the whole render of the
 * wizard below its strip, so the wizard component itself stays the state-holder.
 */
function WizardStations( props: WizardStationsProps ) {
	return (
		<>
			{ STEP_SERVICES === props.step && (
				<SegmentsEditor
					segments={ props.segments }
					services={ props.services }
					resources={ props.resources }
					sameStaff={ props.sameStaff }
					mode={ props.mode }
					onUpdateSegment={ props.onUpdateSegment }
					onAddSegment={ props.onAddSegment }
					onRemoveSegment={ props.onRemoveSegment }
					onSameStaffChange={ props.onSameStaffChange }
				/>
			) }

			{ STEP_WHEN === props.step && 'appointment' === props.mode && (
				<WhenStep
					date={ props.date }
					onPickDate={ props.onPickDate }
					query={ props.availabilityQuery }
					timezone={ props.timezone }
					selected={ props.selectedStart }
					onSelect={ props.onSelectStart }
				/>
			) }

			{ STEP_WHEN === props.step && 'event' === props.mode && (
				<EventWhenStep
					date={ props.date }
					onPickDate={ props.onPickDate }
					occurrences={ props.occurrences }
					timezone={ props.timezone }
					occurrenceId={ props.occurrenceId }
					onPickOccurrence={ props.onPickOccurrence }
				>
					{ null !== props.occurrenceId && (
						<EventSeatLeg
							mapped={ props.mapped }
							chosenService={ props.chosenService }
							seatsQuery={ props.seatsQuery }
							pickedSeats={ props.pickedSeats }
							onPickedSeats={ props.onPickedSeats }
							places={ props.places }
							onPlaces={ props.onPlaces }
						/>
					) }
				</EventWhenStep>
			) }

			{ STEP_CUSTOMER === props.step && (
				<>
					<StepSummary
						mode={ props.mode }
						chosenService={ props.chosenService }
						chosenOccurrence={ props.chosenOccurrence }
						timezone={ props.timezone }
						seatsData={ props.seatsQuery.data }
						pickedSeats={ props.pickedSeats }
						places={ props.placesCount }
						date={ props.date }
						start={ props.selectedStart }
						segments={ props.segments }
						services={ props.services }
						resources={ props.resources }
					/>
					<CustomerFields
						name={ props.name }
						email={ props.email }
						phone={ props.phone }
						onChangeName={ props.onChangeName }
						onChangeEmail={ props.onChangeEmail }
						onChangePhone={ props.onChangePhone }
					/>
				</>
			) }
		</>
	);
}

/** The branch's own summary over the customer fields: the event's facts where the fork took the event road. */
function StepSummary( props: {
	mode: 'appointment' | 'event';
	chosenService: Service | undefined;
	chosenOccurrence: Occurrence | undefined;
	timezone: string;
	seatsData: OccurrenceSeatsResponse | undefined;
	pickedSeats: number[];
	places: number;
	date: string;
	start: AvailabilityStart | null;
	segments: SegmentState[];
	services: Service[];
	resources: Resource[];
} ) {
	if ( 'event' === props.mode && undefined !== props.chosenService && undefined !== props.chosenOccurrence ) {
		return (
			<EventSummary
				service={ props.chosenService }
				occurrence={ props.chosenOccurrence }
				timezone={ props.timezone }
				seatsData={ props.seatsData }
				pickedSeats={ props.pickedSeats }
				places={ props.places }
			/>
		);
	}
	return (
		<BookingSummary
			date={ props.date }
			start={ props.start }
			segments={ props.segments }
			services={ props.services }
			resources={ props.resources }
		/>
	);
}

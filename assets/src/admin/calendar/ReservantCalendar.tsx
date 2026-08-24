import { format, getDay, parse, startOfWeek } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { __ } from '@wordpress/i18n';
import { Calendar, dateFnsLocalizer } from 'react-big-calendar';
import type { EventProps, EventPropGetter, SlotInfo } from 'react-big-calendar';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import { bootConfig } from '../boot';
import { colorFor } from './colors';
import type { CalEvent } from './adapter';

const locales = { 'en-US': enUS };

// Built once, module-level: react-big-calendar's date-fns localizer only ever reads Date objects
// through LOCAL getters, which is exactly what `utcToSite` (adapter.ts) packs site-local wall-clock
// numbers into - see that function's docblock for why.
const localizer = dateFnsLocalizer( { format, parse, startOfWeek, getDay, locales } );

const NEUTRAL_COLOR = '#6b7280';

/** Where the grid opens when no booking says otherwise. */
const DEFAULT_OPENING_HOUR = 8;

/**
 * Where the day view is scrolled to when it first paints.
 *
 * Without this react-big-calendar opens at midnight, so an operator lands on eight empty hours and
 * has to scroll before they can see a single booking - on the screen they look at most often, on
 * every single load.
 *
 * The answer is the hour before the day's first booking, because that is where the working day
 * actually starts and it differs per business. A day with nothing in it has no such hour, so it
 * falls back to `DEFAULT_OPENING_HOUR`.
 */
export function openingTime( events: CalEvent[], date: Date ): Date {
	const hours = events.map( ( event ) => event.start.getHours() );

	// The hour of margin belongs to the DERIVED answer only. Applying it to the fallback as well
	// would open an empty day at 07:00 while claiming the default is 08:00, and the clamp keeps a
	// booking in the midnight hour from resolving to hour -1, which is the previous day.
	const opening =
		0 === hours.length ? DEFAULT_OPENING_HOUR : Math.max( 0, Math.min( 23, Math.min( ...hours ) - 1 ) );

	return new Date( date.getFullYear(), date.getMonth(), date.getDate(), opening, 0, 0, 0 );
}

export interface CalendarSlot {
	start: Date;
	end: Date;
	resourceId?: number;
}

export interface ReservantCalendarProps {
	events: CalEvent[];
	view: 'week' | 'day';
	date: Date;
	staffFilter: number | 'all';
	readOnly?: boolean;
	onSelectSlot?: ( slot: CalendarSlot ) => void;
	onSelectEvent?: ( event: CalEvent ) => void;
}

/**
 * Which events `staffFilter` lets through: an ordinary `booking`/`gap` only when its own
 * `resourceId` matches, but an `occurrence` always passes - occurrences are business-wide (the
 * design spec's calendar scoping rule), always carry `resourceId: null`, and a plain
 * `resourceId === staffFilter` comparison would otherwise hide them behind any specific staff
 * filter. A `gap` inherits its parent item's `resourceId` (adapter.ts), so it filters correctly
 * without special-casing here.
 */
export function visibleEvents( events: CalEvent[], staffFilter: number | 'all' ): CalEvent[] {
	if ( 'all' === staffFilter ) {
		return events;
	}
	return events.filter( ( event ) => 'occurrence' === event.kind || event.resourceId === staffFilter );
}

// The "Pending" badge is styled in `_calendar.scss` as `.rv-cal-event__badge`. It has to stay
// readable at cell size on top of ANY of the eight staff hues `colorFor()` may put behind it, which
// is why it carries its own opaque fill rather than inheriting the event's.

/** The event body: a status badge for an awaiting-approval booking, otherwise just the title. */
function EventContent( { event }: EventProps< CalEvent > ) {
	return (
		<div className="rv-cal-event__content">
			{ 'awaiting_approval' === event.status && (
				<span className="rv-cal-event__badge">
					{ __( 'Pending', 'reservant' ) }
				</span>
			) }
			<span className="rv-cal-event__title">{ event.title }</span>
		</div>
	);
}

/**
 * Visual treatment per event kind (Task 14 brief): a hatched fill for `gap` (the staff member is
 * free, but the slot is not open for new bookings either), a banner look for `occurrence`
 * (event-style, capacity-based rather than staff-based), and a flat staff color for an ordinary
 * `booking`. Color itself always comes from `colorFor()` so the same resource reads the same color
 * in every event kind.
 */
const eventPropGetter: EventPropGetter< CalEvent > = ( event ) => {
	const color = null === event.resourceId ? NEUTRAL_COLOR : colorFor( event.resourceId );

	if ( 'gap' === event.kind ) {
		return {
			className: 'reservant-cal-event reservant-cal-event--gap',
			style: {
				backgroundColor: 'transparent',
				backgroundImage: `repeating-linear-gradient(45deg, ${ color }55, ${ color }55 6px, transparent 6px, transparent 12px)`,
				border: `1px dashed ${ color }`,
				// The gap is the one event kind with no opaque fill of its own: the hatching is drawn
				// over whatever the grid is painted in, so its label has to follow the theme rather
				// than name a colour. A fixed near-black here reads at 1.05:1 on the dark surface.
				color: 'var(--rv-text)',
			},
		};
	}

	if ( 'occurrence' === event.kind ) {
		return {
			className: 'reservant-cal-event reservant-cal-event--occurrence',
			style: {
				backgroundColor: color,
				backgroundImage: 'linear-gradient(180deg, rgba(255,255,255,0.4), rgba(255,255,255,0))',
				borderLeft: `4px solid ${ color }`,
			},
		};
	}

	return {
		className: 'reservant-cal-event reservant-cal-event--booking',
		style: { backgroundColor: color },
	};
};

/**
 * Wraps react-big-calendar's week/day grid (Task 14 brief). Filters `events` down to `staffFilter`
 * itself - callers may already narrow the fetch server-side (`useCalendar(range, resourceId)`) as a
 * payload optimization, but this filter is the correctness guarantee regardless of what the caller
 * did. `readOnly` suppresses slot selection (no new-booking affordance); event selection (viewing a
 * booking's detail) is controlled purely by whether the caller passed `onSelectEvent`.
 */
function noop(): void {}

export function ReservantCalendar( {
	events,
	view,
	date,
	staffFilter,
	readOnly = false,
	onSelectSlot,
	onSelectEvent,
}: ReservantCalendarProps ) {
	const { granularityMin } = bootConfig();
	const step = granularityMin > 0 ? granularityMin : 30;
	const timeslots = Math.max( 1, Math.round( 60 / step ) );

	const visible = visibleEvents( events, staffFilter );

	const canSelectSlots = ! readOnly && undefined !== onSelectSlot;

	const handleSelectSlot = canSelectSlots
		? ( slotInfo: SlotInfo ): void => {
				onSelectSlot( {
					start: slotInfo.start,
					end: slotInfo.end,
					resourceId: 'number' === typeof slotInfo.resourceId ? slotInfo.resourceId : undefined,
				} );
		  }
		: undefined;

	const handleSelectEvent = onSelectEvent ? ( event: CalEvent ): void => onSelectEvent( event ) : undefined;

	return (
		<Calendar< CalEvent >
			scrollToTime={ openingTime( visible, date ) }
			localizer={ localizer }
			events={ visible }
			view={ view }
			date={ date }
			views={ [ 'week', 'day' ] }
			toolbar={ false }
			// `view`/`date` are CONTROLLED here - the owning screen holds them in its own state and
			// drives them from `CalendarNav`, which is why the library's own toolbar is off. react-big-
			// calendar still requires a handler for each controlled prop (it warns "This will render a
			// read-only field" otherwise, on every single render), so these acknowledge that
			// navigation is owned upstream rather than leaving the props unpaired. Nothing inside the
			// grid can fire them: with `toolbar={false}` and only week/day views there is no in-grid
			// navigation or drilldown to trigger a change the screen has not already made itself.
			onView={ noop }
			onNavigate={ noop }
			step={ step }
			timeslots={ timeslots }
			selectable={ canSelectSlots }
			onSelectSlot={ handleSelectSlot }
			onSelectEvent={ handleSelectEvent }
			eventPropGetter={ eventPropGetter }
			components={ { event: EventContent } }
			startAccessor="start"
			endAccessor="end"
			titleAccessor="title"
		/>
	);
}

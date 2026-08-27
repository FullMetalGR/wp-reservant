import { format, getDay, parse, startOfWeek } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Calendar, dateFnsLocalizer } from 'react-big-calendar';
import type { EventPropGetter, Formats, SlotInfo } from 'react-big-calendar';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import { bootConfig, siteFormats, type WeekStart } from '../boot';
import { colorFor } from './colors';
import type { CalEvent } from './adapter';

const locales = { 'en-US': enUS };

/**
 * The grid's localizer for one week-start value - THE place the site's `start_of_week` option
 * lands on the week columns. react-big-calendar derives its first-of-week by calling the
 * `startOfWeek` function it is handed, and the bare date-fns function answers its pinned enUS
 * default (Sunday) no matter what the site owner chose, so the wrapper pins `weekStartsOn`
 * instead. The localizer still only ever reads Date objects through LOCAL getters, which is
 * exactly what `utcToSite` (adapter.ts) packs site-local wall-clock numbers into - see that
 * function's docblock for why.
 *
 * A factory rather than the old module-level constant because the value rides on the bootstrap,
 * which does not exist at module-evaluation time in a test run and which tests prime per case.
 * Exported so the week-start suite can hold the boundary the grid lays out against `rangeFor`
 * and `calendarTitle` for the same value - the three disagreeing is a worse bug than any of them
 * being wrong together.
 */
export function localizerFor( weekStartsOn: WeekStart ) {
	return dateFnsLocalizer( {
		format,
		parse,
		startOfWeek: ( date: Date ) => startOfWeek( date, { weekStartsOn } ),
		getDay,
		locales,
	} );
}

/** Every time range the grid prints, in the exact shape `EventContent` renders: time, hyphen, time. */
function timeRangeIn( pattern: string, { start, end }: { start: Date; end: Date } ): string {
	return `${ format( start, pattern ) } - ${ format( end, pattern ) }`;
}

/**
 * The grid's own time strings, every one spelled from the site's `time_format` (`pattern` is
 * `siteFormats().time`, converted by the mounting component). The date-fns localizer's defaults
 * are hardwired 12-hour (`'p'`, `'h:mma'`), so without these a 24-hour site's gutter would read
 * `2:00 PM` beside an event block reading `14:30 - 15:30` - two clocks on one screen, inches
 * apart. Taking ONE pattern parameter is the consistency guarantee itself: gutter, drag box,
 * tooltip prefix and (via the same `siteFormats().time` read) the event block cannot disagree,
 * whatever the owner chose, because they are all spelled from the same argument.
 *
 * Which entries matter was verified against the library source, not assumed: with
 * `toolbar={false}` and only week/day views, the strings that reach the user are the gutter
 * (`timeGutterFormat`), the drag-selection box (`selectRangeFormat`), and - less obviously - the
 * `eventTimeRange*` trio: they feed the suppressed `.rbc-event-label`, but `TimeGridEvent` ALSO
 * prefixes that label string onto the hover tooltip (`label + ': ' + tooltip`), so it stays
 * user-visible with the label div hidden. The `Start`/`End` variants cover an event clipped by
 * the day edge, keeping the library's trailing/leading separator shape. All of them also swap the
 * library's en dash for the plain hyphen everything else here uses. `dayFormat` and the rest
 * carry no time or are unreachable (month/agenda/toolbar).
 *
 * A factory for the reason `localizerFor` is one: the option rides on the bootstrap, which does
 * not exist at module-evaluation time in a test run and which tests prime per case. Exported for
 * the format unit tests, which hold the gutter, the ranges and `EventContent` together across
 * more than one stored `time_format`.
 */
export function gridFormatsFor( pattern: string ): Formats {
	return {
		timeGutterFormat: pattern,
		selectRangeFormat: ( range ) => timeRangeIn( pattern, range ),
		eventTimeRangeFormat: ( range ) => timeRangeIn( pattern, range ),
		eventTimeRangeStartFormat: ( { start } ) => `${ format( start, pattern ) } - `,
		eventTimeRangeEndFormat: ( { end } ) => ` - ${ format( end, pattern ) }`,
	};
}

/**
 * The hue of everything that names no staff member: the `occurrence` events, the whole grid of a
 * monochrome site (`eventPropGetterFor`), and the legend's own event key (`CalendarLegend`).
 */
export const NEUTRAL_COLOR = '#6b7280';

/**
 * The two alpha channels this file appends to a hue as hex digits: the gap hatch stripes and the
 * occurrence banner gradient's top stop. Exported so `__tests__/contrast.test.ts` measures the
 * exact alphas the grid paints - a copy of these in the test would be a copy that drifts, and
 * drifted copies passing green is precisely the failure mode that suite exists to rule out.
 */
export const GAP_HATCH_ALPHA_HEX = '55';
export const OCCURRENCE_BANNER_ALPHA_HEX = '4d';

/**
 * How much of the staff hue goes into an event's fill. Identity now rides on the full-saturation
 * left border; the fill only has to whisper the same hue, and at this strength the theme's own
 * `--rv-text` clears WCAG AA (4.5:1) on every one of the eight fills in both themes - measured,
 * not eyeballed, in `__tests__/contrast.test.ts`, which fails if a palette or theme edit ever
 * changes that.
 */
export const EVENT_TINT_PERCENT = 13;

/**
 * The staff hue at `EVENT_TINT_PERCENT`, mixed toward the surface the grid is painted in rather
 * than applied as an alpha channel: an alpha fill would let the hour rules show through every
 * event block, and two overlapping bookings would stack their translucent fills into a third
 * colour that belongs to neither. `--rv-surface` keeps the mix theme-correct without this file
 * knowing which theme is active.
 */
function tinted( color: string ): string {
	return `color-mix(in srgb, ${ color } ${ EVENT_TINT_PERCENT }%, var(--rv-surface))`;
}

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
	/**
	 * Paint every block in the neutral grey instead of the staff palette. The owning screen sets
	 * this where the palette has nothing to distinguish - a site without the staff addon runs on
	 * one implicit member (see `eventPropGetterFor`).
	 */
	monochrome?: boolean;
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
// readable at cell size on top of ANY of the eight tinted fills `colorFor()` may put behind it,
// which is why it carries its own opaque fill rather than inheriting the event's.

/**
 * The shortest event that gets a time line under its title. The number is geometry, not taste:
 * `_calendar.scss` draws an hour at `$hour-height` (64px), so a 45-minute block is 48px - the
 * first height with room for the title line, the gap and the time line inside the block's own
 * padding. Anything shorter used to CLIP the time line mid-glyph instead of omitting it, which
 * read as a rendering bug on every 30-minute booking; the t08 prototype cuts the same way (its
 * sub-hour chips carry the title alone). Deliberately module-private: eventContent.test.tsx
 * pins the cutoff through the RENDERED outcome, so importing the number would let the test
 * re-derive the answer from the same constant it is supposed to be checking.
 */
const TIME_RANGE_MIN_MINUTES = 45;

/** Whether this block is tall enough for its time line - see `TIME_RANGE_MIN_MINUTES`. */
function showsTimeRange( event: CalEvent ): boolean {
	return ( event.end.getTime() - event.start.getTime() ) / 60000 >= TIME_RANGE_MIN_MINUTES;
}

/**
 * The event body, and the only time range the block shows: the library's own `.rbc-event-label` is
 * suppressed in `_calendar.scss` (see the comment there for what it did wrong). Title first, bold,
 * ellipsised on overflow; the range small underneath - the two-line chip the t08 prototype draws -
 * except on a block too short to hold it (`TIME_RANGE_MIN_MINUTES`), which keeps the title alone
 * rather than a clipped sliver of digits.
 *
 * The range is spelled in the site's `time_format` - the same `siteFormats().time` the grid's own
 * strings are built from in `gridFormatsFor()`, so the block, the gutter beside it and the drag
 * box over it always carry one clock. The longer 12-hour forms (`2:30 pm`) do not resurrect the
 * mid-glyph clipping that got the library's label suppressed: that label was nowrap-plus-hidden
 * on the block's FIRST line, while this one only renders where the block has a whole line to
 * give it.
 *
 * Typed against just the event rather than the library's `EventProps`: the extra props there
 * (localizer, slot bounds) are unused here, and the narrower signature is still assignable where
 * `components.event` wants the wider one - which is also what lets tests render this body without
 * manufacturing a localizer.
 */
export function EventContent( { event }: { event: CalEvent } ) {
	return (
		<div className="rv-cal-event__content">
			<span className="rv-cal-event__line">
				{ 'awaiting_approval' === event.status && (
					<span className="rv-cal-event__badge">
						{ __( 'Pending', 'reservant' ) }
					</span>
				) }
				<span className="rv-cal-event__title">{ event.title }</span>
				{ undefined !== event.count && (
					<span className="rv-cal-event__count">
						{ `${ event.count.booked }/${ event.count.capacity }` }
					</span>
				) }
			</span>
			{ showsTimeRange( event ) && (
				<span className="rv-cal-event__time">
					{ timeRangeIn( siteFormats().time, event ) }
				</span>
			) }
		</div>
	);
}

/**
 * Visual treatment per event kind, all three sharing one language: a tinted fill, a 4px
 * full-saturation left border carrying the staff identity, and the theme's own text colour. The
 * old full-saturation fills made label contrast a coin flip across eight hues and two themes; the
 * tint makes it a measured guarantee (`EVENT_TINT_PERCENT`). The kinds stay distinct by texture,
 * not by breaking the language: `gap` is hatched with no fill of its own (the staff member is
 * free, but the slot is not open for new bookings either), `occurrence` wears a banner gradient of
 * its own hue fading downward (event-style, capacity-based rather than staff-based), and a plain
 * `booking` is the bare fill-plus-border. Color itself always comes from `colorFor()` so the same
 * resource reads the same color in every event kind.
 *
 * A factory over `monochrome` because the palette answers "whose booking is this", and on a site
 * without the staff addon there is no whose: every booking sits on the one implicit member, so
 * `colorFor()` would paint the whole grid in whichever hue that member's id happens to land on -
 * a colour that looks like information and is not. The settled rule (map.md ticket 08, answer 6)
 * is that such a site gets the neutral grey everywhere instead, and the caller decides by the
 * same one-value rule that hides its staff filter.
 */
function eventPropGetterFor( monochrome: boolean ): EventPropGetter< CalEvent > {
	return ( event ) => {
		const color = monochrome || null === event.resourceId ? NEUTRAL_COLOR : colorFor( event.resourceId );

		if ( 'gap' === event.kind ) {
			return {
				className: 'reservant-cal-event reservant-cal-event--gap',
				style: {
					backgroundColor: 'transparent',
					backgroundImage: `repeating-linear-gradient(45deg, ${ color }${ GAP_HATCH_ALPHA_HEX }, ${ color }${ GAP_HATCH_ALPHA_HEX } 6px, transparent 6px, transparent 12px)`,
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
					backgroundColor: tinted( color ),
					// The banner is the hue itself fading downward, not the old white wash: a white
					// gradient is invisible on a light tint and washes the label out on a dark one,
					// while the hue-at-alpha form reads on both themes and its darkest point still
					// clears AA (contrast.test.ts measures the gradient top, not the resting fill).
					backgroundImage: `linear-gradient(180deg, ${ color }${ OCCURRENCE_BANNER_ALPHA_HEX }, ${ color }00)`,
					borderLeft: `4px solid ${ color }`,
					color: 'var(--rv-text)',
				},
			};
		}

		return {
			className: 'reservant-cal-event reservant-cal-event--booking',
			style: {
				backgroundColor: tinted( color ),
				borderLeft: `4px solid ${ color }`,
				color: 'var(--rv-text)',
			},
		};
	};
}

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
	monochrome = false,
	onSelectSlot,
	onSelectEvent,
}: ReservantCalendarProps ) {
	const { granularityMin, startOfWeek: weekStartsOn } = bootConfig();
	const step = granularityMin > 0 ? granularityMin : 30;
	const timeslots = Math.max( 1, Math.round( 60 / step ) );

	// One localizer per mount: the option cannot change under a running page, and a fresh
	// localizer object on every render would churn the grid's internals for nothing.
	const localizer = useMemo( () => localizerFor( weekStartsOn ), [ weekStartsOn ] );

	// Memoized for the localizer's reason: the site's time_format cannot change under a running
	// page, and `formats` is identity-compared inside the library.
	const { time: timePattern } = siteFormats();
	const formats = useMemo( () => gridFormatsFor( timePattern ), [ timePattern ] );

	// Memoized so the getter's identity only changes when the palette decision does - a fresh
	// function every render would make the library restyle every block for nothing.
	const eventPropGetter = useMemo( () => eventPropGetterFor( monochrome ), [ monochrome ] );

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
			formats={ formats }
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

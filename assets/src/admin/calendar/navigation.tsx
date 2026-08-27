import { __ } from '@wordpress/i18n';
import type { ReactNode } from 'react';
import { Button, ButtonGroup, SegmentedControl } from '../components/ui';
import { addDays, format, startOfWeek } from 'date-fns';
import { bootConfig, type WeekStart } from '../boot';
import { siteNow } from '../../shared';

export type CalView = 'week' | 'day';

/** Today's business date as `yyyy-MM-dd` - the date-input default every date-taking screen wants. */
export function siteToday( tz: string ): string {
	return format( siteNow( tz ), 'yyyy-MM-dd' );
}

/**
 * The `{from, to}` business-date window (`useCalendar`'s `CalendarRange`, `to` exclusive) that
 * covers `date`'s week or day, in site-local terms. `date` is itself a site-local-packed `Date`
 * (see `utcToSite`), and `date-fns`'s `startOfWeek`/`addDays`/`format` all read/write through the
 * same LOCAL getters that packing relies on, so this stays correct without any tz argument of its
 * own.
 *
 * `weekStartsOn` is the site's `start_of_week` option and is a PARAMETER, not a `bootConfig()`
 * read of this function's own: it is exported and unit-tested, and a helper that reached for the
 * bootstrap itself would pin every test to one implicit global week start - the exact
 * implicitness (date-fns's own silent enUS Sunday) that once let two week definitions ship in one
 * admin. The caller hands in `bootConfig().startOfWeek`, the same value the grid's localizer and
 * `calendarTitle` consume, so the fetched window cannot name a different week than the columns.
 */
export function rangeFor( date: Date, view: CalView, weekStartsOn: WeekStart ): { from: string; to: string } {
	if ( 'day' === view ) {
		return { from: format( date, 'yyyy-MM-dd' ), to: format( addDays( date, 1 ), 'yyyy-MM-dd' ) };
	}
	const start = startOfWeek( date, { weekStartsOn } );
	return { from: format( start, 'yyyy-MM-dd' ), to: format( addDays( start, 7 ), 'yyyy-MM-dd' ) };
}

/**
 * The toolbar's date title: `23 - 29 August 2026` for a week, `Monday, 24 August 2026` for a day.
 *
 * This is the ONE place the calendar names the date being shown. The grid itself never does: week
 * columns are headed by day-of-month only, and the day view has no header at all, so without this
 * an operator paging through day view has nothing anywhere on the screen that says which day they
 * are looking at.
 *
 * The week boundaries come from `weekStartsOn` - the site's `start_of_week` option, a parameter
 * for the reason `rangeFor`'s is - and every caller feeds all three of this, `rangeFor` and the
 * grid's localizer (`localizerFor`, ReservantCalendar.tsx) from the one bootstrap field, so the
 * title can never disagree with the columns under it or with the window that was fetched. A week
 * that spans a month boundary names both months, one that spans a year boundary names both years -
 * repeating a month or year the two ends share would just be noise.
 *
 * `date` is site-local-packed (`utcToSite`), and `format` reads it back through the same local
 * getters the packing targets, so no timezone argument is needed or wanted here either.
 */
export function calendarTitle( date: Date, view: CalView, weekStartsOn: WeekStart ): string {
	if ( 'day' === view ) {
		return format( date, 'EEEE, d MMMM yyyy' );
	}

	const start = startOfWeek( date, { weekStartsOn } );
	const end = addDays( start, 6 );

	if ( start.getFullYear() !== end.getFullYear() ) {
		return `${ format( start, 'd MMMM yyyy' ) } - ${ format( end, 'd MMMM yyyy' ) }`;
	}
	if ( start.getMonth() !== end.getMonth() ) {
		return `${ format( start, 'd MMMM' ) } - ${ format( end, 'd MMMM yyyy' ) }`;
	}
	return `${ format( start, 'd' ) } - ${ format( end, 'd MMMM yyyy' ) }`;
}

interface CalendarNavProps {
	view: CalView;
	/** The date the calendar is showing - drives the title, so the toolbar always names it. */
	date: Date;
	/**
	 * The id the title heading renders under. The owning screen points its calendar region's
	 * `aria-labelledby` at it, which is what makes the title the NAME of what is being displayed
	 * for assistive tech rather than a line of decoration near some buttons.
	 */
	titleId: string;
	onChangeView: ( view: CalView ) => void;
	onNavigate: ( direction: 1 | -1 ) => void;
	onToday: () => void;
	/**
	 * The owning screen's filter control, rendered alone at the toolbar's right end - the type
	 * segmented control, on the screen that has one (the rest of `CalendarScreen`'s filters live
	 * in the labelled bar above the grid, per the t08 resolution). A slot rather than anything
	 * stateful because the filter's state belongs to the screen that acts on it, and because
	 * `MyCalendarScreen` has no filter at all - the layout stands with the slot empty.
	 */
	filter?: ReactNode;
}

// Labels are thunks, not strings: this is module scope, and `__()` called here would be evaluated
// before the locale is loaded and cache the English forever.
const VIEW_OPTIONS: readonly { value: CalView; label: () => string }[] = [
	{ value: 'week', label: () => __( 'Week', 'reservant' ) },
	{ value: 'day', label: () => __( 'Day', 'reservant' ) },
];

/**
 * The calendar toolbar, in two groups - shared by `CalendarScreen` and `MyCalendarScreen`.
 *
 * The left group is the t08 prototype's row, in its order: the week/day toggle first, then
 * Today and Previous/Next, then the date title those buttons move. Toggle before buttons because
 * the toggle changes what one press of Previous MEANS - a week or a day - so it reads before
 * them. The right end holds only whatever filter the owning screen slots in, and the layout
 * stands with the slot empty. The title is an `h2` under the shell's screen-title `h1`, so the
 * date is also reachable by heading navigation.
 */
export function CalendarNav( { view, date, titleId, onChangeView, onNavigate, onToday, filter }: CalendarNavProps ) {
	// The same bootstrap field the owning screen feeds `rangeFor` and the grid's localizer read
	// (the `ReservantCalendar`/`TimeField` convention for per-site constants) - one source, so the
	// title printed here and the window fetched over there cannot come apart.
	const { startOfWeek: weekStartsOn } = bootConfig();
	return (
		<>
			<div className="rv-cal-toolbar__group">
				<SegmentedControl< CalView >
					label={ __( 'Calendar view', 'reservant' ) }
					value={ view }
					options={ VIEW_OPTIONS.map( ( option ) => ( { ...option, label: option.label() } ) ) }
					onChange={ onChangeView }
				/>
				<ButtonGroup>
					<Button onClick={ onToday }>{ __( 'Today', 'reservant' ) }</Button>
					<Button onClick={ () => onNavigate( -1 ) }>{ __( 'Previous', 'reservant' ) }</Button>
					<Button onClick={ () => onNavigate( 1 ) }>{ __( 'Next', 'reservant' ) }</Button>
				</ButtonGroup>
				<h2 className="rv-cal-title" id={ titleId }>
					{ calendarTitle( date, view, weekStartsOn ) }
				</h2>
			</div>
			{ undefined !== filter && <div className="rv-cal-toolbar__group">{ filter }</div> }
		</>
	);
}

/**
 * Turning a repeat an owner describes ("every Tuesday until the end of 2027") into the explicit
 * list of dates it means.
 *
 * **This module knows nothing about time zones, and that is the whole trick.** It deals only in
 * calendar dates as `yyyy-MM-dd` strings, and the dates it returns are handed to `siteToUtc`
 * (`assets/src/shared/time.ts`) one at a time, together with the run's fixed start and end times.
 * That function already resolves a site wall-clock into a UTC instant correctly across a DST
 * boundary, and it is pinned there by its own tests. So "every Tuesday at 21:00" keeps saying 21:00
 * through the March and October changes without a line of DST handling here: a generator that
 * walked UTC INSTANTS forward by 168 hours instead would silently move half a season to 20:00 -
 * a DST boundary is exactly where slot generation breaks, which is why the tests cross one.
 *
 * The counting frame is `Date.UTC` throughout, used purely as a DST-free way to add days: UTC has
 * no transitions, so `+ DAY_MS` is always exactly one calendar day. That is deliberately NOT the
 * site-packed `Date` convention `utcToSite`/`ymd` use elsewhere in the admin - nothing here is an
 * instant, and none of these values may be read with the local getters those helpers rely on.
 *
 * `weekStartsOn` is a PARAMETER rather than a `bootConfig()` read, the same call the calendar's
 * `navigation.tsx` made and for the same reason: this stays a pure function the tests can drive at
 * any week start, and the screen passes the site's `start_of_week` in.
 */

/**
 * The longest run one press may file, mirrored by `OccurrencesAdminController::MAX_BATCH` because
 * the server has to hold the same line against a client that ignores this one. "Every day until
 * 2027" is otherwise about five hundred inserts from a single button, which is a hostage situation
 * rather than a schedule.
 */
export const MAX_RUN = 200;

/**
 * A hard stop on how many CANDIDATE dates are ever considered, not how many are returned. It only
 * matters for rules that skip: "the 31st of every month" yields nothing in five months of twelve,
 * and "the fifth Monday" in most, so a `count` run can legitimately walk many months per date it
 * keeps. Four thousand steps covers over three centuries of monthly candidates, so any rule a
 * person means reaches `MAX_RUN` long before this, and any rule that cannot reach it terminates.
 */
const MAX_STEPS = 4000;

const DAY_MS = 86400000;

export type RepeatUnit = 'days' | 'weeks' | 'monthsByDate' | 'monthsByWeekday';

export type EndMode = 'until' | 'count';

export interface RepeatRule {
	unit: RepeatUnit;
	/** Every N days / weeks / months. Values below 1 are read as 1. */
	interval: number;
	/** `weeks` only: 0 = Sunday .. 6 = Saturday. Empty means "the weekday the run starts on". */
	weekdays: number[];
	/** `monthsByWeekday` only: which one in the month, 1..5, or -1 for the last. */
	nth: number;
	/** `monthsByWeekday` only: 0 = Sunday .. 6 = Saturday. */
	nthWeekday: number;
	endMode: EndMode;
	/** `until` only: `yyyy-MM-dd`, inclusive. */
	until: string;
	/** `count` only: how many dates the run has. */
	count: number;
}

export interface GeneratedRun {
	dates: string[];
	/** True when `MAX_RUN` cut the run short of the end the rule itself asked for. */
	truncated: boolean;
}

export function blankRule(): RepeatRule {
	return {
		unit: 'weeks',
		interval: 1,
		weekdays: [],
		nth: 1,
		nthWeekday: 1,
		endMode: 'until',
		until: '',
		count: 8,
	};
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `yyyy-MM-dd` to its UTC-midnight millisecond, or null for anything this cannot read. */
function dayMs( date: string ): number | null {
	const match = DATE_PATTERN.exec( date );
	if ( null === match ) {
		return null;
	}
	const [ , year, month, day ] = match;
	const ms = Date.UTC( Number( year ), Number( month ) - 1, Number( day ) );
	// `Date.UTC` rolls 2026-02-30 forward to 2026-03-02 rather than refusing it, so the round trip
	// back through `dayString` is what actually rejects a date the calendar does not have.
	return dayString( ms ) === date ? ms : null;
}

function pad( value: number ): string {
	return value < 10 ? `0${ value }` : String( value );
}

/** The inverse of `dayMs`, read through the UTC getters this module's frame is built on. */
function dayString( ms: number ): string {
	const at = new Date( ms );
	return `${ at.getUTCFullYear() }-${ pad( at.getUTCMonth() + 1 ) }-${ pad( at.getUTCDate() ) }`;
}

function weekdayOf( ms: number ): number {
	return new Date( ms ).getUTCDay();
}

function daysInMonth( year: number, month: number ): number {
	// Day zero of the next month is the last day of this one.
	return new Date( Date.UTC( year, month, 0 ) ).getUTCDate();
}

/**
 * The `nth` `weekday` of one month, or null when the month has no such day - a fifth Monday exists
 * in roughly one month of three. Skipping is the ruling everywhere in this module: a rule that
 * cannot be honoured in a given month produces nothing for it rather than being quietly moved to a
 * nearby date the owner did not ask for.
 */
function nthWeekdayMs( year: number, month: number, nth: number, weekday: number ): number | null {
	if ( -1 === nth ) {
		const lastMs = Date.UTC( year, month - 1, daysInMonth( year, month ) );
		return lastMs - ( ( weekdayOf( lastMs ) - weekday + 7 ) % 7 ) * DAY_MS;
	}
	const firstMs = Date.UTC( year, month - 1, 1 );
	const day = 1 + ( ( weekday - weekdayOf( firstMs ) + 7 ) % 7 ) + ( nth - 1 ) * 7;
	return day > daysInMonth( year, month ) ? null : Date.UTC( year, month - 1, day );
}

/** Whole, and never below one - the floor both `interval` and `count` need. */
function atLeastOne( value: number ): number {
	const whole = Math.floor( value );
	return whole > 0 ? whole : 1;
}

/**
 * A rule's candidate for step 0, 1, 2 ... in ascending order, or null for a step the calendar
 * cannot honour (no 31st this month, no fifth Monday). Splitting each unit into its own stepper is
 * what lets `generateDates` hold the floor, the end rule and the ceiling in ONE loop instead of
 * four copies of them - the bug those copies invite is exactly the kind that shows up in one unit
 * and not the others.
 *
 * Every stepper is strictly increasing in `step`, which is what makes an over-the-end candidate a
 * safe place to stop rather than one to skip past.
 */
type Stepper = ( step: number ) => number | null;

function daysStepper( fromMs: number, interval: number ): Stepper {
	return ( step ) => fromMs + step * interval * DAY_MS;
}

/**
 * Several dates per week, walked as one flat sequence: step 0..n-1 are the chosen weekdays of the
 * first week, n..2n-1 the second, and so on. The offsets are counted from the site's own week
 * start and sorted, so "every 2 weeks on Tue and Thu" groups the pair the way that site's calendar
 * draws it and still comes out in date order.
 */
function weeksStepper( fromMs: number, rule: RepeatRule, weekStartsOn: number, interval: number ): Stepper {
	const chosen = 0 === rule.weekdays.length ? [ weekdayOf( fromMs ) ] : rule.weekdays;
	const offsets = [ ...new Set( chosen.map( ( day ) => ( day - weekStartsOn + 7 ) % 7 ) ) ].sort( ( a, b ) => a - b );
	const firstWeekMs = fromMs - ( ( weekdayOf( fromMs ) - weekStartsOn + 7 ) % 7 ) * DAY_MS;

	return ( step ) => {
		const week = Math.floor( step / offsets.length );
		const offset = offsets[ step % offsets.length ] ?? 0;
		return firstWeekMs + week * interval * 7 * DAY_MS + offset * DAY_MS;
	};
}

/** The month `step` intervals on from the one `fromMs` sits in, as a 1-based year and month. */
function monthAt( fromMs: number, interval: number, step: number ): { year: number; month: number } {
	const anchor = new Date( fromMs );
	const absolute = anchor.getUTCMonth() + step * interval;
	return {
		year: anchor.getUTCFullYear() + Math.floor( absolute / 12 ),
		month: ( absolute % 12 ) + 1,
	};
}

function monthlyDateStepper( fromMs: number, interval: number ): Stepper {
	const dayOfMonth = new Date( fromMs ).getUTCDate();

	return ( step ) => {
		const { year, month } = monthAt( fromMs, interval, step );
		// The 31st in February is skipped, never clamped to the 28th - see `nthWeekdayMs`.
		return dayOfMonth > daysInMonth( year, month ) ? null : Date.UTC( year, month - 1, dayOfMonth );
	};
}

function monthlyWeekdayStepper( fromMs: number, rule: RepeatRule, interval: number ): Stepper {
	return ( step ) => {
		const { year, month } = monthAt( fromMs, interval, step );
		return nthWeekdayMs( year, month, rule.nth, rule.nthWeekday );
	};
}

function stepperFor( fromMs: number, rule: RepeatRule, weekStartsOn: number ): Stepper {
	const interval = atLeastOne( rule.interval );

	if ( 'days' === rule.unit ) {
		return daysStepper( fromMs, interval );
	}
	if ( 'weeks' === rule.unit ) {
		return weeksStepper( fromMs, rule, weekStartsOn, interval );
	}
	if ( 'monthsByDate' === rule.unit ) {
		return monthlyDateStepper( fromMs, interval );
	}
	return monthlyWeekdayStepper( fromMs, rule, interval );
}

/**
 * The dates a rule means, starting from `from` and in ascending order.
 *
 * `from` is always the run's floor: a rule never emits a date before it, which matters for the
 * weekly and nth-weekday units where the first period's date can fall earlier in the same week or
 * month. An unreadable `from` (or `until`, in `until` mode) yields an empty run rather than
 * throwing, because the composer regenerates this on every keystroke of a half-typed date.
 */
export function generateDates( from: string, rule: RepeatRule, weekStartsOn: number ): GeneratedRun {
	const fromMs = dayMs( from );
	if ( null === fromMs ) {
		return { dates: [], truncated: false };
	}
	const untilMs = 'until' === rule.endMode ? dayMs( rule.until ) : null;
	if ( 'until' === rule.endMode && null === untilMs ) {
		return { dates: [], truncated: false };
	}

	// One over the ceiling on purpose: overshooting by exactly one is how `truncated` tells "the
	// rule ended at 200" from "the rule wanted more", instead of guessing from the count alone.
	const limit = 'count' === rule.endMode ? Math.min( atLeastOne( rule.count ), MAX_RUN + 1 ) : MAX_RUN + 1;
	const next = stepperFor( fromMs, rule, weekStartsOn );

	const dates: string[] = [];
	let reachedEnd = false;

	for ( let step = 0; step < MAX_STEPS && dates.length < limit; step++ ) {
		const ms = next( step );
		if ( null === ms || ms < fromMs ) {
			continue;
		}
		if ( null !== untilMs && ms > untilMs ) {
			reachedEnd = true;
			break;
		}
		dates.push( dayString( ms ) );
	}

	// `reachedEnd` means the walk stopped at the rule's own end date, so a full 200 there is the
	// whole run rather than a truncated one.
	const truncated = ! reachedEnd && dates.length > MAX_RUN;
	return { dates: truncated ? dates.slice( 0, MAX_RUN ) : dates, truncated };
}

/**
 * The hand-picked list ("12 Sep, 18 Sep and 1 Oct") in the same shape a rule produces: sorted,
 * de-duplicated, and with anything unreadable dropped. `yyyy-MM-dd` sorts lexically in date order,
 * which is why no parsing is needed to put it in order.
 */
export function normalizeDates( dates: string[] ): string[] {
	const kept = dates.filter( ( date ) => null !== dayMs( date ) );
	return [ ...new Set( kept ) ].sort().slice( 0, MAX_RUN );
}

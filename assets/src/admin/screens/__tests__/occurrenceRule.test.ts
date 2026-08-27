import { siteToUtc } from '../../../shared';
import { MAX_RUN, blankRule, generateDates, normalizeDates } from '../events/occurrenceRule';
import type { RepeatRule } from '../events/occurrenceRule';

/**
 * The repeat generator behind "Add occurrences": every rule the drawer offers, the two end rules,
 * the ceiling, and the one property the whole design rests on - that the generator never touches a
 * time zone, so pairing its dates with `siteToUtc` keeps a wall clock fixed across a DST change.
 *
 * Week starts are passed explicitly rather than read off a bootstrap, the way `navigation.tsx`'s
 * suite drives its own week maths, so both site settings are exercised rather than whichever one
 * this machine happens to have.
 */

const MONDAY = 1;
const SUNDAY = 0;

function rule( patch: Partial< RepeatRule > ): RepeatRule {
	return { ...blankRule(), ...patch };
}

describe( 'generateDates - every N days', () => {
	it( 'walks from the start date inclusive, in steps of the interval', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'days', interval: 3, until: '2026-09-15' } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-01', '2026-09-04', '2026-09-07', '2026-09-10', '2026-09-13' ] );
		expect( run.truncated ).toBe( false );
	} );

	it( 'treats "until" as inclusive', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'days', interval: 7, until: '2026-09-15' } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-01', '2026-09-08', '2026-09-15' ] );
	} );

	it( 'reads an interval below 1 as 1 rather than looping forever', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'days', interval: 0, endMode: 'count', count: 3 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-01', '2026-09-02', '2026-09-03' ] );
	} );
} );

describe( 'generateDates - every N weeks on chosen weekdays', () => {
	it( 'answers the owner\'s own example: every Tuesday until the end of 2027', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'weeks', weekdays: [ 2 ], until: '2027-12-31' } ), MONDAY );

		expect( run.dates ).toHaveLength( 70 );
		expect( run.dates[ 0 ] ).toBe( '2026-09-01' );
		expect( run.dates[ 69 ] ).toBe( '2027-12-28' );
		// Seventy dates is a real season and must not be mistaken for a run that hit the ceiling.
		expect( run.truncated ).toBe( false );
	} );

	it( 'falls back to the weekday the run starts on when none are ticked', () => {
		const run = generateDates( '2026-09-03', rule( { unit: 'weeks', weekdays: [], endMode: 'count', count: 3 } ), MONDAY );

		// 2026-09-03 is a Thursday.
		expect( run.dates ).toEqual( [ '2026-09-03', '2026-09-10', '2026-09-17' ] );
	} );

	it( 'never emits a date before the run starts, even one in the same week', () => {
		// Tuesday of this week is 2026-09-01, which is behind the 3rd and must not appear.
		const run = generateDates( '2026-09-03', rule( { unit: 'weeks', weekdays: [ 2, 4 ], endMode: 'count', count: 3 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-03', '2026-09-08', '2026-09-10' ] );
	} );

	it( 'orders several weekdays chronologically within each week', () => {
		const run = generateDates( '2026-09-07', rule( { unit: 'weeks', weekdays: [ 5, 1, 3 ], endMode: 'count', count: 6 } ), MONDAY );

		expect( run.dates ).toEqual( [
			'2026-09-07',
			'2026-09-09',
			'2026-09-11',
			'2026-09-14',
			'2026-09-16',
			'2026-09-18',
		] );
	} );

	it( 'groups a fortnightly run by the site\'s own week start, so the setting changes the answer', () => {
		// 2026-09-06 is a Sunday. With weeks starting Monday it closes the week its Monday opened,
		// so the pair Sun+Mon straddles two different fortnights; with weeks starting Sunday the
		// same pair sits together at the head of one.
		const fortnight = rule( { unit: 'weeks', interval: 2, weekdays: [ SUNDAY, MONDAY ], endMode: 'count', count: 4 } );

		expect( generateDates( '2026-09-06', fortnight, MONDAY ).dates ).toEqual( [
			'2026-09-06',
			'2026-09-14',
			'2026-09-20',
			'2026-09-28',
		] );
		expect( generateDates( '2026-09-06', fortnight, SUNDAY ).dates ).toEqual( [
			'2026-09-06',
			'2026-09-07',
			'2026-09-20',
			'2026-09-21',
		] );
	} );
} );

describe( 'generateDates - monthly on the same date', () => {
	it( 'skips months that have no such day instead of clamping to the month end', () => {
		const run = generateDates( '2026-01-31', rule( { unit: 'monthsByDate', until: '2026-12-31' } ), MONDAY );

		// February, April, June, September and November are absent, not moved to the 28th or 30th:
		// a class the owner set for the 31st does not silently acquire a February occurrence.
		expect( run.dates ).toEqual( [
			'2026-01-31',
			'2026-03-31',
			'2026-05-31',
			'2026-07-31',
			'2026-08-31',
			'2026-10-31',
			'2026-12-31',
		] );
	} );

	it( 'carries the interval across a year boundary', () => {
		const run = generateDates( '2026-11-15', rule( { unit: 'monthsByDate', interval: 3, endMode: 'count', count: 3 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-11-15', '2027-02-15', '2027-05-15' ] );
	} );
} );

describe( 'generateDates - monthly on the nth weekday', () => {
	it( 'finds the first Monday of each month', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'monthsByWeekday', nth: 1, nthWeekday: 1, endMode: 'count', count: 4 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-07', '2026-10-05', '2026-11-02', '2026-12-07' ] );
	} );

	it( 'reads nth -1 as the last one in the month', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'monthsByWeekday', nth: -1, nthWeekday: 5, endMode: 'count', count: 4 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-09-25', '2026-10-30', '2026-11-27', '2026-12-25' ] );
	} );

	it( 'skips months with no fifth Monday rather than borrowing one from the next', () => {
		const run = generateDates( '2026-09-01', rule( { unit: 'monthsByWeekday', nth: 5, nthWeekday: 1, until: '2026-12-31' } ), MONDAY );

		// Only November 2026 has five Mondays in that stretch.
		expect( run.dates ).toEqual( [ '2026-11-30' ] );
	} );

	it( 'skips a first period whose date already passed', () => {
		// The last Friday of September 2026 is the 25th, behind a run starting on the 28th.
		const run = generateDates( '2026-09-28', rule( { unit: 'monthsByWeekday', nth: -1, nthWeekday: 5, endMode: 'count', count: 2 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-10-30', '2026-11-27' ] );
	} );
} );

describe( 'generateDates - the ceiling', () => {
	it( 'stops at MAX_RUN and says so when the rule wanted more', () => {
		const run = generateDates( '2026-01-01', rule( { unit: 'days', endMode: 'count', count: 1000 } ), MONDAY );

		expect( run.dates ).toHaveLength( MAX_RUN );
		expect( run.truncated ).toBe( true );
	} );

	it( 'does not flag a run that ends on exactly MAX_RUN', () => {
		const byCount = generateDates( '2026-01-01', rule( { unit: 'days', endMode: 'count', count: MAX_RUN } ), MONDAY );
		// 2026-07-19 is the 200th day of the year counting the 1st.
		const byDate = generateDates( '2026-01-01', rule( { unit: 'days', until: '2026-07-19' } ), MONDAY );

		expect( byCount.dates ).toHaveLength( MAX_RUN );
		expect( byCount.truncated ).toBe( false );
		expect( byDate.dates ).toHaveLength( MAX_RUN );
		expect( byDate.truncated ).toBe( false );
	} );

	it( 'flags the very next day past the ceiling', () => {
		const run = generateDates( '2026-01-01', rule( { unit: 'days', until: '2026-07-20' } ), MONDAY );

		expect( run.dates ).toHaveLength( MAX_RUN );
		expect( run.truncated ).toBe( true );
	} );
} );

describe( 'generateDates - input this cannot read', () => {
	it.each( [ '', '2026-9-1', 'tomorrow', '2026-02-30' ] )( 'answers an empty run for %p', ( from ) => {
		expect( generateDates( from, rule( { unit: 'days', until: '2026-12-31' } ), MONDAY ) ).toEqual( {
			dates: [],
			truncated: false,
		} );
	} );

	it( 'answers an empty run when the end date is unreadable', () => {
		expect( generateDates( '2026-09-01', rule( { unit: 'days', until: 'later' } ), MONDAY ).dates ).toEqual( [] );
	} );

	it( 'answers an empty run when the end date is behind the start', () => {
		expect( generateDates( '2026-09-01', rule( { unit: 'days', until: '2026-08-01' } ), MONDAY ).dates ).toEqual( [] );
	} );
} );

describe( 'the DST property the whole design rests on', () => {
	it( 'keeps the site wall clock fixed across a spring-forward, moving the UTC instant instead', () => {
		// Europe/Athens moves from +02:00 to +03:00 on 2027-03-28, mid-run.
		const run = generateDates( '2027-03-23', rule( { unit: 'weeks', weekdays: [ 2 ], endMode: 'count', count: 3 } ), MONDAY );
		expect( run.dates ).toEqual( [ '2027-03-23', '2027-03-30', '2027-04-06' ] );

		const wire = run.dates.map( ( date ) => siteToUtc( date, '21:00', 'Europe/Athens' ) );

		// Every date still reads 21:00 in Athens. The UTC hour is what absorbs the change, which is
		// the exact inverse of what a generator walking UTC instants by 168 hours would produce -
		// that one keeps 19:00Z and quietly moves the last two occurrences to 22:00 local.
		expect( wire ).toEqual( [ '2027-03-23 19:00:00', '2027-03-30 18:00:00', '2027-04-06 18:00:00' ] );
	} );

	it( 'keeps the wall clock fixed across a fall-back too', () => {
		// Athens returns to +02:00 on 2026-10-25.
		const run = generateDates( '2026-10-20', rule( { unit: 'weeks', weekdays: [ 2 ], endMode: 'count', count: 2 } ), MONDAY );

		expect( run.dates ).toEqual( [ '2026-10-20', '2026-10-27' ] );
		expect( run.dates.map( ( date ) => siteToUtc( date, '09:30', 'Europe/Athens' ) ) ).toEqual( [
			'2026-10-20 06:30:00',
			'2026-10-27 07:30:00',
		] );
	} );
} );

describe( 'normalizeDates', () => {
	it( 'sorts, de-duplicates and drops what it cannot read', () => {
		expect( normalizeDates( [ '2026-10-01', '2026-09-12', '2026-10-01', 'nonsense', '', '2026-09-18' ] ) ).toEqual( [
			'2026-09-12',
			'2026-09-18',
			'2026-10-01',
		] );
	} );

	it( 'holds the same ceiling the rules do', () => {
		const many = Array.from( { length: 260 }, ( _unused, index ) => `2026-01-01`.replace( '01-01', `01-${ String( ( index % 28 ) + 1 ).padStart( 2, '0' ) }` ) );

		expect( normalizeDates( many ).length ).toBeLessThanOrEqual( MAX_RUN );
	} );
} );

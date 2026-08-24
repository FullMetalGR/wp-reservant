import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { WeekStart } from '../../boot';
import { calendarTitle, rangeFor } from '../navigation';
import { localizerFor, ReservantCalendar } from '../ReservantCalendar';

/**
 * The one property this whole feature hangs on: the columns the grid renders, the `{from, to}`
 * window that gets FETCHED, and the title that names the range on screen must all read the week
 * start off the same bootstrap field and agree - for any value of the option. A title or a fetch
 * window that disagrees with the rendered columns is a worse bug than the hardcoded-Sunday one
 * this replaced, which is why this suite holds all three together per value instead of testing
 * each in its own file against its own assumption.
 *
 * The site under test is Europe/Athens, whose real stored option is Monday (1); Sunday (0) is the
 * contrast value because it is also what date-fns's pinned enUS default silently answers - the
 * exact leak that produced the original defect - so a regression to the bare default fails the
 * `1` case here by name.
 */

function prime( startOfWeek: WeekStart ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		startOfWeek,
	};
}

beforeAll( () => {
	window.scrollTo = jest.fn();
} );

// Wednesday 2026-08-26; 2026-08-23 is a Sunday. Under a Monday start its week is 24-30, under a
// Sunday start 23-29 - far enough apart that a wrong source for any one surface cannot pass.
const wednesday = new Date( 2026, 7, 26 );

/** The week-column headers as react-big-calendar prints them (`dayFormat`, `dd eee`). */
function headerTexts(): string[] {
	const headers = document.querySelectorAll( '.rbc-time-header-content .rbc-header' );
	return Array.from( headers ).map( ( header ) => header.textContent ?? '' );
}

describe.each( [
	{ startOfWeek: 1 as const, first: '24 Mon', last: '30 Sun', from: '2026-08-24', to: '2026-08-31', title: '24 - 30 August 2026' },
	{ startOfWeek: 0 as const, first: '23 Sun', last: '29 Sat', from: '2026-08-23', to: '2026-08-30', title: '23 - 29 August 2026' },
] )( 'with start_of_week $startOfWeek', ( { startOfWeek, first, last, from, to, title } ) => {
	it( 'lays the grid columns out from that day - and the fetch window and the title say the same week', () => {
		prime( startOfWeek );
		const { unmount } = render(
			<ReservantCalendar events={ [] } view="week" date={ wednesday } staffFilter="all" readOnly />
		);

		// The rendered columns: seven, opening and closing on the configured boundary.
		const headers = headerTexts();
		expect( headers ).toHaveLength( 7 );
		expect( headers[ 0 ] ).toBe( first );
		expect( headers[ 6 ] ).toBe( last );

		// The window the screen would fetch for this view covers exactly those columns.
		expect( rangeFor( wednesday, 'week', startOfWeek ) ).toEqual( { from, to } );

		// And the toolbar names the same seven days.
		expect( calendarTitle( wednesday, 'week', startOfWeek ) ).toBe( title );

		unmount();
	} );

	it( 'derives the localizer first-of-week from the option, not from the date-fns default', () => {
		expect( localizerFor( startOfWeek ).startOfWeek( 'en-US' ) ).toBe( startOfWeek );
	} );
} );

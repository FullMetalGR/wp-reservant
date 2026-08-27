import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { CalendarNav, calendarTitle, rangeFor } from '../navigation';

function noop(): void {}

// `CalendarNav` reads `startOfWeek` off the bootstrap (the same field the owning screen feeds
// `rangeFor`), so the render tests prime it - explicitly, because the whole point of the option
// is that no week boundary here may be inherited from a library default. The site under test is
// Europe/Athens with a Monday start, which is also what WordPress ships as the option's default.
beforeAll( () => {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		startOfWeek: 1,
	};
} );

describe( 'calendarTitle', () => {
	// 2026-08-23 is a Sunday, so 24-30 is a real Monday-to-Sunday week. The titles here were
	// originally pinned to Sunday-start weeks (`23 - 29 August 2026`), but that never described
	// a choice anyone made: it was date-fns's enUS default leaking through a bare
	// `startOfWeek()`. The week start is now the site's own `start_of_week` option, passed
	// explicitly, so the pinned weeks are Monday-start - the option value the site under test
	// actually stores - and the old Sunday numbers survive below under an explicit 0.
	it( 'names an ordinary week as one range, saying the month and year once', () => {
		expect( calendarTitle( new Date( 2026, 7, 26 ), 'week', 1 ) ).toBe( '24 - 30 August 2026' );
	} );

	it( 'names both months across a month-spanning week', () => {
		expect( calendarTitle( new Date( 2026, 8, 2 ), 'week', 1 ) ).toBe( '31 August - 6 September 2026' );
	} );

	it( 'names both years across a year-spanning week', () => {
		expect( calendarTitle( new Date( 2026, 11, 29 ), 'week', 1 ) ).toBe( '28 December 2026 - 3 January 2027' );
	} );

	it( 'names the weekday and the full date in day view - nothing else on that screen does', () => {
		expect( calendarTitle( new Date( 2026, 7, 24 ), 'day', 1 ) ).toBe( 'Monday, 24 August 2026' );
	} );

	it( 'answers for the date itself when the date IS the week boundary', () => {
		expect( calendarTitle( new Date( 2026, 7, 24 ), 'week', 1 ) ).toBe( '24 - 30 August 2026' );
		expect( calendarTitle( new Date( 2026, 7, 30 ), 'week', 1 ) ).toBe( '24 - 30 August 2026' );
	} );

	it( 'honours the option, not a default: the same Wednesday sits in three different weeks', () => {
		const wednesday = new Date( 2026, 7, 26 );
		expect( calendarTitle( wednesday, 'week', 0 ) ).toBe( '23 - 29 August 2026' );
		expect( calendarTitle( wednesday, 'week', 1 ) ).toBe( '24 - 30 August 2026' );
		expect( calendarTitle( wednesday, 'week', 6 ) ).toBe( '22 - 28 August 2026' );
	} );

	it( 'moves week MEMBERSHIP with the option, not just the labels: a Sunday belongs to the week behind it under a Monday start', () => {
		const sunday = new Date( 2026, 7, 23 );
		expect( calendarTitle( sunday, 'week', 0 ) ).toBe( '23 - 29 August 2026' );
		expect( calendarTitle( sunday, 'week', 1 ) ).toBe( '17 - 23 August 2026' );
	} );
} );

describe( 'rangeFor', () => {
	it( 'fetches the week the option defines, `to` exclusive', () => {
		const wednesday = new Date( 2026, 7, 26 );
		expect( rangeFor( wednesday, 'week', 1 ) ).toEqual( { from: '2026-08-24', to: '2026-08-31' } );
		expect( rangeFor( wednesday, 'week', 0 ) ).toEqual( { from: '2026-08-23', to: '2026-08-30' } );
	} );

	it( 'opens its week on the same day calendarTitle names first, so the title cannot disagree with the fetch - for either week start', () => {
		const date = new Date( 2026, 7, 26 );
		for ( const weekStartsOn of [ 0, 1 ] as const ) {
			const { from } = rangeFor( date, 'week', weekStartsOn );
			expect( new Date( `${ from }T00:00:00` ).getDay() ).toBe( weekStartsOn );
			expect( calendarTitle( date, 'week', weekStartsOn ) ).toMatch(
				new RegExp( `^${ Number( from.slice( 8 ) ) } ` )
			);
		}
	} );

	it( 'leaves day view alone - a single day has no week boundary for the option to move', () => {
		const date = new Date( 2026, 7, 26 );
		expect( rangeFor( date, 'day', 1 ) ).toEqual( rangeFor( date, 'day', 0 ) );
		expect( rangeFor( date, 'day', 1 ) ).toEqual( { from: '2026-08-26', to: '2026-08-27' } );
	} );
} );

describe( 'CalendarNav', () => {
	function renderNav( extra: { filter?: React.ReactNode } = {} ) {
		return render(
			<CalendarNav
				view="week"
				date={ new Date( 2026, 7, 26 ) }
				titleId="cal-title"
				onChangeView={ noop }
				onNavigate={ noop }
				onToday={ noop }
				{ ...extra }
			/>
		);
	}

	it( 'renders the title as a heading carrying the id the screen labels its region by, for the week the bootstrap week start defines', () => {
		renderNav();
		const heading = screen.getByRole( 'heading', { name: '24 - 30 August 2026' } );
		expect( heading ).toHaveAttribute( 'id', 'cal-title' );
	} );

	it( 'keeps aria-pressed on the view toggle - the choice must survive without the fill', () => {
		renderNav();
		expect( screen.getByRole( 'button', { name: 'Week' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByRole( 'button', { name: 'Day' } ) ).toHaveAttribute( 'aria-pressed', 'false' );
	} );

	it( 'renders the owning screen\'s filter in a group of its own, apart from the navigation', () => {
		// The t08 toolbar split: view toggle, date nav and title together on one side, the
		// slotted filter alone on the other. Sharing a group with the Week toggle is the exact
		// arrangement the prototype replaced, so the test holds the separation, not just presence.
		renderNav( { filter: <span data-testid="the-filter" /> } );
		const filterGroup = screen.getByTestId( 'the-filter' ).parentElement;
		expect( filterGroup ).toHaveClass( 'rv-cal-toolbar__group' );
		expect( filterGroup ).not.toContainElement( screen.getByRole( 'button', { name: 'Week' } ) );
		expect( filterGroup ).not.toContainElement( screen.getByRole( 'button', { name: 'Today' } ) );
	} );

	it( 'stands complete without a filter - MyCalendarScreen has none to slot in', () => {
		renderNav();
		expect( screen.getByRole( 'button', { name: 'Previous' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Today' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Next' } ) ).toBeInTheDocument();
	} );
} );

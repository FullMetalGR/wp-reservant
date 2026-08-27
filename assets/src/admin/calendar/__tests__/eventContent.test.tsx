import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { EventContent } from '../ReservantCalendar';
import type { CalEvent } from '../adapter';

// The event body renders its time range in the site's `time_format` (through `siteFormats()`),
// so the bootstrap must exist. A 24-hour site here - `G:i`, PHP's unpadded hour, so `8:50` not
// `08:50`; gridFormats.test.tsx is the suite that varies the format and holds this body against
// the grid's own strings for each value.
beforeAll( () => {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'UTC',
		granularityMin: 5,
		startOfWeek: 1,
		dateFormat: 'F j, Y',
		timeFormat: 'G:i',
	};
} );

function event( overrides: Partial< CalEvent > = {} ): CalEvent {
	return {
		id: 'uuid-1:0',
		kind: 'booking',
		title: 'Jane Doe - Haircut',
		start: new Date( 2026, 7, 24, 8, 50 ),
		end: new Date( 2026, 7, 24, 10, 10 ),
		resourceId: 5,
		status: 'confirmed',
		...overrides,
	};
}

describe( 'EventContent', () => {
	it( 'puts the title on the first line and the time range under it', () => {
		render( <EventContent event={ event() } /> );
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toHaveClass( 'rv-cal-event__title' );
		expect( screen.getByText( '8:50 - 10:10' ) ).toHaveClass( 'rv-cal-event__time' );
	} );

	it( 'writes afternoon times on the 24-hour clock this site chose - no meridiem it did not ask for', () => {
		render(
			<EventContent
				event={ event( { start: new Date( 2026, 7, 24, 13, 5 ), end: new Date( 2026, 7, 24, 14, 0 ) } ) }
			/>
		);
		expect( screen.getByText( '13:05 - 14:00' ) ).toBeInTheDocument();
	} );

	// The cutoff below is geometry against `$hour-height`, not preference - see
	// `TIME_RANGE_MIN_MINUTES`. What these two pin is the OUTCOME: a block too short for two
	// lines omits its time line whole instead of clipping it mid-glyph, and the shortest block
	// with room for both still gets both.
	it( 'keeps the title alone on a block too short to hold a second line', () => {
		render(
			<EventContent
				event={ event( { start: new Date( 2026, 7, 24, 9, 0 ), end: new Date( 2026, 7, 24, 9, 30 ) } ) }
			/>
		);
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		expect( screen.queryByText( '9:00 - 9:30' ) ).not.toBeInTheDocument();
	} );

	it( 'still shows the range at exactly the cutoff duration', () => {
		render(
			<EventContent
				event={ event( { start: new Date( 2026, 7, 24, 9, 0 ), end: new Date( 2026, 7, 24, 9, 45 ) } ) }
			/>
		);
		expect( screen.getByText( '9:00 - 9:45' ) ).toBeInTheDocument();
	} );

	it( 'keeps the Pending badge on an awaiting-approval booking, on the title line', () => {
		render( <EventContent event={ event( { status: 'awaiting_approval' } ) } /> );
		expect( screen.getByText( 'Pending' ) ).toHaveClass( 'rv-cal-event__badge' );
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
	} );

	it( 'shows no badge for any other status', () => {
		render( <EventContent event={ event() } /> );
		expect( screen.queryByText( 'Pending' ) ).not.toBeInTheDocument();
	} );
} );

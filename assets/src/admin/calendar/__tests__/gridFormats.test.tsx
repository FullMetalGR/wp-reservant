import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { EventContent, gridFormatsFor, ReservantCalendar } from '../ReservantCalendar';
import { siteFormats } from '../../boot';
import type { CalEvent } from '../adapter';

// The grid reads `granularityMin`, `startOfWeek` and (through `siteFormats()`) `timeFormat` off
// the bootstrap; the rest of the shape is the same partial `screenSmoke.test.tsx` primes - only
// what `bootConfig()`'s callers on this path actually touch. The week start is explicit even
// though this file only renders day view: what week it is must never be inherited from a default
// anywhere (weekStart.test.tsx is the suite that varies it). The time format is varied HERE, per
// case, because one value cannot tell "follows the option" apart from "hardcodes the clock that
// happens to match" - the state this grid shipped in (a fixed `H:mm`).
function prime( timeFormat: string ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [],
		currency: 'EUR',
		timezone: 'UTC',
		granularityMin: 5,
		startOfWeek: 1,
		dateFormat: 'F j, Y',
		timeFormat,
	};
}

beforeAll( () => {
	window.scrollTo = jest.fn();
} );

const range = { start: new Date( 2026, 7, 24, 8, 50 ), end: new Date( 2026, 7, 24, 14, 30 ) };

function eventFor( r: { start: Date; end: Date } ): CalEvent {
	return {
		id: 'uuid-1:0',
		kind: 'booking',
		title: 'Jane Doe - Haircut',
		start: r.start,
		end: r.end,
		resourceId: 5,
		status: 'confirmed',
	};
}

describe( 'gridFormatsFor', () => {
	// One clock per screen, whatever the owner picked: gutter, drag box, tooltip prefix and the
	// event block must all be the same rendering of `time_format`, or an afternoon drag-selection
	// reads `2:00 PM` next to an event block reading `14:30`. Two stored formats, so following
	// the option is proven rather than the matching hardcode.
	// PHP `H` is the ZERO-PADDED 24-hour hour, so `H:i` faithfully reads `08:50` - the padding is
	// the owner's choice arriving intact, not a formatting accident (`G:i` is the unpadded one).
	it.each( [
		[ 'H:i', '08:50 - 14:30' ],
		[ 'g:i a', '8:50 am - 2:30 pm' ],
	] )( 'spells every grid range from the site time_format %s, plain-hyphened, matching the event block', ( timeFormat, expected ) => {
		prime( timeFormat );
		const formats = gridFormatsFor( siteFormats().time );

		expect( formats.selectRangeFormat?.( range ) ).toBe( expected );
		expect( formats.eventTimeRangeFormat?.( range ) ).toBe( expected );

		// The same instant through the event block's own renderer - the consistency property is
		// between the grid's strings and this one, not among the grid's strings alone.
		render( <EventContent event={ eventFor( range ) } /> );
		expect( screen.getByText( expected ) ).toBeInTheDocument();
	} );

	it.each( [
		[ 'H:i', '08:50 - ', ' - 14:30' ],
		[ 'g:i a', '8:50 am - ', ' - 2:30 pm' ],
	] )( 'keeps the library\'s clipped-event shapes in %s: a trailing separator when the event runs past the day, a leading one when it began before it', ( timeFormat, startForm, endForm ) => {
		prime( timeFormat );
		const formats = gridFormatsFor( siteFormats().time );
		expect( formats.eventTimeRangeStartFormat?.( range ) ).toBe( startForm );
		expect( formats.eventTimeRangeEndFormat?.( range ) ).toBe( endForm );
	} );
} );

describe( 'the time gutter', () => {
	// An afternoon hour is the telling one: `13:00` exists only on a 24-hour clock, `1:00 pm`
	// only on a 12-hour one.
	it.each( [
		[ 'H:i', '13:00', /\b(am|pm|AM|PM)\b/ ],
		[ 'g:i a', '1:00 pm', /\b13:00\b/ ],
	] )( 'labels hours in the site time_format %s', ( timeFormat, present, absentPattern ) => {
		prime( timeFormat );
		const { unmount } = render(
			<ReservantCalendar
				events={ [] }
				view="day"
				date={ new Date( 2026, 7, 24 ) }
				staffFilter="all"
				readOnly
			/>
		);

		expect( screen.getByText( present ) ).toBeInTheDocument();
		expect( screen.queryByText( absentPattern ) ).not.toBeInTheDocument();
		unmount();
	} );
} );

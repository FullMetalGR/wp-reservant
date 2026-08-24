import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { format } from 'date-fns';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { BookingDetail, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { BookingDrawer } from '../BookingDrawer';
import { BookingsScreen } from '../BookingsScreen';
import { ManualBookingDrawer } from '../ManualBookingDrawer';

/**
 * The site's `date_format`/`time_format` on the Bookings surfaces. The "When" column and the
 * drawer's item table used to render `toLocaleString()` - the READER's browser locale, seconds
 * and all - so these tests hold both surfaces to the format the OWNER stored, across two
 * different stored values per option: a single value cannot tell "reads the option" apart from
 * "hardcodes the output that happens to match".
 *
 * The instants are UTC on the wire and Europe/Athens on screen (summer, so UTC+3): the expected
 * strings below assert the timezone conversion and the formatting in one reading.
 */

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

function prime( dateFormat: string, timeFormat: string ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [ 'reservant_manage_bookings' ],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		startOfWeek: 1,
		dateFormat,
		timeFormat,
	};
}

function renderWithClient( ui: ReactElement ) {
	const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ queryClient }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
}

function bookingDetail(): BookingDetail {
	return {
		uuid: 'uuid-1',
		status: 'confirmed',
		hold_class: null,
		hold_expires_at: null,
		customer_name: 'Jane Doe',
		total_minor: 5000,
		currency: 'EUR',
		payment_mode: 'onsite',
		requires_approval: false,
		created_at: '2026-08-06 10:00:00',
		updated_at: '2026-08-06 10:00:00',
		// One trail entry at an instant no item shares, so its rendering is findable on its own.
		// The wire shape is `AuditLog`'s own: `gmdate('Y-m-d H:i:s')`, UTC, seconds and all.
		audit: [ { id: 1, actor: 'admin', action: 'created', payload: {}, created_at: '2026-08-06 07:15:00' } ],
		items: [
			{
				id: 1,
				sort: 0,
				service_id: 1,
				service_name: 'Haircut',
				resource_id: 1,
				resource_name: 'Alex',
				occurrence_id: null,
				start_utc: '2026-08-10 09:00:00',
				end_utc: '2026-08-10 09:30:00',
				block_start_utc: '2026-08-10 09:00:00',
				block_end_utc: '2026-08-10 09:30:00',
				processing_ends_utc: null,
				seats: 1,
				seat_claim: null,
				price_minor: 5000,
			},
		],
	};
}

/** Every route these screens touch. The detail route must be matched before the list prefix. */
function respond( path: string ): Promise< unknown > {
	if ( path.startsWith( '/admin/bookings/uuid-1' ) ) {
		return Promise.resolve( bookingDetail() );
	}
	if ( path.startsWith( '/admin/bookings' ) ) {
		return Promise.resolve( { total: 1, bookings: [ bookingDetail() ] } );
	}
	if ( path.startsWith( '/admin/resources' ) ) {
		return Promise.resolve( { resources: [] } );
	}
	if ( path.startsWith( '/admin/services' ) ) {
		return Promise.resolve( { services: [] } );
	}
	if ( path.startsWith( '/admin/availability' ) ) {
		return Promise.resolve( { granularity_min: 5, starts: [] } );
	}
	return Promise.reject( new Error( `unexpected path: ${ path }` ) );
}

beforeEach( () => {
	mockedApiFetch.mockReset();
	mockedApiFetch.mockImplementation( respond );
} );

describe( 'the Bookings list "When" column', () => {
	it.each( [
		[ 'd/m/Y', 'H:i', '10/08/2026 12:00' ],
		[ 'F j, Y', 'g:i a', 'August 10, 2026 12:00 pm' ],
	] )( 'renders the booking start as %s %s says, in the SITE timezone, without seconds', async ( dateFormat, timeFormat, expected ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <BookingsScreen /> );

		expect( await screen.findByText( expected ) ).toBeInTheDocument();
	} );
} );

describe( 'the booking drawer item table', () => {
	it.each( [
		[ 'd/m/Y', 'H:i', '10/08/2026 12:00', '10/08/2026 12:30' ],
		[ 'F j, Y', 'g:i a', 'August 10, 2026 12:00 pm', 'August 10, 2026 12:30 pm' ],
	] )( 'renders Start and End as %s %s says - the same spelling the list gives the same instant', async ( dateFormat, timeFormat, start, end ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <BookingDrawer uuid="uuid-1" onClose={ () => undefined } /> );

		expect( await screen.findByText( start ) ).toBeInTheDocument();
		expect( screen.getByText( end ) ).toBeInTheDocument();
	} );
} );

describe( 'the Bookings From/To filters', () => {
	it( 'starts unbounded (no from/to on the wire) and narrows to the day picked in the DateField', async () => {
		prime( 'd/m/Y', 'H:i' );
		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		const listCalls = (): string[] =>
			mockedApiFetch.mock.calls
				.map( ( [ path ] ) => String( path ) )
				.filter( ( path ) => path.startsWith( '/admin/bookings' ) );

		// Empty means UNBOUNDED: nothing may have put a from= on the wire yet.
		expect( listCalls().some( ( path ) => path.includes( 'from=' ) ) ).toBe( false );

		// The From control is the popover picker now, not a native input - open it and pick the
		// 15th of the current month (mid-grid, never duplicated by an adjacent-month cell).
		fireEvent.click( screen.getByLabelText( 'From' ) );
		fireEvent.click( screen.getByText( '15' ) );

		const expected = `from=${ format( new Date(), 'yyyy-MM' ) }-15`;
		await waitFor( () => {
			expect( listCalls().some( ( path ) => path.includes( expected ) ) ).toBe( true );
		} );
	} );
} );

describe( 'the manual booking drawer date', () => {
	it( 'is the DateField, rendering the site date_format over a yyyy-MM-dd value', async () => {
		prime( 'd/m/Y', 'H:i' );
		renderWithClient( <ManualBookingDrawer onClose={ () => undefined } initialDate="2026-12-24" /> );
		await screen.findByLabelText( 'Customer name' );

		const trigger = screen.getByLabelText( 'Date' );
		// The popover picker, not a native input: the site format on the face, the machine value
		// on the DOM.
		expect( trigger ).toHaveAttribute( 'aria-haspopup', 'dialog' );
		expect( trigger ).toHaveTextContent( '24/12/2026' );
		expect( trigger ).toHaveValue( '2026-12-24' );
	} );

	it( 'lands a cleared date back on a real day - this drawer cannot mean anything by "no date"', async () => {
		prime( 'd/m/Y', 'H:i' );
		// A date no test run's "today" can ever be, so the "moved off it" assertion below can
		// never accidentally hold true by the calendar.
		renderWithClient( <ManualBookingDrawer onClose={ () => undefined } initialDate="1999-01-04" /> );
		await screen.findByLabelText( 'Customer name' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Clear' } ) );

		// Not empty, and not the cleared date either: the field falls back to the site's today.
		const value = ( screen.getByLabelText( 'Date' ) as HTMLButtonElement ).value;
		expect( value ).toMatch( /^\d{4}-\d{2}-\d{2}$/ );
		expect( value ).not.toBe( '1999-01-04' );
	} );
} );

describe( 'the booking drawer audit trail', () => {
	it.each( [
		[ 'd/m/Y', 'H:i', '06/08/2026 10:15' ],
		[ 'F j, Y', 'g:i a', 'August 6, 2026 10:15 am' ],
	] )( 'renders created_at as %s %s says, not as the raw wire string', async ( dateFormat, timeFormat, expected ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <BookingDrawer uuid="uuid-1" onClose={ () => undefined } /> );

		// The entry's timestamp goes through the same seam as the Start/End cells: site formats,
		// site timezone (07:15 UTC is 10:15 in Athens that August), no seconds.
		expect( await screen.findByText( expected ) ).toBeInTheDocument();
		expect( screen.queryByText( '2026-08-06 07:15:00' ) ).not.toBeInTheDocument();
	} );
} );

describe( 'the manual booking drawer slot buttons', () => {
	/** The one appointment service the drawer's default-segment effect will land on. */
	function serviceFixture(): Service {
		return {
			id: 1,
			name: 'Haircut',
			description: '',
			type: 'appointment',
			duration_min: 30,
			processing_time_min: 0,
			buffer_before_min: 0,
			buffer_after_min: 0,
			capacity: 1,
			seat_map_id: null,
			price_minor: 2500,
			currency: 'EUR',
			payment_mode: 'onsite',
			requires_approval: false,
			approval_hold_hours: 48,
			on_approval_timeout: 'expire',
			cancel_window_hours: 24,
			reschedule_window_hours: 24,
			lead_time_min: 0,
			horizon_days: 60,
			wc_product_id: null,
			status: 'active',
			created_at: '2026-01-01 00:00:00',
			updated_at: '2026-01-01 00:00:00',
		};
	}

	beforeEach( () => {
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( String( path ).startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture() ] } );
			}
			if ( String( path ).startsWith( '/admin/availability' ) ) {
				// The exact wire pair `AvailabilityAdminController` answers with: `utc` in the
				// MySQL shape, `local` already converted to the site zone by the SERVER.
				return Promise.resolve( {
					granularity_min: 5,
					starts: [ { utc: '2026-08-10 09:00:00', local: '2026-08-10T12:00:00+03:00' } ],
				} );
			}
			return respond( String( path ) );
		} );
	} );

	it.each( [
		[ 'd/m/Y', 'H:i', '12:00' ],
		[ 'F j, Y', 'g:i a', '12:00 pm' ],
	] )( 'labels each slot the way time_format %s %s says - one clock with the calendar gutter', async ( dateFormat, timeFormat, expected ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <ManualBookingDrawer onClose={ () => undefined } initialDate="2026-08-10" /> );

		expect( await screen.findByRole( 'button', { name: expected } ) ).toBeInTheDocument();
	} );
} );

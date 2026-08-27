import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { format } from 'date-fns';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { BookingDetail, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { BookingModal } from '../BookingModal';
import { BookingsScreen } from '../BookingsScreen';
import { ManualBookingModal } from '../ManualBookingModal';

/**
 * The site's `date_format`/`time_format` on the Bookings surfaces. The "When" column and the
 * dialog's item table used to render `toLocaleString()` - the READER's browser locale, seconds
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

/** The one appointment service the wizard's default-segment effect will land on. */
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
		has_active_bookings: false,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		updated_at: '2026-01-01 00:00:00',
	};
}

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

describe( 'the booking dialog item table', () => {
	it.each( [
		[ 'd/m/Y', 'H:i', '10/08/2026 12:00', '10/08/2026 12:30' ],
		[ 'F j, Y', 'g:i a', 'August 10, 2026 12:00 pm', 'August 10, 2026 12:30 pm' ],
	] )( 'renders Start and End as %s %s says - the same spelling the list gives the same instant', async ( dateFormat, timeFormat, start, end ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ () => undefined } /> );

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

describe( 'the manual booking wizard date', () => {
	it( 'spells the date on the strip the way date_format says, over the machine value', async () => {
		prime( 'd/m/Y', 'H:i' );
		// The wizard opens on services, so the strip's Date & time entry is the one visible
		// record of the prefilled date - and it must carry both spellings: the site format on
		// the face, the machine value on the DOM (the DateField trigger trick).
		renderWithClient( <ManualBookingModal onClose={ () => undefined } initialDate="2026-12-24" /> );
		await screen.findByLabelText( 'Service' );

		const whenEntry = screen.getByLabelText( 'Date & time' );
		expect( whenEntry ).toHaveTextContent( '24/12/2026' );
		expect( whenEntry ).toHaveValue( '2026-12-24' );
	} );

	it( 'picking a day on the when panel moves the strip - and there is never "no date" to mean', async () => {
		prime( 'd/m/Y', 'H:i' );
		// The when panel is one Continue in, so this walk needs a completable chain - a catalog
		// with one bookable service the default-service effect can land on.
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( String( path ).startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture() ] } );
			}
			return respond( String( path ) );
		} );
		// A date no test run's "today" can ever be, so the month grid deterministically opens on
		// January 1999 and the mid-month "15" below can never be an adjacent-month duplicate.
		renderWithClient( <ManualBookingModal onClose={ () => undefined } initialDate="1999-01-04" /> );
		const forward = await screen.findByRole( 'button', { name: 'Continue' } );
		await waitFor( () => expect( forward ).not.toBeDisabled() );
		fireEvent.click( forward );

		// The panel's grid is `required` single-select: a day can be moved but never unselected,
		// which is what replaced the old field's Clear-falls-back-to-today rule structurally.
		fireEvent.click( screen.getByText( '15' ) );

		const whenEntry = screen.getByLabelText( 'Date & time' );
		expect( whenEntry ).toHaveValue( '1999-01-15' );
		expect( whenEntry ).toHaveTextContent( '15/01/1999' );
	} );
} );

describe( 'the booking dialog audit trail', () => {
	it.each( [
		[ 'd/m/Y', 'H:i', '06/08/2026 10:15' ],
		[ 'F j, Y', 'g:i a', 'August 6, 2026 10:15 am' ],
	] )( 'renders created_at as %s %s says, not as the raw wire string', async ( dateFormat, timeFormat, expected ) => {
		prime( dateFormat, timeFormat );
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ () => undefined } /> );

		// The entry's timestamp goes through the same seam as the Start/End cells: site formats,
		// site timezone (07:15 UTC is 10:15 in Athens that August), no seconds.
		expect( await screen.findByText( expected ) ).toBeInTheDocument();
		expect( screen.queryByText( '2026-08-06 07:15:00' ) ).not.toBeInTheDocument();
	} );
} );

describe( 'the manual booking wizard slot buttons', () => {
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
		// The slots live one Continue in, on the when panel, and that Continue unlocks once the
		// default-service effect completes the chain from the fetched catalog.
		renderWithClient( <ManualBookingModal onClose={ () => undefined } initialDate="2026-08-10" /> );
		const forward = await screen.findByRole( 'button', { name: 'Continue' } );
		await waitFor( () => expect( forward ).not.toBeDisabled() );
		fireEvent.click( forward );

		expect( await screen.findByRole( 'button', { name: expected } ) ).toBeInTheDocument();
	} );

	it( 'the summary spells the time as a span - start to the end the chain geometry computes', async () => {
		prime( 'd/m/Y', 'H:i' );
		renderWithClient( <ManualBookingModal onClose={ () => undefined } initialDate="2026-08-10" /> );
		const forward = await screen.findByRole( 'button', { name: 'Continue' } );
		await waitFor( () => expect( forward ).not.toBeDisabled() );
		fireEvent.click( forward );
		fireEvent.click( await screen.findByRole( 'button', { name: '12:00' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Continue' } ) );

		// A 30-minute Haircut from 12:00: the customer-facing end is 12:30 (`chainSpanMinutes`
		// mirrors `HoldBooking::segmentGeometry`), and the summary says both readings so the
		// operator knows when the chair frees up, not only when the customer arrives.
		expect( screen.getByText( '12:00 - 12:30' ) ).toBeInTheDocument();
	} );
} );

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { OccurrenceSeats, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { ManualBookingModal } from '../ManualBookingModal';

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

window.scrollTo = jest.fn();

function renderWithClient( ui: ReactElement ) {
	const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ queryClient }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
}

async function continueStep(): Promise< void > {
	const button = screen.getByRole( 'button', { name: 'Continue' } );
	await waitFor( () => expect( button ).not.toBeDisabled() );
	fireEvent.click( button );
}

function serviceFixture( overrides: Partial< Service > = {} ): Service {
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
		price_minor: 5000,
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
		...overrides,
	};
}

/** The demo hall on one occurrence: three seats in a row, A1 zoned VIP (+20% on 20.00), A3 already claimed. */
function seatsResponse(): OccurrenceSeats {
	return {
		occurrence_id: 40,
		seat_map_id: 9,
		capacity: 3,
		grid: { rows: 1, cols: 3 },
		zones: [ { id: 71, name: 'VIP', palette_slot: 1, kind: 'percent', amount: 20, surcharge_minor: 400, price_minor: 2400 } ],
		seats: [
			{ id: 101, row: 0, col: 0, label: 'A1', zone_id: 71 },
			{ id: 102, row: 0, col: 1, label: 'A2', zone_id: null },
			{ id: 103, row: 0, col: 2, label: 'A3', zone_id: null },
		],
		claimed: [ 103 ],
	};
}

/**
 * The catalog the fork chooses from: an appointment (the default the effect lands on), a
 * seat-mapped event, and an open-capacity one. The occurrences route answers per service, the
 * seats route only for the mapped event's occurrence - an open event has no grid to answer with.
 */
function stubEventWires(): void {
	const services = [
		serviceFixture(),
		serviceFixture( { id: 5, name: 'Seminar', type: 'event', seat_map_id: 9, price_minor: 2000, capacity: 3 } ),
		serviceFixture( { id: 6, name: 'Open day', type: 'event', price_minor: 1000, capacity: 30 } ),
	];
	mockedApiFetch.mockImplementation( ( path, init ) => {
		const url = String( path );
		if ( url.startsWith( '/admin/services' ) ) {
			return Promise.resolve( { services } );
		}
		if ( url.startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources: [] } );
		}
		if ( url.startsWith( '/admin/occurrences' ) ) {
			const serviceId = /service_id=(\d+)/.exec( url )?.[ 1 ];
			return Promise.resolve( {
				occurrences: [
					{
						id: '5' === serviceId ? 40 : 50,
						service_id: Number( serviceId ),
						start_utc: '2026-09-03 15:00:00',
						end_utc: '2026-09-03 17:00:00',
						capacity: '5' === serviceId ? 3 : 30,
						booked: 1,
						status: 'active',
					},
				],
			} );
		}
		if ( '/occurrences/40/seats' === url ) {
			return Promise.resolve( seatsResponse() );
		}
		if ( '/admin/bookings' === url && 'POST' === init?.method ) {
			return Promise.resolve( { uuid: 'uuid-new', status: 'confirmed', items: [] } );
		}
		if ( url.startsWith( '/admin/availability' ) ) {
			return Promise.resolve( { starts: [] } );
		}
		return Promise.reject( new Error( `Unstubbed path: ${ url }` ) );
	} );
}

/** The POST /admin/bookings body the walk ended in, decoded. */
function postedBooking(): Record< string, unknown > {
	const post = mockedApiFetch.mock.calls.find(
		( [ path, init ] ) => '/admin/bookings' === String( path ) && 'POST' === ( init as RequestInit | undefined )?.method
	);
	expect( post ).toBeDefined();
	return JSON.parse( String( ( post?.[ 1 ] as RequestInit ).body ) ) as Record< string, unknown >;
}

beforeEach( () => {
	stubAdminBoot();
	mockedApiFetch.mockReset();
	stubEventWires();
} );

describe( 'ManualBookingModal - the event branch', () => {
	it( 'books a seat-mapped event end to end: occurrence, named seats, server-priced total', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } initialDate="2026-09-03" /> );

		// The fork: the first select carries the Events optgroup; choosing one collapses the
		// chain machinery.
		const select = await screen.findByLabelText( 'Service' );
		await waitFor( () => expect( screen.getByRole( 'option', { name: 'Seminar' } ) ).toBeInTheDocument() );
		fireEvent.change( select, { target: { value: '5' } } );
		expect( screen.queryByRole( 'button', { name: 'Add segment' } ) ).not.toBeInTheDocument();
		// An event names nobody - the staff pin disappears with the rest of the chain machinery.
		expect( screen.queryByLabelText( 'Staff' ) ).not.toBeInTheDocument();

		await continueStep();

		// The event when panel: the day's occurrence as a slot-shaped button carrying its span and
		// the places left.
		const occurrence = await screen.findByRole( 'button', { name: '15:00 - 17:00 (2 free)' } );
		fireEvent.click( occurrence );

		// The seat grid: a claimed seat renders present but not for sale; picking two updates
		// the strip's gate.
		const seatA3 = await screen.findByRole( 'button', { name: 'A3' } );
		expect( seatA3 ).toBeDisabled();
		fireEvent.click( screen.getByRole( 'button', { name: 'A1' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'A2' } ) );

		await continueStep();

		// The summary quotes the seats by name and the TOTAL off the server-resolved zone
		// prices: VIP A1 at 24.00 plus base A2 at 20.00.
		expect( screen.getByText( 'A1, A2' ) ).toBeInTheDocument();
		expect( screen.getByText( /44\.00/ ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Customer name' ), { target: { value: 'Zoe Zone' } } );
		fireEvent.change( screen.getByLabelText( 'Customer email' ), { target: { value: 'zoe@example.com' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Create booking' } ) );

		await waitFor( () => {
			const body = postedBooking();
			expect( body.event ).toEqual( { occurrence_id: 40, seats: 2, seat_ids: [ 101, 102 ] } );
			expect( body.appointment ).toBeUndefined();
		} );
	} );

	it( 'books an open-capacity event with a places count and no seat ids', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } initialDate="2026-09-03" /> );

		const select = await screen.findByLabelText( 'Service' );
		await waitFor( () => expect( screen.getByRole( 'option', { name: 'Open day' } ) ).toBeInTheDocument() );
		fireEvent.change( select, { target: { value: '6' } } );

		await continueStep();
		fireEvent.click( await screen.findByRole( 'button', { name: '15:00 - 17:00 (29 free)' } ) );

		// No grid on an open event - a places count instead, and no seats request was made.
		const placesField = await screen.findByLabelText( 'Places' );
		fireEvent.change( placesField, { target: { value: '3' } } );
		expect(
			mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).includes( '/seats' ) )
		).toBe( false );

		await continueStep();
		expect( screen.getByText( '3 places' ) ).toBeInTheDocument();
		expect( screen.getByText( /30\.00/ ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Customer name' ), { target: { value: 'Pat Plural' } } );
		fireEvent.change( screen.getByLabelText( 'Customer email' ), { target: { value: 'pat@example.com' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Create booking' } ) );

		await waitFor( () => {
			const body = postedBooking();
			expect( body.event ).toEqual( { occurrence_id: 50, seats: 3 } );
		} );
	} );

	it( 'a day with no occurrences says so, and the strip records the occurrence once chosen', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } initialDate="2026-09-04" /> );

		const select = await screen.findByLabelText( 'Service' );
		await waitFor( () => expect( screen.getByRole( 'option', { name: 'Seminar' } ) ).toBeInTheDocument() );
		fireEvent.change( select, { target: { value: '5' } } );
		await continueStep();

		expect( await screen.findByText( 'No sittings on this day - pick one of the open days on the calendar.' ) ).toBeInTheDocument();

		// The occurrence's own day is enabled on the calendar; picking it redraws the pane in place.
		fireEvent.click( screen.getByText( '3' ) );
		fireEvent.click( await screen.findByRole( 'button', { name: '15:00 - 17:00 (2 free)' } ) );

		// The strip's Date & time entry now carries day plus start - the same spelling as the
		// appointment branch.
		expect( screen.getByLabelText( 'Date & time' ) ).toHaveTextContent( 'September 3, 2026 15:00' );
	} );
} );

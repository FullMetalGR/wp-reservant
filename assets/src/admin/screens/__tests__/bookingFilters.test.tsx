import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { BookingSummary, Resource, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { BookingsScreen } from '../BookingsScreen';

// The client layer is mocked, never React Query itself (the bookingactions.test.tsx precedent):
// every hook in `api/queries.ts` runs for real against a real `QueryClient`, so these tests
// exercise the actual query wiring and only stub out the network boundary.
jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

function renderWithClient( ui: ReactElement ) {
	const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ queryClient }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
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
		...overrides,
	};
}

function resourceFixture( overrides: Partial< Resource > = {} ): Resource {
	return {
		id: 1,
		wp_user_id: null,
		name: 'Alex',
		email: null,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		service_ids: [ 1 ],
		rules: [],
		...overrides,
	};
}

/** An appointment booking unless `overrides` says otherwise - one item, staffed, no occurrence. */
function bookingFixture( overrides: Partial< BookingSummary > = {} ): BookingSummary {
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
		items: [
			{
				id: 1,
				sort: 0,
				service_id: 1,
				service_name: 'Haircut',
				resource_id: 1,
				resource_name: 'Alex',
				occurrence_id: null,
				start_utc: '2026-08-07 08:00:00',
				end_utc: '2026-08-07 08:30:00',
				block_start_utc: '2026-08-07 08:00:00',
				block_end_utc: '2026-08-07 08:30:00',
				processing_ends_utc: null,
				seats: 1,
				seat_claim: null,
				price_minor: 5000,
			},
		],
		...overrides,
	};
}

interface CatalogPayload {
	bookings?: BookingSummary[];
	resources?: Resource[];
	services?: Service[];
	/** The server's match count across all pages - defaults to the page's own length. */
	total?: number;
}

/** Answers every route `BookingsScreen` touches, with overridable payloads. */
function respondWith( payload: CatalogPayload = {} ) {
	mockedApiFetch.mockImplementation( ( path: string ) => {
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( {
				services: payload.services ?? [ serviceFixture(), serviceFixture( { id: 2, name: 'Gala Night', type: 'event', capacity: 40 } ) ],
			} );
		}
		if ( path.startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources: payload.resources ?? [ resourceFixture() ] } );
		}
		if ( path.startsWith( '/admin/bookings' ) ) {
			const bookings = payload.bookings ?? [ bookingFixture() ];
			return Promise.resolve( { total: payload.total ?? bookings.length, bookings } );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

describe( 'BookingsScreen - the type filter', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'offers All / Appointments / Events as one segmented control on a two-module site', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		const control = screen.getByRole( 'group', { name: 'Type' } );
		expect( within( control ).getByRole( 'button', { name: 'All' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( within( control ).getByRole( 'button', { name: 'Appointments' } ) ).toHaveAttribute( 'aria-pressed', 'false' );
		expect( within( control ).getByRole( 'button', { name: 'Events' } ) ).toHaveAttribute( 'aria-pressed', 'false' );
	} );

	it( 'hides itself on a site licensed for one module', async () => {
		stubAdminBoot( { entitlements: [ 'events' ] } );
		respondWith( { bookings: [] } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByText( 'No bookings match' );

		expect( screen.queryByRole( 'group', { name: 'Type' } ) ).not.toBeInTheDocument();
	} );

	it( 'comes back on a site that lost a module while still holding rows of its type', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		// One appointment booking plus one event booking still on the books: `occurrence_id` is
		// what marks an item as an event claim, and `HoldRequest` gives a booking exactly one type.
		respondWith( {
			bookings: [
				bookingFixture(),
				bookingFixture( {
					uuid: 'uuid-2',
					customer_name: 'Eva Event',
					items: [
						{
							...bookingFixture().items[ 0 ]!,
							id: 2,
							service_id: 2,
							service_name: 'Gala Night',
							resource_id: null,
							resource_name: null,
							occurrence_id: 9,
						},
					],
				} ),
			],
		} );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Eva Event' } );

		expect( screen.getByRole( 'group', { name: 'Type' } ) ).toBeInTheDocument();
	} );

	it( 'sends the choice to the server as the type parameter, and All sends none', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		const bookingCalls = () => mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ).filter( ( path ) => path.startsWith( '/admin/bookings' ) );
		// The list is paged server-side, so a client-side type filter would filter within a page
		// and leave `total` and the pager lying - the choice has to ride the request.
		expect( bookingCalls().pop() ).not.toContain( 'type=' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		await waitFor( () => expect( bookingCalls().pop() ).toContain( 'type=event' ) );

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () => expect( bookingCalls().pop() ).toContain( 'type=appointment' ) );

		fireEvent.click( screen.getByRole( 'button', { name: 'All' } ) );
		await waitFor( () => expect( bookingCalls().pop() ).not.toContain( 'type=' ) );
	} );
} );

describe( 'BookingsScreen - the staff filter per packaging', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'never renders on a site without the staff addon', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events', 'seat-maps' ] } );
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( screen.queryByLabelText( 'Staff' ) ).not.toBeInTheDocument();
		// The neighbouring controls stay: it is the staff CHOICE that has one value, not the bar.
		expect( screen.getByLabelText( 'Service' ) ).toBeInTheDocument();
	} );

	it( 'comes back on a lapsed-addon site whose catalog still names more than one staff member', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith( { resources: [ resourceFixture(), resourceFixture( { id: 2, name: 'Billie' } ) ] } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( await screen.findByLabelText( 'Staff' ) ).toBeInTheDocument();
	} );

	it( 'does not let a remembered staff choice narrow the list while the control is hidden', async () => {
		// Filters remembered while the addon was on, restored after it lapsed: the select that
		// could show - or clear - the choice no longer renders, so the choice must not apply.
		window.sessionStorage.setItem(
			'reservant.filters.bookings',
			JSON.stringify( { type: 'all', from: '', to: '', status: '', resourceId: 7, serviceId: 0, search: '' } )
		);
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		const bookingCalls = mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ).filter( ( path ) => path.startsWith( '/admin/bookings' ) );
		expect( bookingCalls.pop() ).not.toContain( 'resource_id' );
	} );
} );

describe( 'BookingsScreen - the staff column', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	function columnNames(): string[] {
		return screen.getAllByRole( 'columnheader' ).map( ( header ) => header.textContent ?? '' );
	}

	it( 'appears on the Appointments tab and nowhere else', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		// On All an event row's staff cell could only ever be empty - an event names nobody.
		expect( columnNames() ).not.toContain( 'Staff' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () => expect( columnNames() ).toContain( 'Staff' ) );
		expect( await screen.findByRole( 'cell', { name: 'Alex' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		await waitFor( () => expect( columnNames() ).not.toContain( 'Staff' ) );
	} );

	it( 'appears without any tab strip on a site where appointments are the only type', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( screen.queryByRole( 'group', { name: 'Type' } ) ).not.toBeInTheDocument();
		expect( columnNames() ).toContain( 'Staff' );
	} );

	it( 'never appears without the staff addon - the implicit member stays unnamed', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () =>
			expect( mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ) ).toContainEqual( expect.stringContaining( 'type=appointment' ) )
		);
		expect( columnNames() ).not.toContain( 'Staff' );
	} );
} );

describe( 'BookingsScreen - filter memory', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'restores the filters after a reload within the same tab session', async () => {
		stubAdminBoot();
		respondWith();

		const first = renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		fireEvent.change( screen.getByLabelText( 'Status' ), { target: { value: 'confirmed' } } );
		await waitFor( () =>
			expect( mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ) ).toContainEqual( expect.stringContaining( 'status=confirmed' ) )
		);

		// A reload is a fresh mount reading the same `sessionStorage` - opening a booking and
		// coming back must not dump the owner at page 1 of everything.
		first.unmount();
		mockedApiFetch.mockClear();
		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( screen.getByRole( 'button', { name: 'Events' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByLabelText( 'Status' ) ).toHaveValue( 'confirmed' );
		const firstCall = mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ).find( ( path ) => path.startsWith( '/admin/bookings' ) );
		expect( firstCall ).toContain( 'type=event' );
		expect( firstCall ).toContain( 'status=confirmed' );
	} );
} );

describe( 'BookingsScreen - the service column', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'names what was booked on every row, event rows included', async () => {
		stubAdminBoot();
		// One appointment and one event booking: the column is the list's answer to "what was
		// booked", so it must fill for both types - unlike Staff, which an event cannot fill.
		respondWith( {
			bookings: [
				bookingFixture(),
				bookingFixture( {
					uuid: 'uuid-2',
					customer_name: 'Eva Event',
					items: [
						{
							...bookingFixture().items[ 0 ]!,
							id: 2,
							service_id: 2,
							service_name: 'Gala Night',
							resource_id: null,
							resource_name: null,
							occurrence_id: 9,
						},
					],
				} ),
			],
		} );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( screen.getAllByRole( 'columnheader' ).map( ( header ) => header.textContent ) ).toContain( 'Service' );
		expect( screen.getByRole( 'cell', { name: 'Haircut' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'cell', { name: 'Gala Night' } ) ).toBeInTheDocument();
	} );

	it( 'names a chained service once, not once per segment', async () => {
		stubAdminBoot();
		// A chain files one item per segment. Two segments of the same service must still read
		// as one service in the cell - the same rule the staff cell already follows.
		const segment = bookingFixture().items[ 0 ]!;
		respondWith( {
			bookings: [
				bookingFixture( {
					items: [ segment, { ...segment, id: 2, sort: 1, start_utc: '2026-08-07 08:30:00', end_utc: '2026-08-07 09:00:00' } ],
				} ),
			],
		} );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( screen.getByRole( 'cell', { name: 'Haircut' } ) ).toBeInTheDocument();
		expect( screen.queryByRole( 'cell', { name: 'Haircut, Haircut' } ) ).not.toBeInTheDocument();
	} );
} );

describe( 'BookingsScreen - the type column', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	function columnNames(): string[] {
		return screen.getAllByRole( 'columnheader' ).map( ( header ) => header.textContent ?? '' );
	}

	/** The two-type page the column exists for: one appointment, one event claim. */
	function mixedBookings(): BookingSummary[] {
		return [
			bookingFixture(),
			bookingFixture( {
				uuid: 'uuid-2',
				customer_name: 'Eva Event',
				items: [
					{
						...bookingFixture().items[ 0 ]!,
						id: 2,
						service_id: 2,
						service_name: 'Gala Night',
						resource_id: null,
						resource_name: null,
						occurrence_id: 9,
					},
				],
			} ),
		];
	}

	it( 'labels each row on All, and folds away once the segment already says the type', async () => {
		stubAdminBoot();
		respondWith( { bookings: mixedBookings() } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( columnNames() ).toContain( 'Type' );
		expect( screen.getByRole( 'cell', { name: 'Appointment' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'cell', { name: 'Event' } ) ).toBeInTheDocument();

		// On a typed tab every cell would repeat the pressed segment above it, so the column
		// carries information only while the choice is All.
		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () => expect( columnNames() ).not.toContain( 'Type' ) );
	} );

	it( 'never renders on a site with one possible type', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( columnNames() ).not.toContain( 'Type' );
	} );
} );

describe( 'BookingsScreen - the column order', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	function columnNames(): string[] {
		return screen.getAllByRole( 'columnheader' ).map( ( header ) => header.textContent ?? '' );
	}

	it( 'reads Customer, Type, Service, When, Status, Total on All - staff never joins', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		expect( columnNames() ).toEqual( [ 'Customer', 'Type', 'Service', 'When', 'Status', 'Total' ] );
	} );

	it( 'slots Staff after Service on the Appointments tab of a lapsed-addon site that still names people', async () => {
		// The union rule, exercised on the column rather than the filter: the addon has lapsed,
		// but the catalog still names two people from when it was on, and the rows already sold
		// carry those names. Hiding the column on the entitlement alone would let the bar filter
		// by a member the table refuses to name.
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith( { resources: [ resourceFixture(), resourceFixture( { id: 2, name: 'Billie' } ) ] } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () => expect( columnNames() ).toEqual( [ 'Customer', 'Service', 'Staff', 'When', 'Status', 'Total' ] ) );
		// findBy, not getBy: the tab click refetches, and the rows land a beat after the headers.
		expect( await screen.findByRole( 'cell', { name: 'Alex' } ) ).toBeInTheDocument();
	} );
} );

describe( 'BookingsScreen - the results panel head', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'counts the page against everything the filters match', async () => {
		stubAdminBoot();
		respondWith( { total: 214 } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		// One row on this page, 214 matching in all: the head answers "how much am I not
		// seeing", which a paged table with a filter bar above it otherwise never says.
		expect( screen.getByRole( 'heading', { name: /Bookings/ } ) ).toBeInTheDocument();
		expect( screen.getByText( '1 of 214' ) ).toBeInTheDocument();
	} );
} );

describe( 'BookingsScreen - clearing the filters', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'drops every filter in one click and asks the server for everything again', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		const lastBookingsCall = () =>
			mockedApiFetch.mock.calls.map( ( call ) => String( call[ 0 ] ) ).filter( ( path ) => path.startsWith( '/admin/bookings' ) ).pop();

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		fireEvent.change( screen.getByLabelText( 'Status' ), { target: { value: 'confirmed' } } );
		await waitFor( () => expect( lastBookingsCall() ).toContain( 'status=confirmed' ) );

		fireEvent.click( screen.getByRole( 'button', { name: 'Clear' } ) );

		// The reset must reach the server, not just the controls - the narrowed page would
		// otherwise sit under a bar that claims nothing is narrowing it.
		await waitFor( () => {
			const last = lastBookingsCall();
			expect( last ).not.toContain( 'type=' );
			expect( last ).not.toContain( 'status=' );
		} );
		expect( screen.getByRole( 'button', { name: 'All' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByLabelText( 'Status' ) ).toHaveValue( '' );
	} );
} );

describe( 'BookingsScreen - the pager', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		window.location.hash = '';
	} );

	it( 'sits in the card foot, under the rows it pages', async () => {
		stubAdminBoot();
		respondWith( { total: 214 } );

		renderWithClient( <BookingsScreen /> );
		await screen.findByRole( 'button', { name: 'Jane Doe' } );

		// The prototype draws head, rows and foot as one card: the pager pages THIS table, and
		// a control floating under the card would read as the screen's rather than the table's.
		const card = screen.getByRole( 'heading', { name: /Bookings/ } ).closest( '.rv-tablewrap' );
		expect( card ).not.toBeNull();
		expect( card ).toContainElement( screen.getByText( 'Page 1 of 11' ) );
		expect( card ).toContainElement( screen.getByRole( 'button', { name: 'Next' } ) );
	} );
} );

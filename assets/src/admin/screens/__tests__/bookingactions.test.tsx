import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { BookingDetail, Resource, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { BookingModal } from '../BookingModal';
import { ManualBookingModal } from '../ManualBookingModal';

// The client layer is mocked, not React Query itself (task brief) - every hook in `api/queries.ts`
// runs for real against a real `QueryClient`, so these tests exercise the actual mutation wiring
// (`useApprove`, `useManualBooking`, ...) and only stub out the network boundary.
// Only the network boundary is replaced - `ApiError`, `errorMessage` and `isReferencedConflict`
// stay REAL, so a test can throw the same typed error the client layer builds from a real response
// and screens render it exactly as they would in production.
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

/**
 * One step of the manual-booking wizard: wait for the road forward to open, then take it. The
 * wait is load-bearing on the services step, where Continue only unlocks once the default-service
 * effect has completed the chain from the fetched catalog.
 */
async function continueStep(): Promise< void > {
	const button = screen.getByRole( 'button', { name: 'Continue' } );
	await waitFor( () => expect( button ).not.toBeDisabled() );
	fireEvent.click( button );
}

function setCaps( caps: string[] ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps,
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		// The wizard's slot buttons render the site time_format on their faces now; `H:i` spells
		// exactly the `09:00` the submit-gating tests below find them by. Which format the label
		// follows is whenFormat.test.tsx's subject, not this file's.
		timeFormat: 'H:i',
	};
}

function bookingFixture( overrides: Partial< BookingDetail > = {} ): BookingDetail {
	return {
		uuid: 'uuid-1',
		status: 'awaiting_approval',
		hold_class: 'approval',
		hold_expires_at: '2026-08-08 00:00:00',
		customer_name: 'Jane Doe',
		customer_email: 'jane@example.com',
		total_minor: 5000,
		currency: 'EUR',
		payment_mode: 'onsite',
		requires_approval: true,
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
		audit: [],
		...overrides,
	};
}

/**
 * Answers the dialog's two reads - the booking detail plus the staff catalog its Staff column
 * counts - so a test about actions does not have to care that the dialog also reads the catalog.
 */
function respondWithBooking( booking: BookingDetail, resources: Resource[] = [] ): void {
	mockedApiFetch.mockImplementation( ( path ) => {
		if ( String( path ).startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources } );
		}
		return Promise.resolve( booking );
	} );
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

describe( 'BookingModal - Approve action', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
	} );

	it( 'shows the Approve button only when the booking awaits approval and the caller can approve', async () => {
		setCaps( [ 'reservant_approve_bookings' ] );
		respondWithBooking( bookingFixture( { status: 'awaiting_approval' } ) );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		expect( await screen.findByRole( 'button', { name: 'Approve' } ) ).toBeInTheDocument();
	} );

	it( 'hides the Approve button once the booking is no longer awaiting approval', async () => {
		setCaps( [ 'reservant_approve_bookings' ] );
		respondWithBooking( bookingFixture( { status: 'confirmed' } ) );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		await screen.findByText( 'Jane Doe' );
		expect( screen.queryByRole( 'button', { name: 'Approve' } ) ).not.toBeInTheDocument();
	} );

	it( 'hides the Approve button when the caller holds neither approval capability', async () => {
		setCaps( [] );
		respondWithBooking( bookingFixture( { status: 'awaiting_approval' } ) );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		await screen.findByText( 'Jane Doe' );
		expect( screen.queryByRole( 'button', { name: 'Approve' } ) ).not.toBeInTheDocument();
	} );

	it( 'hides Approve and Reject for a manage-only caller - reservant_manage_bookings does not imply reservant_approve_bookings (AdminGuard::approveBookings() gates on the latter alone)', async () => {
		setCaps( [ 'reservant_manage_bookings' ] );
		respondWithBooking( bookingFixture( { status: 'awaiting_approval' } ) );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		await screen.findByText( 'Jane Doe' );
		expect( screen.queryByRole( 'button', { name: 'Approve' } ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'Reject' } ) ).not.toBeInTheDocument();
	} );

	it( 'calls the approve endpoint with the booking uuid when Approve is clicked', async () => {
		setCaps( [ 'reservant_approve_bookings' ] );
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( '/admin/bookings/uuid-1' === path ) {
				return Promise.resolve( bookingFixture( { status: 'awaiting_approval' } ) );
			}
			if ( '/admin/bookings/uuid-1/approve' === path ) {
				return Promise.resolve( bookingFixture( { status: 'confirmed' } ) );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Approve' } ) );

		await waitFor( () =>
			expect( mockedApiFetch ).toHaveBeenCalledWith( '/admin/bookings/uuid-1/approve', expect.objectContaining( { method: 'POST' } ) )
		);
	} );
} );

/**
 * Reject and Cancel ran on `window.prompt`/`window.confirm` before they moved to styled `Modal`s.
 * These tests pin the parts of the native dialogs' contract that had to survive the move:
 * dismissing fires NO mutation (prompt's `null`), and a reject submitted with the box left empty
 * still fires, with `reason: ''` (prompt's submitted-empty string) - the reason is optional and
 * an empty one must never block the rejection.
 */
describe( 'BookingModal - Reject overlay', () => {
	beforeEach( () => {
		setCaps( [ 'reservant_approve_bookings' ] );
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( '/admin/bookings/uuid-1' === path ) {
				return Promise.resolve( bookingFixture( { status: 'awaiting_approval' } ) );
			}
			if ( '/admin/bookings/uuid-1/reject' === path ) {
				return Promise.resolve( bookingFixture( { status: 'rejected' } ) );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'opens the reason overlay on Reject without firing the mutation', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Reject' } ) );

		expect( await screen.findByRole( 'dialog', { name: 'Reject this booking?' } ) ).toBeInTheDocument();
		expect( mockedApiFetch ).not.toHaveBeenCalledWith( '/admin/bookings/uuid-1/reject', expect.anything() );
	} );

	it( 'fires nothing when the overlay is dismissed - the old prompt\'s null', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Reject' } ) );
		await screen.findByRole( 'dialog', { name: 'Reject this booking?' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Keep it' } ) );

		expect( screen.queryByRole( 'dialog', { name: 'Reject this booking?' } ) ).not.toBeInTheDocument();
		expect( mockedApiFetch ).not.toHaveBeenCalledWith( '/admin/bookings/uuid-1/reject', expect.anything() );
	} );

	it( 'rejects with an EMPTY reason when the box is left blank - the old prompt\'s submitted-empty string', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Reject' } ) );
		await screen.findByRole( 'dialog', { name: 'Reject this booking?' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Reject booking' } ) );

		await waitFor( () =>
			expect( mockedApiFetch ).toHaveBeenCalledWith(
				'/admin/bookings/uuid-1/reject',
				expect.objectContaining( { method: 'POST', body: JSON.stringify( { reason: '' } ) } )
			)
		);
	} );

	it( 'sends a typed reason through to the endpoint', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Reject' } ) );
		await screen.findByRole( 'dialog', { name: 'Reject this booking?' } );
		fireEvent.change( screen.getByLabelText( 'Reason for rejection' ), { target: { value: 'Double booked' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Reject booking' } ) );

		await waitFor( () =>
			expect( mockedApiFetch ).toHaveBeenCalledWith(
				'/admin/bookings/uuid-1/reject',
				expect.objectContaining( { method: 'POST', body: JSON.stringify( { reason: 'Double booked' } ) } )
			)
		);
	} );

	it( 'one Escape closes only the overlay, not the dialog under it - the second one closes the drawer', async () => {
		// Every `Modal` listens for Escape on the document with no stack awareness (feedback.tsx),
		// so both the overlay's and the dialog's listeners fire on the SAME keypress. The drawer
		// must ignore the close request while the overlay is up (its `requestClose` guard) or one
		// press takes both.
		const onClose = jest.fn();
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ onClose } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Reject' } ) );
		await screen.findByRole( 'dialog', { name: 'Reject this booking?' } );

		fireEvent.keyDown( document, { key: 'Escape' } );
		expect( screen.queryByRole( 'dialog', { name: 'Reject this booking?' } ) ).not.toBeInTheDocument();
		expect( onClose ).not.toHaveBeenCalled();

		fireEvent.keyDown( document, { key: 'Escape' } );
		expect( onClose ).toHaveBeenCalledTimes( 1 );
	} );
} );

describe( 'BookingModal - Cancel confirm', () => {
	beforeEach( () => {
		setCaps( [ 'reservant_manage_bookings' ] );
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( '/admin/bookings/uuid-1' === path ) {
				return Promise.resolve( bookingFixture( { status: 'confirmed' } ) );
			}
			if ( '/admin/bookings/uuid-1/cancel' === path ) {
				return Promise.resolve( bookingFixture( { status: 'cancelled' } ) );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'asks before cancelling and fires nothing when the admin keeps the booking', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Cancel' } ) );
		await screen.findByRole( 'dialog', { name: 'Cancel this booking?' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Keep it' } ) );

		expect( screen.queryByRole( 'dialog', { name: 'Cancel this booking?' } ) ).not.toBeInTheDocument();
		expect( mockedApiFetch ).not.toHaveBeenCalledWith( '/admin/bookings/uuid-1/cancel', expect.anything() );
	} );

	it( 'calls the cancel endpoint once the confirm is accepted', async () => {
		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Cancel' } ) );
		await screen.findByRole( 'dialog', { name: 'Cancel this booking?' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Cancel booking' } ) );

		await waitFor( () =>
			expect( mockedApiFetch ).toHaveBeenCalledWith( '/admin/bookings/uuid-1/cancel', expect.objectContaining( { method: 'POST' } ) )
		);
	} );
} );

describe( 'ManualBookingModal - submit gating', () => {
	beforeEach( () => {
		setCaps( [ 'reservant_manage_bookings' ] );
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture() ] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [] } );
			}
			if ( path.startsWith( '/admin/availability' ) ) {
				return Promise.resolve( {
					granularity_min: 5,
					starts: [ { utc: '2026-08-10 09:00:00', local: '2026-08-10T09:00:00+03:00' } ],
				} );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'walks services and when, and only enables Create booking once the customer is filled in', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		// Step 1 (the chain) leads, and opens the road forward once the default-service effect
		// completes it from the fetched catalog.
		await continueStep();

		// Step 2: the date and the times share one panel, and no slot is chosen yet, so
		// Continue is barred until one is.
		expect( screen.getByRole( 'button', { name: 'Continue' } ) ).toBeDisabled();
		fireEvent.click( await screen.findByRole( 'button', { name: '09:00' } ) );
		await continueStep();

		// Step 3: Create booking stays gated on the customer alone - the slot is already held.
		const submit = screen.getByRole( 'button', { name: 'Create booking' } );
		expect( submit ).toBeDisabled();
		fireEvent.change( screen.getByLabelText( 'Customer name' ), { target: { value: 'Jane' } } );
		fireEvent.change( screen.getByLabelText( 'Customer email' ), { target: { value: 'jane@example.com' } } );
		expect( submit ).not.toBeDisabled();
	} );

	it( 'keeps Create booking disabled with a slot chosen but no customer filled in', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		await continueStep();
		fireEvent.click( await screen.findByRole( 'button', { name: '09:00' } ) );
		await continueStep();

		expect( screen.getByRole( 'button', { name: 'Create booking' } ) ).toBeDisabled();
	} );

	it( 'clears the chosen slot when the day is moved, and bars the road forward again', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } initialDate="2026-08-10" /> );

		await continueStep();
		fireEvent.click( await screen.findByRole( 'button', { name: '09:00' } ) );
		expect( screen.getByRole( 'button', { name: 'Continue' } ) ).not.toBeDisabled();

		// Moving the day on the SAME panel invalidates the slot offered for the old day: the
		// wizard may only ever submit availability it was actually shown.
		fireEvent.click( screen.getByText( '15' ) );
		expect( screen.getByRole( 'button', { name: 'Continue' } ) ).toBeDisabled();
	} );

	it( 'the strip walks back: a done step is a button to itself', async () => {
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		await continueStep();
		fireEvent.click( await screen.findByRole( 'button', { name: '09:00' } ) );
		await continueStep();

		// From the customer step, the strip's first entry reopens the chain builder directly -
		// no march back through Back.
		fireEvent.click( screen.getByLabelText( 'Services' ) );
		expect( screen.getByRole( 'button', { name: 'Add segment' } ) ).toBeInTheDocument();
	} );
} );

/**
 * The dialog's item table carries a Staff column only where staff is a real axis: an appointment
 * booking, on a site whose staff choice is real - the same entitlement-or-loaded-rows union the
 * staff filter runs on. The event case used to print "Any staff" per seat -
 * naming a choice that does not exist for an event - and the packaging redesign removes the
 * column those cells lived in rather than wording the cell better.
 */
describe( 'BookingModal - the staff column per booking type and packaging', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
	} );

	function itemColumns(): string[] {
		return screen.getAllByRole( 'columnheader' ).map( ( header ) => header.textContent ?? '' );
	}

	/** One staff catalog row - the dialog reads the catalog to know how many people exist at all. */
	function staffRow( overrides: Partial< Resource > = {} ): Resource {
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

	function respondWith( booking: BookingDetail, resources: Resource[] ): void {
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources } );
			}
			if ( path.startsWith( '/admin/bookings' ) ) {
				return Promise.resolve( booking );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	}

	it( 'drops the Staff column for an event booking - nothing is left to print "Any staff"', async () => {
		stubAdminBoot();
		respondWith(
			bookingFixture( {
				items: [
					{
						...bookingFixture().items[ 0 ]!,
						service_id: 2,
						service_name: 'Gala Night',
						resource_id: null,
						resource_name: null,
						occurrence_id: 9,
					},
				],
			} ),
			[ staffRow() ]
		);

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		expect( await screen.findByRole( 'cell', { name: 'Gala Night' } ) ).toBeInTheDocument();
		expect( itemColumns() ).not.toContain( 'Staff' );
		expect( screen.queryByText( 'Any staff' ) ).not.toBeInTheDocument();
	} );

	it( 'keeps the Staff column for an appointment booking on a site with the staff addon', async () => {
		stubAdminBoot();
		respondWith( bookingFixture(), [ staffRow() ] );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		expect( await screen.findByRole( 'cell', { name: 'Alex' } ) ).toBeInTheDocument();
		expect( itemColumns() ).toContain( 'Staff' );
	} );

	it( 'drops the Staff column without the staff addon - the implicit member is never rendered', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		respondWith( bookingFixture(), [ staffRow() ] );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		expect( await screen.findByRole( 'cell', { name: 'Haircut' } ) ).toBeInTheDocument();
		expect( itemColumns() ).not.toContain( 'Staff' );
		expect( screen.queryByText( 'Alex' ) ).not.toBeInTheDocument();
	} );

	it( 'keeps the Staff column on a lapsed-addon site whose catalog still names more than one member', async () => {
		// A site that lost the addon still sees what it made while entitled - the
		// same union the staff FILTER already runs on. Hiding these names while the filter offers
		// them would let the owner narrow to a person the dialog then refuses to show.
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		respondWith( bookingFixture(), [ staffRow(), staffRow( { id: 2, name: 'Billie' } ) ] );

		renderWithClient( <BookingModal uuid="uuid-1" onClose={ jest.fn() } /> );

		expect( await screen.findByRole( 'cell', { name: 'Alex' } ) ).toBeInTheDocument();
		expect( itemColumns() ).toContain( 'Staff' );
	} );
} );

/**
 * The per-segment staff select follows the same one-value rule as the filters:
 * without the staff addon the only person who could serve is the implicit member, so "Any staff"
 * versus that one member is no choice at all and the control goes; with several eligible people
 * loaded it stays even unentitled, because pinning one of them is then a real decision.
 */
describe( 'ManualBookingModal - the staff select per packaging', () => {
	function staffMember( overrides: Partial< Resource > = {} ): Resource {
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

	function respondWithResources( resources: Resource[] ): void {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture() ] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources } );
			}
			if ( path.startsWith( '/admin/availability' ) ) {
				return Promise.resolve( { granularity_min: 5, starts: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	}

	it( 'never offers "Any staff" on a site without the staff addon', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		respondWithResources( [ staffMember() ] );

		// The pin lives on the wizard's first step - the chain builder is the opening screen.
		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		await screen.findByLabelText( 'Service' );
		expect( screen.queryByLabelText( 'Staff' ) ).not.toBeInTheDocument();
		expect( screen.queryByText( 'Any staff' ) ).not.toBeInTheDocument();
	} );

	it( 'offers the staff pin on a site with the addon', async () => {
		stubAdminBoot();
		respondWithResources( [ staffMember(), staffMember( { id: 2, name: 'Billie' } ) ] );

		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		const staff = await screen.findByLabelText( 'Staff' );
		await waitFor( () => expect( within( staff ).getByText( 'Billie' ) ).toBeInTheDocument() );
		expect( within( staff ).getByText( 'Any staff' ) ).toBeInTheDocument();
	} );

	it( 'keeps the pin on a lapsed-addon site where several people still perform the service', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		respondWithResources( [ staffMember(), staffMember( { id: 2, name: 'Billie' } ) ] );

		renderWithClient( <ManualBookingModal onClose={ jest.fn() } /> );

		expect( await screen.findByLabelText( 'Staff' ) ).toBeInTheDocument();
	} );
} );

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { CalendarBooking, CalendarOccurrence, Resource, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { CalendarScreen } from '../CalendarScreen';

// The client layer is mocked, never React Query itself (the bookingactions.test.tsx precedent).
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

/**
 * Today as `yyyy-MM-dd` in UTC - the timezone `stubAdminBoot` boots the site in - derived with
 * `Intl` alone (the screenSmoke.test.tsx trick), so the fixtures below always land inside the
 * week the screen actually fetches and draws, whatever day this suite runs on.
 */
function todayUtc(): string {
	return new Intl.DateTimeFormat( 'en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' } ).format( new Date() );
}

function calendarBooking( overrides: Partial< CalendarBooking > = {} ): CalendarBooking {
	return {
		uuid: 'uuid-1',
		status: 'confirmed',
		customer_name: 'Jane Doe',
		items: [
			{
				service_id: 1,
				service_name: 'Haircut',
				resource_id: 1,
				resource_name: 'Alex',
				start_utc: `${ todayUtc() } 08:00:00`,
				end_utc: `${ todayUtc() } 08:30:00`,
				block_start_utc: `${ todayUtc() } 08:00:00`,
				block_end_utc: `${ todayUtc() } 08:30:00`,
				processing_ends_utc: null,
			},
		],
		...overrides,
	};
}

function calendarOccurrence( overrides: Partial< CalendarOccurrence > = {} ): CalendarOccurrence {
	return {
		id: 9,
		service_id: 2,
		service_name: 'Gala Night',
		start_utc: `${ todayUtc() } 18:00:00`,
		end_utc: `${ todayUtc() } 20:00:00`,
		capacity: 40,
		remaining: 37,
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

interface CalendarPayload {
	bookings?: CalendarBooking[];
	occurrences?: CalendarOccurrence[];
	resources?: Resource[];
	services?: Service[];
}

function respondWith( payload: CalendarPayload = {} ): void {
	mockedApiFetch.mockImplementation( ( path: string ) => {
		if ( path.startsWith( '/admin/calendar' ) ) {
			return Promise.resolve( {
				bookings: payload.bookings ?? [ calendarBooking() ],
				occurrences: payload.occurrences ?? [ calendarOccurrence() ],
			} );
		}
		if ( path.startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources: payload.resources ?? [ resourceFixture() ] } );
		}
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( {
				services: payload.services ?? [ serviceFixture(), serviceFixture( { id: 2, name: 'Gala Night', type: 'event', capacity: 40 } ) ],
			} );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

describe( 'CalendarScreen - the type filter', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'sits in the toolbar as the same All / Appointments / Events control the list has', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		const control = screen.getByRole( 'group', { name: 'Type' } );
		expect( within( control ).getByRole( 'button', { name: 'All' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( within( control ).getByRole( 'button', { name: 'Appointments' } ) ).toBeInTheDocument();
		expect( within( control ).getByRole( 'button', { name: 'Events' } ) ).toBeInTheDocument();
	} );

	it( 'hides itself on a single-module site with nothing of the other type in the window', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith( { occurrences: [] } );

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		expect( screen.queryByRole( 'group', { name: 'Type' } ) ).not.toBeInTheDocument();
	} );

	it( 'stays for occurrences a lapsed events module left in the window', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();

		expect( screen.getByRole( 'group', { name: 'Type' } ) ).toBeInTheDocument();
	} );

	it( 'draws only the chosen type', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();
		// The booked/capacity figure rides the block's own corner, not the title's tail.
		expect( screen.getByText( '3/40' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		await waitFor( () => expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument() );
		expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments' } ) );
		await waitFor( () => expect( screen.queryByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).not.toBeInTheDocument() );
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'All' } ) );
		await waitFor( () => expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument() );
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - the status filter', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'narrows booking blocks to the chosen status and leaves occurrences alone', async () => {
		stubAdminBoot();
		respondWith( {
			bookings: [
				calendarBooking(),
				calendarBooking( { uuid: 'uuid-2', status: 'awaiting_approval', customer_name: 'Pat Pending' } ),
			],
		} );

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Pat Pending - Haircut' ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Status' ), { target: { value: 'awaiting_approval' } } );

		await waitFor( () => expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument() );
		expect( screen.getByText( 'Pat Pending - Haircut' ) ).toBeInTheDocument();
		// An occurrence has no booking status - it stays whatever the status filter says.
		expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - the service filter', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'narrows both kinds of block to the chosen service', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Service' ), { target: { value: '1' } } );
		await waitFor( () => expect( screen.queryByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).not.toBeInTheDocument() );
		expect( screen.getByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Service' ), { target: { value: '2' } } );
		await waitFor( () => expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument() );
		expect( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - the staff filter per packaging', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'never renders without the staff addon - one implicit member is nothing to filter by', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		expect( screen.queryByLabelText( 'Staff' ) ).not.toBeInTheDocument();
	} );

	it( 'comes back on a lapsed-addon site whose catalog still names more than one staff member', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		respondWith( { resources: [ resourceFixture(), resourceFixture( { id: 2, name: 'Billie' } ) ] } );

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		expect( await screen.findByLabelText( 'Staff' ) ).toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - filter memory', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'restores its filters after a reload within the same tab session', async () => {
		stubAdminBoot();
		respondWith();

		const first = renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		fireEvent.change( screen.getByLabelText( 'Status' ), { target: { value: 'confirmed' } } );
		await waitFor( () => expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument() );

		first.unmount();
		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();

		expect( screen.getByRole( 'button', { name: 'Events' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByLabelText( 'Status' ) ).toHaveValue( 'confirmed' );
		expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument();
	} );

	it( 'keeps its memory apart from the Bookings screen\'s - per screen means per screen', async () => {
		// The Bookings list left its own memory behind; the calendar must not read it.
		window.sessionStorage.setItem(
			'reservant.filters.bookings',
			JSON.stringify( { type: 'event', from: '', to: '', status: '', resourceId: 0, serviceId: 0, search: '' } )
		);
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		expect( screen.getByRole( 'button', { name: 'All' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
	} );
} );

describe( 'CalendarScreen - the occurrence block\'s click target', () => {
	// jsdom seals `Location`, so observing a navigation means swapping the whole object for one
	// whose `assign` is a spy, then putting the real one back for the suites that need live
	// `hash` behaviour.
	const realLocation = window.location;
	let assign: jest.Mock;

	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
		assign = jest.fn();
		Reflect.deleteProperty( window, 'location' );
		( window as { location: unknown } ).location = { ...realLocation, assign };
	} );

	afterEach( () => {
		Reflect.deleteProperty( window, 'location' );
		( window as { location: unknown } ).location = realLocation;
	} );

	it( 'routes to the event\'s own page in the catalog', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		fireEvent.click( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) );

		expect( assign ).toHaveBeenCalledWith( 'https://example.test/wp-admin/admin.php?page=reservant-services#/2' );
	} );

	it( 'is drawn but inert when the events entitlement is absent - the page it would open no longer exists', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith();

		renderWithClient( <CalendarScreen /> );
		fireEvent.click( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) );

		expect( assign ).not.toHaveBeenCalled();
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - the staff colour legend', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	it( 'decodes each active staff colour and the neutral event key under the grid', async () => {
		stubAdminBoot();
		respondWith( {
			resources: [
				resourceFixture(),
				resourceFixture( { id: 2, name: 'Billie' } ),
				resourceFixture( { id: 3, name: 'Zoe', status: 'inactive' } ),
			],
		} );

		renderWithClient( <CalendarScreen /> );
		const legend = await screen.findByRole( 'list', { name: 'Legend' } );

		expect( within( legend ).getByText( 'Alex' ) ).toBeInTheDocument();
		expect( within( legend ).getByText( 'Billie' ) ).toBeInTheDocument();
		// The active roster only, matching the staff select beside it - a departed member's
		// historical block is decoded by opening it, not by a key that grows forever.
		expect( within( legend ).queryByText( 'Zoe' ) ).not.toBeInTheDocument();
		expect( within( legend ).getByText( 'Event sitting' ) ).toBeInTheDocument();
	} );

	it( 'never renders on a monochrome site - one implicit member gives colour nothing to mean', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events', 'seat-maps' ] } );
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();

		expect( screen.queryByRole( 'list', { name: 'Legend' } ) ).not.toBeInTheDocument();
	} );

	it( 'goes away while the type filter narrows to events, where the one neutral grey is every block', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		expect( await screen.findByRole( 'list', { name: 'Legend' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Events' } ) );
		await waitFor( () => expect( screen.queryByRole( 'list', { name: 'Legend' } ) ).not.toBeInTheDocument() );
	} );

	it( 'holds back the event key where events are neither sold nor left in the window', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		respondWith( { occurrences: [] } );

		renderWithClient( <CalendarScreen /> );
		const legend = await screen.findByRole( 'list', { name: 'Legend' } );

		expect( within( legend ).getByText( 'Alex' ) ).toBeInTheDocument();
		expect( within( legend ).queryByText( 'Event sitting' ) ).not.toBeInTheDocument();
	} );
} );

describe( 'CalendarScreen - the monochrome grid without the staff addon', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		window.sessionStorage.clear();
	} );

	/** The block element a rendered title sits in - where `eventPropGetter`'s inline style lands. */
	function blockFor( title: HTMLElement ): HTMLElement {
		const block = title.closest( '.rbc-event' );
		if ( null === block ) {
			throw new Error( 'the rendered title is not inside an .rbc-event block' );
		}
		return block as HTMLElement;
	}

	it( 'paints a booking in the neutral grey rather than the implicit member\'s palette hue', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events', 'seat-maps' ] } );
		respondWith();

		renderWithClient( <CalendarScreen /> );
		const block = blockFor( await screen.findByText( 'Jane Doe - Haircut' ) );

		expect( block.style.borderLeft ).toBe( '4px solid #6b7280' );
	} );

	it( 'keeps the staff palette wherever the staff filter itself shows', async () => {
		stubAdminBoot();
		respondWith();

		renderWithClient( <CalendarScreen /> );
		const block = blockFor( await screen.findByText( 'Jane Doe - Haircut' ) );

		// `colorFor(1)`: resource id 1 lands on the palette's second hue.
		expect( block.style.borderLeft ).toBe( '4px solid #eb6834' );
	} );
} );

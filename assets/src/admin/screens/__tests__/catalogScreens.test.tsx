import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { Resource, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { ApiError } from '../../../shared';
import { ServicesScreen } from '../ServicesScreen';
import { StaffScreen } from '../StaffScreen';

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

window.scrollTo = jest.fn();

function setBootConfig(): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [ 'reservant_manage_bookings', 'reservant_manage_settings' ],
		currency: 'EUR',
		timezone: 'Europe/Athens',
		granularityMin: 5,
		// The staff drawer's blackout DateField reads this off the bootstrap; leaving it out would
		// hand react-day-picker an undefined week start and let a library default leak into a grid
		// every other admin surface draws from the option.
		startOfWeek: 1,
		// The weekly-rule and blackout TimeFields render the site time_format on their faces now;
		// `H:i` spells exactly the machine `HH:mm` strings the assertions below read, so the suite
		// keeps asserting one string that means both the display and the wire value.
		timeFormat: 'H:i',
	};
}

/** The optional `queryClient` lets a test seed or inspect the cache - the staff delete suite reads `['calendar']`'s invalidation off it. */
function renderWithClient( ui: ReactElement, queryClient?: QueryClient ) {
	const client = queryClient ?? new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ client }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
}

/** `ServicesAdminController::present()`'s shape - every field the `Service` type declares. */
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

/** `ResourcesAdminController::present()`'s shape - note NO `exceptions`, which the server no longer attaches. */
function resourceFixture( overrides: Partial< Resource > = {} ): Resource {
	return {
		id: 1,
		wp_user_id: null,
		name: 'Alex',
		email: null,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		service_ids: [],
		rules: [],
		...overrides,
	};
}

/**
 * Final-review finding: `useServices()`/`useResources()` never sent `include_inactive`, and the
 * route defaults it to `false`, so both catalog screens could only ever see active rows - yet both
 * ship an "Inactive" status option, and `ServicesScreen` actively steers the admin into it on a 409
 * `referenced` delete ("Deactivate it instead."). Accepting that made the row vanish with no filter,
 * toggle or affordance to bring it back: a one-way door.
 */
describe( 'ServicesScreen - inactive services stay reachable', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( {
					services: [ serviceFixture( { id: 1, name: 'Haircut' } ), serviceFixture( { id: 2, name: 'Retired Shave', status: 'inactive' } ) ],
				} );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'asks the server for the full catalog, inactive rows included', async () => {
		renderWithClient( <ServicesScreen /> );

		await screen.findByRole( 'button', { name: 'Haircut' } );
		const servicePaths = mockedApiFetch.mock.calls.map( ( [ path ] ) => path ).filter( ( path ) => path.startsWith( '/admin/services' ) );
		expect( servicePaths ).not.toHaveLength( 0 );
		for ( const path of servicePaths ) {
			expect( path ).toContain( 'include_inactive=1' );
		}
	} );

	it( 'hides inactive rows by default but reveals them through the toggle', async () => {
		renderWithClient( <ServicesScreen /> );

		await screen.findByRole( 'button', { name: 'Haircut' } );
		expect( screen.queryByRole( 'button', { name: 'Retired Shave' } ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByLabelText( 'Show inactive services (1)' ) );

		expect( screen.getByRole( 'button', { name: 'Retired Shave' } ) ).toBeInTheDocument();
	} );

	it( 'lets an inactive service be reached and flipped back to Active on its page', async () => {
		renderWithClient( <ServicesScreen /> );

		await screen.findByRole( 'button', { name: 'Haircut' } );
		fireEvent.click( screen.getByLabelText( 'Show inactive services (1)' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Retired Shave' } ) );
		// The row routes to the service's own page - the Status select lives there
		// now, which is exactly why an unlistable row could never be reactivated.
		expect( window.location.hash ).toBe( '#/2' );

		renderWithClient( <ServicesScreen id="2" /> );
		const status = await screen.findByLabelText( 'Status' );
		expect( status ).toHaveValue( 'inactive' );

		fireEvent.change( status, { target: { value: 'active' } } );
		mockedApiFetch.mockImplementationOnce( () => Promise.resolve( serviceFixture( { id: 2, name: 'Retired Shave', status: 'active' } ) ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( { status: 'active' } );
		} );
	} );

	// The drawer-era "keeps the row visible after deactivating, toggle off" pin retired with the
	// drawer: deactivation happens ON the service's page now, where the Status select itself shows
	// the outcome, and the catalog no longer holds a selection to keep a hidden row alive with.
} );

/**
 * Final-review finding: every 400 the admin API answers carries `message = 'invalid_request'` and
 * the real, translated, per-field sentence in `data.detail` - and each screen's own private
 * `errorMessage()` showed the former. `errorMessage()` now lives next to `ApiError` and prefers
 * `detail`; this pins that the sentence actually reaches the admin's screen.
 */
describe( 'ServicesScreen - a 400 shows the translated sentence, not "invalid_request"', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method || 'POST' === init?.method ) {
				return Promise.reject(
					ApiError.fromResponse(
						{
							code: 'rest_invalid_param',
							message: 'invalid_request',
							data: { status: 400, detail: '"duration_min" must be a positive multiple of 5.' },
						},
						400
					)
				);
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture() ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'toasts the per-field detail sentence', async () => {
		renderWithClient( <ServicesScreen id="1" /> );

		fireEvent.change( await screen.findByLabelText( 'Duration (minutes)' ), { target: { value: '7' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		// Scoped to the snackbar itself: `@wordpress/a11y` also mirrors every notice into its own
		// `aria-live` region, so the same sentence legitimately appears twice in the document.
		const snackbar = await screen.findByTestId( 'snackbar' );
		expect( snackbar ).toHaveTextContent( 'Error: "duration_min" must be a positive multiple of 5.' );
		expect( snackbar ).not.toHaveTextContent( 'invalid_request' );
	} );
} );

// The seating and type locks are the detail pages' business now: `serviceDetail.test.tsx` pins
// the disabled seat map select with its 409 sentence, the strip's "Seating locked" chip, and the
// header's "Type locked" chip (the type is a chip, never a control).

describe( 'StaffScreen - inactive staff stay reachable', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( {
					resources: [ resourceFixture( { id: 1, name: 'Alex' } ), resourceFixture( { id: 2, name: 'Departed Dana', status: 'inactive' } ) ],
				} );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Retired Shave', status: 'inactive' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'asks the server for the full catalog, inactive rows included', async () => {
		renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		const resourcePaths = mockedApiFetch.mock.calls.map( ( [ path ] ) => path ).filter( ( path ) => path.startsWith( '/admin/resources' ) );
		expect( resourcePaths ).not.toHaveLength( 0 );
		for ( const path of resourcePaths ) {
			expect( path ).toContain( 'include_inactive=1' );
		}
	} );

	it( 'hides inactive staff by default but routes to them through the toggle', async () => {
		window.location.hash = '';
		renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		expect( screen.queryByRole( 'button', { name: 'Departed Dana' } ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByLabelText( 'Show inactive staff (1)' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Departed Dana' } ) );

		// The row routes to the member's own page (the detail-only hash convention); the page
		// itself is pinned below, so this test's half is the route.
		expect( window.location.hash ).toBe( '#/2' );
	} );

	it( 'an inactive member can be reached and flipped back on their own page', async () => {
		renderWithClient( <StaffScreen id="2" /> );

		const status = await screen.findByLabelText( 'Status' );
		expect( status ).toHaveValue( 'inactive' );
	} );

	it( 'marks an inactive service in the services checklist rather than hiding the link', async () => {
		// The checklist lives on the member's own page now, so the page is rendered the way the
		// route would - the same record an admin reaches by clicking the row.
		renderWithClient( <StaffScreen id="1" /> );

		expect( await screen.findByLabelText( 'Retired Shave (inactive)' ) ).toBeInTheDocument();
	} );
} );

/**
 * Final-review finding: `<tr onClick>` with no `tabIndex`, `role` or `onKeyDown` was the ONLY way to
 * open a record on four screens, so editing a service or a staff member was mouse-only.
 */
describe( 'catalog tables - keyboard-operable row selection', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 1, name: 'Haircut' } ) ] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [ resourceFixture( { id: 1, name: 'Alex' } ) ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'ServicesScreen: the row control is focusable, named, and routes to the detail page', async () => {
		window.location.hash = '';
		renderWithClient( <ServicesScreen /> );

		const control = await screen.findByRole( 'button', { name: 'Haircut' } );
		expect( within( control.closest( 'tr' ) as HTMLElement ).getByRole( 'button', { name: 'Haircut' } ) ).toBe( control );

		control.focus();
		expect( control ).toHaveFocus();
		fireEvent.click( control );

		expect( window.location.hash ).toBe( '#/1' );
	} );

	it( 'StaffScreen: the row control is focusable, named, and routes to the detail page', async () => {
		window.location.hash = '';
		renderWithClient( <StaffScreen /> );

		const control = await screen.findByRole( 'button', { name: 'Alex' } );
		control.focus();
		expect( control ).toHaveFocus();
		fireEvent.click( control );

		expect( window.location.hash ).toBe( '#/1' );
	} );
} );

/**
 * Task 17 (P5 release): the block's appearance panel and the shortcode both take NUMERIC
 * service and staff ids, and before this no admin screen printed an id to a human - a site
 * owner inserting the block saw two ID fields with no way to learn that "Cut" is service 3.
 * The catalog tables are where those rows already live client-side (the id is in every row the
 * screens render; no new REST work), so each gains an ID column.
 */
describe( 'catalog tables - the ID column the block panel needs', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 41, name: 'Haircut' } ) ] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [ resourceFixture( { id: 73, name: 'Alex' } ) ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'ServicesScreen: every row states its id under an ID header', async () => {
		renderWithClient( <ServicesScreen /> );

		const row = ( await screen.findByRole( 'button', { name: 'Haircut' } ) ).closest( 'tr' ) as HTMLElement;
		expect( screen.getByRole( 'columnheader', { name: 'ID' } ) ).toBeInTheDocument();
		expect( within( row ).getByText( '41' ) ).toBeInTheDocument();
	} );

	it( 'StaffScreen: every row states its id under an ID header', async () => {
		renderWithClient( <StaffScreen /> );

		const row = ( await screen.findByRole( 'button', { name: 'Alex' } ) ).closest( 'tr' ) as HTMLElement;
		expect( screen.getByRole( 'columnheader', { name: 'ID' } ) ).toBeInTheDocument();
		expect( within( row ).getByText( '73' ) ).toBeInTheDocument();
	} );
} );

// The staff editor left its drawer for a page of its own (`StaffDetailPage`) - the uniformity
// ruling: every Set up record edits on a full page, the way `serviceDetail.test.tsx` pins for
// services. These pin the page's create-then-detail motion, the save re-seed, and the weekly
// rules editor's row-preserving behaviour on that page.

describe( "StaffScreen - the member's own page", () => {
	/** One resource list, re-read by every refetch - mutate it to model the server changing. */
	let resourceList: Resource[];

	beforeEach( () => {
		setBootConfig();
		window.location.hash = '';
		resourceList = [ resourceFixture( { id: 1, name: 'Alex', service_ids: [ 9 ] } ) ];
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: resourceList } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( '"New staff member" routes to the blank create page', async () => {
		const { unmount } = renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'New staff member' } ) );
		expect( window.location.hash ).toBe( '#/new' );
		unmount();

		renderWithClient( <StaffScreen id="new" /> );
		expect( screen.getByLabelText( 'Name' ) ).toHaveValue( '' );
		// A blank name cannot be saved.
		expect( screen.getByRole( 'button', { name: 'Save staff member' } ) ).toBeDisabled();
		// A record that does not exist yet has no status to flip, no blackout panel and nothing
		// to delete - all three arrive with the first save's page.
		expect( screen.queryByLabelText( 'Status' ) ).not.toBeInTheDocument();
		expect( screen.queryByText( 'Exceptions (this staff member)' ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'Delete staff member' } ) ).not.toBeInTheDocument();
	} );

	it( 'a successful save stays on the page, re-seeded from the SERVER answer', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				// The server answers a name the client never typed, so the assertion below can only
				// pass if the form re-seeds from the ANSWER rather than keeping local state.
				return Promise.resolve( resourceFixture( { id: 1, name: 'Alexandra (normalized)', service_ids: [ 9 ] } ) );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: resourceList } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <StaffScreen id="1" /> );

		fireEvent.change( await screen.findByLabelText( 'Name' ), { target: { value: 'Alexandra' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save staff member' } ) );

		// Staying put is the decision under test - an existing member's save lands on the same
		// page, showing what the server stored.
		await waitFor( () => expect( screen.getByLabelText( 'Name' ) ).toHaveValue( 'Alexandra (normalized)' ) );
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member saved.' );
		expect( window.location.hash ).toBe( '' );
	} );

	it( 'the FIRST save of a new member routes to their page, where the exceptions panel lives', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'POST' === init?.method && '/admin/resources' === path ) {
				const created = resourceFixture( { id: 5, name: 'Nia', service_ids: [] } );
				resourceList = [ ...resourceList, created ];
				return Promise.resolve( created );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: resourceList } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		const { unmount } = renderWithClient( <StaffScreen id="new" /> );
		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Nia' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save staff member' } ) );

		// The reason creation routes onward at all: the panel a new member's onboarding
		// continues into is gated on a persisted row, and their page is where it lives.
		await waitFor( () => expect( window.location.hash ).toBe( '#/5' ) );
		unmount();

		renderWithClient( <StaffScreen id="5" /> );
		expect( await screen.findByText( 'Exceptions (this staff member)' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Delete staff member' } ) ).toBeInTheDocument();
	} );

	it( 'deactivating through the Status select stays on the page, re-seeded', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				resourceList = [ resourceFixture( { id: 1, name: 'Alex', status: 'inactive', service_ids: [ 9 ] } ) ];
				return Promise.resolve( resourceList[ 0 ] );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: resourceList } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <StaffScreen id="1" /> );

		fireEvent.change( await screen.findByLabelText( 'Status' ), { target: { value: 'inactive' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save staff member' } ) );

		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member saved.' );
		// An ordinary save is not an exit: the page holds, reading what is now stored, and the
		// list's "Show inactive staff" toggle is where the row reads on the way back.
		expect( window.location.hash ).toBe( '' );
		expect( screen.getByLabelText( 'Status' ) ).toHaveValue( 'inactive' );
	} );

	it( 'a SPLIT day keeps both windows, and a TimeField edit touches only its own', async () => {
		resourceList = [
			resourceFixture( {
				id: 1,
				name: 'Alex',
				service_ids: [ 9 ],
				rules: [
					{ id: 11, resource_id: 1, weekday: 1, start_time: '09:00', end_time: '12:00', valid_from: null, valid_to: null },
					{ id: 12, resource_id: 1, weekday: 1, start_time: '13:00', end_time: '17:00', valid_from: null, valid_to: null },
				],
			} ),
		];

		renderWithClient( <StaffScreen id="1" /> );

		// Two windows on one weekday, each with its own pair of fields - the shape that is easiest
		// to collapse in a control swap.
		const starts = await screen.findAllByLabelText( 'Start' );
		expect( starts.map( ( trigger ) => trigger.textContent ) ).toEqual( [ '09:00', '13:00' ] );

		fireEvent.click( starts[ 1 ] as HTMLElement );
		fireEvent.mouseDown( screen.getByRole( 'option', { name: '14:00' } ) );

		mockedApiFetch.mockImplementationOnce( () =>
			Promise.resolve( resourceFixture( { id: 1, name: 'Alex', service_ids: [ 9 ] } ) )
		);
		fireEvent.click( screen.getByRole( 'button', { name: 'Save staff member' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( {
				rules: [
					{ weekday: 1, start_time: '09:00', end_time: '12:00' },
					{ weekday: 1, start_time: '14:00', end_time: '17:00' },
				],
			} );
		} );
	} );

	it( 'an off-granularity stored time (09:37) survives an unrelated save byte-identical', async () => {
		resourceList = [
			resourceFixture( {
				id: 1,
				name: 'Alex',
				service_ids: [ 9 ],
				rules: [ { id: 11, resource_id: 1, weekday: 2, start_time: '09:37', end_time: '17:00', valid_from: null, valid_to: null } ],
			} ),
		];

		renderWithClient( <StaffScreen id="1" /> );

		// Shown verbatim - the REST side checks only the HH:mm shape, so a legacy row off the
		// granularity grid is legal data, and snapping it on display would turn "rename, save"
		// into a silent edit of a time nobody touched.
		expect( await screen.findByLabelText( 'Start' ) ).toHaveTextContent( '09:37' );

		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Alexandra' } } );
		mockedApiFetch.mockImplementationOnce( () =>
			Promise.resolve( resourceFixture( { id: 1, name: 'Alexandra', service_ids: [ 9 ] } ) )
		);
		fireEvent.click( screen.getByRole( 'button', { name: 'Save staff member' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( {
				rules: [ { weekday: 2, start_time: '09:37', end_time: '17:00' } ],
			} );
		} );
	} );
} );

/**
 * Staff deletion: `DELETE /admin/resources/{id}` was served and tested server-side from the start,
 * but no admin surface ever called it - the ServicesScreen delete flow simply never got its staff
 * twin. These pin the flow's three outcomes (confirmed delete, the 409 `referenced` refusal with
 * its inline deactivation offer, and Escape dismissing only the stacked confirm) plus the one
 * wiring difference from the services delete: `['calendar']` must be invalidated too, because the
 * grid is drawn per staff member and `['resources']` alone would leave it showing a column for
 * somebody who no longer exists.
 */
describe( 'StaffScreen - the delete flow', () => {
	beforeEach( () => {
		setBootConfig();
		window.location.hash = '#/1';
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'DELETE' === init?.method && '/admin/resources/1' === path ) {
				return Promise.resolve( undefined );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [ resourceFixture( { id: 1, name: 'Alex', service_ids: [ 9 ] } ) ] } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'delete asks first, then removes, routes back to the list, and invalidates the calendar', async () => {
		const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
		// A cached calendar window, as CalendarScreen would have left one behind on navigation.
		queryClient.setQueryData( [ 'calendar', { from: '2026-08-24', to: '2026-08-31' }, null ], { days: [] } );

		renderWithClient( <StaffScreen id="1" />, queryClient );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Delete staff member' } ) );

		// Nothing leaves the client until the styled confirm is answered.
		expect( mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'DELETE' === init?.method ) ).toBeUndefined();

		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).getByRole( 'button', { name: 'Delete' } ) );

		await waitFor( () => {
			const del = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'DELETE' === init?.method );
			expect( del?.[ 0 ] ).toBe( '/admin/resources/1' );
		} );
		// The record this page was editing no longer exists, so the route leaves it for the list.
		await waitFor( () => expect( window.location.hash ).toBe( '' ) );
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member deleted.' );

		// The wiring difference from the services delete: the removed member changes what the
		// calendar shows, so the cached window must be marked stale alongside the catalog.
		expect( queryClient.getQueryState( [ 'calendar', { from: '2026-08-24', to: '2026-08-31' }, null ] )?.isInvalidated ).toBe( true );
	} );

	it( 'a referenced delete refuses, offers deactivation on the page, and deactivating leaves for the list', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'DELETE' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( resourceFixture( { id: 1, name: 'Alex', status: 'inactive', service_ids: [ 9 ] } ) );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [ resourceFixture( { id: 1, name: 'Alex', service_ids: [ 9 ] } ) ] } );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 9, name: 'Shave' } ) ] } );
			}
			if ( path.startsWith( '/admin/exceptions' ) ) {
				return Promise.resolve( { exceptions: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <StaffScreen id="1" /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Delete staff member' } ) );

		// Step one: the styled confirm.
		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).getByRole( 'button', { name: 'Delete' } ) );

		// Step two: the 409 answer renders the deactivation affordance in the danger zone,
		// adjacent to the Delete button that provoked it - a Notice, not just a toast.
		await screen.findByText( 'This staff member is still named by existing bookings and cannot be deleted.' );
		fireEvent.click( screen.getByRole( 'button', { name: 'Deactivate them instead.' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( put?.[ 0 ] ).toBe( '/admin/resources/1' );
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( { status: 'inactive' } );
		} );
		// Deactivation ends the errand the delete began - the admin is leaving this record, and
		// the outcome reads in the list, under "Show inactive staff".
		await waitFor( () => expect( window.location.hash ).toBe( '' ) );
	} );

	it( 'Escape with the delete confirm open closes the confirm, never the page under it', async () => {
		renderWithClient( <StaffScreen id="1" /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Delete staff member' } ) );
		expect( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).toBeInTheDocument();

		fireEvent.keyDown( document, { key: 'Escape' } );

		expect( screen.queryByRole( 'dialog', { name: 'Delete staff member?' } ) ).not.toBeInTheDocument();
		// The page is no overlay: it holds, form intact.
		expect( screen.getByLabelText( 'Name' ) ).toHaveValue( 'Alex' );
	} );
} );

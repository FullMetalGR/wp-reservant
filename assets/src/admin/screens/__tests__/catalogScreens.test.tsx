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

	it( 'lets an inactive service be selected and flipped back to Active', async () => {
		renderWithClient( <ServicesScreen /> );

		await screen.findByRole( 'button', { name: 'Haircut' } );
		fireEvent.click( screen.getByLabelText( 'Show inactive services (1)' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Retired Shave' } ) );

		// The Status select only renders for a SELECTED row - which is exactly why an unlistable row
		// could never be reactivated.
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

	it( 'keeps the row being edited visible after deactivating it, toggle off', async () => {
		// The old form of this test let every list refetch keep answering `active` for id 1, which
		// stopped proving anything once the editor moved into a drawer: an always-active list keeps
		// the row visible with or without the `id === selectedId` clause, so the assertion could not
		// fail even if the clause were dropped. Here the refetch answers `inactive` after the save,
		// so the row surviving with the toggle off can only be the clause - the selection held
		// across the drawer closing - doing its job.
		let listStatus: Service[ 'status' ] = 'active';
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				listStatus = 'inactive';
				return Promise.resolve( serviceFixture( { id: 1, name: 'Haircut', status: 'inactive' } ) );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 1, name: 'Haircut', status: listStatus } ) ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <ServicesScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
		const status = await screen.findByLabelText( 'Status' );
		fireEvent.change( status, { target: { value: 'inactive' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		// A successful save closes the drawer; the row it touched must not vanish with it - a row
		// that disappears the moment the drawer closes reads as a deletion, not a deactivation.
		await waitFor( () => expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument() );
		// Once the refetch lands the row answers `inactive` (its chip says so) - and it is still listed.
		await waitFor( () => expect( screen.getByText( 'Inactive' ) ).toBeInTheDocument() );
		expect( screen.getByRole( 'button', { name: 'Haircut' } ) ).toBeInTheDocument();
	} );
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
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( 'toasts the per-field detail sentence', async () => {
		renderWithClient( <ServicesScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
		fireEvent.change( screen.getByLabelText( 'Duration (minutes)' ), { target: { value: '7' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		// Scoped to the snackbar itself: `@wordpress/a11y` also mirrors every notice into its own
		// `aria-live` region, so the same sentence legitimately appears twice in the document.
		const snackbar = await screen.findByTestId( 'snackbar' );
		expect( snackbar ).toHaveTextContent( 'Error: "duration_min" must be a positive multiple of 5.' );
		expect( snackbar ).not.toHaveTextContent( 'invalid_request' );
	} );
} );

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

	it( 'hides inactive staff by default but reveals and selects them through the toggle', async () => {
		renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		expect( screen.queryByRole( 'button', { name: 'Departed Dana' } ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByLabelText( 'Show inactive staff (1)' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Departed Dana' } ) );

		const status = await screen.findByLabelText( 'Status' );
		expect( status ).toHaveValue( 'inactive' );
	} );

	it( 'marks an inactive service in the services checklist rather than hiding the link', async () => {
		renderWithClient( <StaffScreen /> );

		// The old assertion read the checklist straight off the page, which stopped describing
		// correct behaviour when the editor moved into a drawer: the checklist only exists once an
		// editor is open, so the row is selected first - the same gesture an admin makes.
		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
		expect( within( drawer ).getByLabelText( 'Retired Shave (inactive)' ) ).toBeInTheDocument();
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

	it( 'ServicesScreen: the row control is focusable, named, and opens the editor', async () => {
		renderWithClient( <ServicesScreen /> );

		const control = await screen.findByRole( 'button', { name: 'Haircut' } );
		expect( within( control.closest( 'tr' ) as HTMLElement ).getByRole( 'button', { name: 'Haircut' } ) ).toBe( control );

		control.focus();
		expect( control ).toHaveFocus();
		fireEvent.click( control );

		expect( await screen.findByLabelText( 'Status' ) ).toBeInTheDocument();
		expect( control ).toHaveAttribute( 'aria-current', 'true' );
	} );

	it( 'StaffScreen: the row control is focusable, named, and opens the editor', async () => {
		renderWithClient( <StaffScreen /> );

		const control = await screen.findByRole( 'button', { name: 'Alex' } );
		control.focus();
		expect( control ).toHaveFocus();
		fireEvent.click( control );

		expect( await screen.findByLabelText( 'Status' ) ).toBeInTheDocument();
		expect( control ).toHaveAttribute( 'aria-current', 'true' );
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

/**
 * The admin-redesign move: the service editor now lives in the right-hand drawer `Modal` the
 * booking screens already use. With a real catalog on screen the old below-the-table form sat past
 * a full scroll of rows - a row click changed nothing visible and Save lived below everything.
 * These pin the behaviours the overlay introduces: open-on-empty for "New service",
 * close-on-success, the two-step referenced-delete flow surviving inside the drawer, the stacked
 * confirm not taking the drawer down with it on Escape, and the discard prompt guarding dismissal.
 */
describe( 'ServicesScreen - the editor drawer', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path ) => {
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 1, name: 'Haircut' } ) ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );
	} );

	it( '"New service" opens the drawer on an empty form', async () => {
		renderWithClient( <ServicesScreen /> );

		await screen.findByRole( 'button', { name: 'Haircut' } );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'New service' } ) );

		const drawer = screen.getByRole( 'dialog', { name: 'New service' } );
		expect( within( drawer ).getByLabelText( 'Name' ) ).toHaveValue( '' );
		// A blank name cannot be saved, and a record that does not exist yet has nothing to delete.
		expect( within( drawer ).getByRole( 'button', { name: 'Save service' } ) ).toBeDisabled();
		expect( within( drawer ).queryByRole( 'button', { name: 'Delete service' } ) ).not.toBeInTheDocument();
	} );

	it( 'a successful save closes the drawer and keeps the saved row highlighted', async () => {
		renderWithClient( <ServicesScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit service' } );
		fireEvent.change( within( drawer ).getByLabelText( 'Name' ), { target: { value: 'Haircut Deluxe' } } );

		mockedApiFetch.mockImplementationOnce( () => Promise.resolve( serviceFixture( { id: 1, name: 'Haircut Deluxe' } ) ) );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save service' } ) );

		// Close-on-success is the decision under test: the saved result reads in the LIST, which
		// the drawer covers - so the drawer gets out of the way and leaves the row marked.
		await waitFor( () => expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument() );
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Service saved.' );
		expect( screen.getByRole( 'button', { name: 'Haircut' } ) ).toHaveAttribute( 'aria-current', 'true' );
	} );

	it( 'a referenced delete refuses, offers deactivation inside the drawer, and deactivating closes it', async () => {
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'DELETE' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( serviceFixture( { id: 1, name: 'Haircut', status: 'inactive' } ) );
			}
			if ( path.startsWith( '/admin/services' ) ) {
				return Promise.resolve( { services: [ serviceFixture( { id: 1, name: 'Haircut' } ) ] } );
			}
			if ( path.startsWith( '/admin/seat-maps' ) ) {
				return Promise.resolve( { seat_maps: [] } );
			}
			return Promise.reject( new Error( `unexpected path: ${ path }` ) );
		} );

		renderWithClient( <ServicesScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit service' } );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Delete service' } ) );

		// Step one: the styled confirm, stacked above the drawer.
		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Delete service?' } ) ).getByRole( 'button', { name: 'Delete' } ) );

		// Step two: the 409 answer renders the deactivation affordance inside the still-open
		// drawer, adjacent to the Delete button that provoked it.
		await within( drawer ).findByText( 'This service is still used by existing bookings and cannot be deleted.' );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Deactivate it instead.' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( { status: 'inactive' } );
		} );
		// Deactivation is a save, and a landed save closes the drawer.
		await waitFor( () => expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument() );
	} );

	it( 'Escape with the delete confirm open closes the confirm, never the drawer under it', async () => {
		renderWithClient( <ServicesScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Delete service' } ) );
		expect( screen.getByRole( 'dialog', { name: 'Delete service?' } ) ).toBeInTheDocument();

		// Both Modals listen for Escape on the document, so one keypress reaches both listeners.
		// The drawer must ignore it while the confirm is up - otherwise dismissing the confirm
		// would also throw away the form underneath it.
		fireEvent.keyDown( document, { key: 'Escape' } );

		expect( screen.queryByRole( 'dialog', { name: 'Delete service?' } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'dialog', { name: 'Edit service' } ) ).toBeInTheDocument();
	} );

	it( 'a dirty drawer asks before discarding and honours a refusal', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' ).mockReturnValue( false );
		try {
			renderWithClient( <ServicesScreen /> );

			fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
			fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Haircut Deluxe' } } );

			// Escape and backdrop clicks are dismissal accidents the old always-on-screen form
			// could not have; typed input must never be discarded silently.
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).toHaveBeenCalled();
			expect( screen.getByRole( 'dialog', { name: 'Edit service' } ) ).toBeInTheDocument();

			confirmSpy.mockReturnValue( true );
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'a clean drawer closes without asking', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			renderWithClient( <ServicesScreen /> );

			fireEvent.click( await screen.findByRole( 'button', { name: 'Haircut' } ) );
			fireEvent.keyDown( document, { key: 'Escape' } );

			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
			expect( confirmSpy ).not.toHaveBeenCalled();
		} finally {
			confirmSpy.mockRestore();
		}
	} );
} );

/**
 * The admin-redesign move, staff edition: the editor now lives in the same right-hand drawer
 * `Modal` as the services editor, Save pinned in the footer. Unlike that drawer this one STAYS
 * OPEN after a save - the per-resource blackout panel only exists for a persisted row, so the
 * first save of a new staff member is what makes the second half of the editor appear, and
 * closing at that moment would interrupt the one onboarding motion (hours, save, vacation dates)
 * the panel exists for. These pin: open-on-empty, stay-open with the form re-seeded from the
 * server's answer, the blackout panel appearing after a create, the `id === selectedId` list
 * clause against a refetch that really answers `inactive`, the discard prompt (including a
 * half-typed blackout), and the two weekly-rules behaviours that are easiest to break in a
 * control swap - a split day, and an off-granularity stored time surviving a save untouched.
 */
describe( 'StaffScreen - the editor drawer', () => {
	/** One resource list, re-read by every refetch - mutate it to model the server changing. */
	let resourceList: Resource[];

	beforeEach( () => {
		setBootConfig();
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

	it( '"New staff member" opens the drawer on an empty form', async () => {
		renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'New staff member' } ) );

		const drawer = screen.getByRole( 'dialog', { name: 'New staff member' } );
		expect( within( drawer ).getByLabelText( 'Name' ) ).toHaveValue( '' );
		// A blank name cannot be saved.
		expect( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) ).toBeDisabled();
		// And a record that does not exist yet has no blackout panel - it appears after the save.
		expect( within( drawer ).queryByText( 'Exceptions (this staff member)' ) ).not.toBeInTheDocument();
	} );

	it( 'a successful save keeps the drawer open, re-seeded from the SERVER answer, and clean', async () => {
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
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			renderWithClient( <StaffScreen /> );

			fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
			const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
			fireEvent.change( within( drawer ).getByLabelText( 'Name' ), { target: { value: 'Alexandra' } } );
			fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) );

			// Stay-open is the decision under test - the drawer survives the save, showing what the
			// server stored.
			await waitFor( () =>
				expect( within( screen.getByRole( 'dialog', { name: 'Edit staff member' } ) ).getByLabelText( 'Name' ) ).toHaveValue(
					'Alexandra (normalized)'
				)
			);
			expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member saved.' );

			// The baseline moved with the re-seed: closing right after a landed save must not
			// prompt about changes that are no longer unsaved.
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).not.toHaveBeenCalled();
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'the blackout panel appears inside the still-open drawer after the FIRST save of a new member', async () => {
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

		renderWithClient( <StaffScreen /> );

		await screen.findByRole( 'button', { name: 'Alex' } );
		fireEvent.click( screen.getByRole( 'button', { name: 'New staff member' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'New staff member' } );
		fireEvent.change( within( drawer ).getByLabelText( 'Name' ), { target: { value: 'Nia' } } );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) );

		// The reason this drawer stays open at all: the panel a new member's onboarding continues
		// into is gated on a persisted row, and it must arrive WITHOUT reopening anything.
		const editDrawer = await screen.findByRole( 'dialog', { name: 'Edit staff member' } );
		expect( await within( editDrawer ).findByText( 'Exceptions (this staff member)' ) ).toBeInTheDocument();
	} );

	it( 'keeps the row being edited visible after deactivating it, toggle off', async () => {
		// Same trap the Services test fixed: a fixture that answers `active` on every refetch keeps
		// the row visible with or without the `id === selectedId` clause, so the assertion could
		// never fail. Here the refetch answers `inactive` after the save - the row surviving with
		// the toggle off can only be the clause doing its job.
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

		renderWithClient( <StaffScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
		fireEvent.change( within( drawer ).getByLabelText( 'Status' ), { target: { value: 'inactive' } } );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) );

		// Wait for the save to LAND (the toast is its landing signal) before closing: the Status
		// select reads `inactive` from local state the moment it is changed, so asserting on it
		// would race the `onSuccess` re-baseline and turn the clean close below into a prompt.
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member saved.' );
		fireEvent.keyDown( document, { key: 'Escape' } );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();

		// Once the refetch lands the row answers `inactive` (its chip says so) - and it is still
		// listed, toggle off: a row that vanishes the moment the drawer closes reads as a deletion.
		await waitFor( () => expect( screen.getByText( 'Inactive' ) ).toBeInTheDocument() );
		expect( screen.getByRole( 'button', { name: 'Alex' } ) ).toBeInTheDocument();
	} );

	it( 'a dirty drawer asks before discarding - a half-typed blackout counts - and honours a refusal', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' ).mockReturnValue( false );
		try {
			renderWithClient( <StaffScreen /> );

			fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
			const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
			fireEvent.change( within( drawer ).getByLabelText( 'Name' ), { target: { value: 'Alexandra' } } );

			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).toHaveBeenCalled();
			expect( screen.getByRole( 'dialog', { name: 'Edit staff member' } ) ).toBeInTheDocument();

			confirmSpy.mockReturnValue( true );
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();

			// The blackout add form is unsaved input too: "Add date" was never pressed, so a
			// dismissal is the only thing that can lose what was typed into it.
			confirmSpy.mockClear();
			confirmSpy.mockReturnValue( false );
			fireEvent.click( screen.getByRole( 'button', { name: 'Alex' } ) );
			const reopened = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
			fireEvent.change( within( reopened ).getByLabelText( 'Reason (note only, not stored)' ), { target: { value: 'dentist' } } );
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).toHaveBeenCalled();
			expect( screen.getByRole( 'dialog', { name: 'Edit staff member' } ) ).toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'unticking and re-ticking a service is not "dirty" - the compare is canonical, not positional', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			renderWithClient( <StaffScreen /> );

			fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
			const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );

			// Removing re-filters the array, re-ticking appends - same content, new order. A
			// positional compare would prompt here, and a prompt that cries wolf teaches the admin
			// to click through the one that matters.
			fireEvent.click( within( drawer ).getByLabelText( 'Shave' ) );
			fireEvent.click( within( drawer ).getByLabelText( 'Shave' ) );

			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).not.toHaveBeenCalled();
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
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

		renderWithClient( <StaffScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );

		// Two windows on one weekday, each with its own pair of fields - the shape that is easiest
		// to collapse in a control swap.
		const starts = within( drawer ).getAllByLabelText( 'Start' );
		expect( starts.map( ( trigger ) => trigger.textContent ) ).toEqual( [ '09:00', '13:00' ] );

		fireEvent.click( starts[ 1 ] as HTMLElement );
		fireEvent.mouseDown( within( drawer ).getByRole( 'option', { name: '14:00' } ) );

		mockedApiFetch.mockImplementationOnce( () =>
			Promise.resolve( resourceFixture( { id: 1, name: 'Alex', service_ids: [ 9 ] } ) )
		);
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) );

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

		renderWithClient( <StaffScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );

		// Shown verbatim - the REST side checks only the HH:mm shape, so a legacy row off the
		// granularity grid is legal data, and snapping it on display would turn "rename, save"
		// into a silent edit of a time nobody touched.
		expect( within( drawer ).getByLabelText( 'Start' ) ).toHaveTextContent( '09:37' );

		fireEvent.change( within( drawer ).getByLabelText( 'Name' ), { target: { value: 'Alexandra' } } );
		mockedApiFetch.mockImplementationOnce( () =>
			Promise.resolve( resourceFixture( { id: 1, name: 'Alexandra', service_ids: [ 9 ] } ) )
		);
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save staff member' } ) );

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
 * its inline deactivation offer, and the stacked confirm not taking the drawer down on Escape)
 * plus the one wiring difference from the services delete: `['calendar']` must be invalidated too,
 * because the grid is drawn per staff member and `['resources']` alone would leave it showing a
 * column for somebody who no longer exists.
 */
describe( 'StaffScreen - the delete flow', () => {
	beforeEach( () => {
		setBootConfig();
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

	it( 'delete asks first, then removes, closes the drawer, and invalidates the calendar', async () => {
		const queryClient = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
		// A cached calendar window, as CalendarScreen would have left one behind on navigation.
		queryClient.setQueryData( [ 'calendar', { from: '2026-08-24', to: '2026-08-31' }, null ], { days: [] } );

		renderWithClient( <StaffScreen />, queryClient );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Delete staff member' } ) );

		// Nothing leaves the client until the styled confirm is answered.
		expect( mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'DELETE' === init?.method ) ).toBeUndefined();

		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).getByRole( 'button', { name: 'Delete' } ) );

		await waitFor( () => {
			const del = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'DELETE' === init?.method );
			expect( del?.[ 0 ] ).toBe( '/admin/resources/1' );
		} );
		// The record the drawer was editing no longer exists, so BOTH overlays are gone - and the
		// selection cleared with them, so no phantom highlight survives in the list.
		await waitFor( () => expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument() );
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Staff member deleted.' );

		// The wiring difference from the services delete: the removed member changes what the
		// calendar shows, so the cached window must be marked stale alongside the catalog.
		expect( queryClient.getQueryState( [ 'calendar', { from: '2026-08-24', to: '2026-08-31' }, null ] )?.isInvalidated ).toBe( true );
	} );

	it( 'a referenced delete refuses, offers deactivation inside the drawer, and deactivating closes it', async () => {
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

		renderWithClient( <StaffScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit staff member' } );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Delete staff member' } ) );

		// Step one: the styled confirm, stacked above the drawer.
		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).getByRole( 'button', { name: 'Delete' } ) );

		// Step two: the 409 answer renders the deactivation affordance inside the still-open
		// drawer, adjacent to the Delete button that provoked it - a Notice, not just a toast.
		await within( drawer ).findByText( 'This staff member is still named by existing bookings and cannot be deleted.' );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Deactivate them instead.' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( put?.[ 0 ] ).toBe( '/admin/resources/1' );
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toMatchObject( { status: 'inactive' } );
		} );
		// Deactivation ends the errand the delete began, so - unlike this drawer's ordinary
		// stay-open saves - it closes; the kept selection holds the row in the list.
		await waitFor( () => expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument() );
	} );

	it( 'Escape with the delete confirm open closes the confirm, never the drawer under it', async () => {
		renderWithClient( <StaffScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Alex' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Delete staff member' } ) );
		expect( screen.getByRole( 'dialog', { name: 'Delete staff member?' } ) ).toBeInTheDocument();

		// Both Modals listen for Escape on the document, so one keypress reaches both listeners.
		// The drawer must ignore it while the confirm is up - otherwise dismissing the confirm
		// would also throw away the form underneath it. The form here is CLEAN, which is exactly
		// what makes this pin the overlay guard: without it the drawer would close silently, no
		// discard prompt in the way.
		fireEvent.keyDown( document, { key: 'Escape' } );

		expect( screen.queryByRole( 'dialog', { name: 'Delete staff member?' } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'dialog', { name: 'Edit staff member' } ) ).toBeInTheDocument();
	} );
} );

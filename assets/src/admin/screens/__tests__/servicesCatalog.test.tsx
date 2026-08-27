import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiFetch } from '../../api/client';
import type { Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { ServicesScreen } from '../ServicesScreen';

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

window.scrollTo = jest.fn();

/** `ServicesAdminController::present()`'s shape. Appointments carry NO occurrence keys - the presenter attaches them to events only. */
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

/** An event row with the three derived date-summary fields the catalog renders. */
function eventFixture( overrides: Partial< Service > = {} ): Service {
	return serviceFixture( {
		id: 10,
		name: 'Wine tasting',
		type: 'event',
		capacity: 12,
		occurrences_total: 24,
		occurrences_upcoming: 7,
		next_start_utc: '2026-09-03 18:00:00',
		...overrides,
	} );
}

function stubCatalog( services: Service[] ): void {
	mockedApiFetch.mockReset();
	mockedApiFetch.mockImplementation( ( path ) => {
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( { services } );
		}
		if ( path.startsWith( '/admin/seat-maps' ) ) {
			return Promise.resolve( { seat_maps: [ { id: 4, name: 'Main hall', spec: '', created_at: '2026-01-01 00:00:00' } ] } );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

function renderCatalog() {
	const client = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ client }>
			<ToastProvider>
				<ServicesScreen />
			</ToastProvider>
		</QueryClientProvider>
	);
}

async function awaitRow( name: string ): Promise< void > {
	await waitFor( () => expect( screen.getByText( name ) ).toBeInTheDocument() );
}

beforeEach( () => {
	window.sessionStorage.clear();
	window.location.hash = '';
} );

// -------------------------------------------------------------------------------------------
// The tabbed split: one panel, All / Appointments / Events across the
// top with counts, one table at a time underneath.
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - the catalog tabs on a two-module site', () => {
	it( 'shows the three counted tabs with All active on load, over the All column set', async () => {
		stubAdminBoot();
		stubCatalog( [
			serviceFixture( { id: 1, name: 'Haircut' } ),
			serviceFixture( { id: 2, name: 'Massage' } ),
			eventFixture( { id: 10, name: 'Wine tasting' } ),
		] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.getByRole( 'button', { name: 'All (3)' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByRole( 'button', { name: 'Appointments (2)' } ) ).toHaveAttribute( 'aria-pressed', 'false' );
		expect( screen.getByRole( 'button', { name: 'Events (1)' } ) ).toHaveAttribute( 'aria-pressed', 'false' );

		for ( const header of [ 'ID', 'Name', 'Type', 'Schedule', 'Price', 'Status' ] ) {
			expect( screen.getByRole( 'columnheader', { name: header } ) ).toBeInTheDocument();
		}
		// Seats belongs to the Events tab alone - on All it would sit empty on every appointment row.
		expect( screen.queryByRole( 'columnheader', { name: 'Seats' } ) ).not.toBeInTheDocument();
	} );

	it( 'the Events tab narrows the rows and takes the events column set', async () => {
		stubAdminBoot();
		stubCatalog( [
			serviceFixture( { id: 1, name: 'Haircut' } ),
			eventFixture( { id: 10, name: 'Wine tasting', seat_map_id: 4 } ),
			eventFixture( {
				id: 11,
				name: 'Finished season',
				occurrences_total: 24,
				occurrences_upcoming: 0,
				next_start_utc: null,
			} ),
			eventFixture( { id: 12, name: 'Fresh event', occurrences_total: 0, occurrences_upcoming: 0, next_start_utc: null } ),
		] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Events (3)' } ) );

		expect( screen.queryByText( 'Haircut' ) ).not.toBeInTheDocument();
		for ( const header of [ 'ID', 'Name', 'Dates', 'Next', 'Seats', 'Price', 'Status' ] ) {
			expect( screen.getByRole( 'columnheader', { name: header } ) ).toBeInTheDocument();
		}
		expect( screen.queryByRole( 'columnheader', { name: 'Type' } ) ).not.toBeInTheDocument();

		// Seats answers "which events sell against a grid": the map's NAME, or the plain capacity.
		expect( screen.getByText( 'Main hall' ) ).toBeInTheDocument();

		// The three date states: nothing filed,
		// a season with nothing ahead, and a count - never a span, never an inferred cadence.
		expect( screen.getByText( 'No dates yet' ) ).toBeInTheDocument();
		expect( screen.getAllByText( '0 upcoming of 24' ).length ).toBeGreaterThan( 0 );
		expect( screen.getAllByText( '7 upcoming of 24' ).length ).toBeGreaterThan( 0 );
	} );

	it( 'the Appointments tab takes the appointment column set', async () => {
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ), eventFixture() ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments (1)' } ) );

		for ( const header of [ 'ID', 'Name', 'Duration', 'Price', 'Payment', 'Status' ] ) {
			expect( screen.getByRole( 'columnheader', { name: header } ) ).toBeInTheDocument();
		}
		expect( screen.queryByRole( 'columnheader', { name: 'Seats' } ) ).not.toBeInTheDocument();
		expect( screen.getByText( '30 min' ) ).toBeInTheDocument();
		expect( screen.getByText( 'On-site' ) ).toBeInTheDocument();
	} );

	it( 'the All tab formats its one Schedule column per type, next date beneath the count', async () => {
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut', duration_min: 45 } ), eventFixture() ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.getByText( '45 min' ) ).toBeInTheDocument();
		expect( screen.getByText( '7 upcoming of 24' ) ).toBeInTheDocument();
		// The site's own display formats (F j, Y / H:i), never the browser locale.
		expect( screen.getByText( 'next September 3, 2026 18:00' ) ).toBeInTheDocument();
	} );

	it( 'an appointment row carries its booking-shape sub-line; an event row carries none', async () => {
		stubAdminBoot();
		stubCatalog( [
			serviceFixture( { id: 14, name: 'Colour and toner', duration_min: 120, processing_time_min: 20 } ),
			eventFixture( { id: 31, name: 'Sunrise yoga' } ),
		] );
		renderCatalog();
		await awaitRow( 'Colour and toner' );

		expect( screen.getByText( '120 min, 20 min gap, 1 at a time' ) ).toBeInTheDocument();
		// An event's name stands alone: no repeat rule is stored, so the only honest summary of
		// its dates is the count already in the Schedule cell.
		const eventNameCell = screen.getByRole( 'button', { name: 'Sunrise yoga' } ).closest( 'td' ) as HTMLElement;
		expect( eventNameCell.textContent ).toBe( 'Sunrise yoga' );
	} );

	it( 'the table wears a panel head naming the view with a count, and the Type cell is a chip', async () => {
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ), eventFixture() ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.getByRole( 'heading', { name: 'All services' } ) ).toBeInTheDocument();
		expect( screen.getByText( '2 services' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Appointment' ) ).toHaveClass( 'rv-chip' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Events (1)' } ) );
		expect( screen.getByRole( 'heading', { name: 'Events' } ) ).toBeInTheDocument();
		expect( screen.getByText( '1 service' ) ).toBeInTheDocument();
	} );

	it( 'the tab counts follow the inactive toggle, so they always agree with the rows', async () => {
		stubAdminBoot();
		stubCatalog( [
			serviceFixture( { id: 1, name: 'Haircut' } ),
			serviceFixture( { id: 2, name: 'Retired Shave', status: 'inactive' } ),
			eventFixture( { id: 10, name: 'Wine tasting' } ),
		] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.getByRole( 'button', { name: 'All (2)' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Appointments (1)' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByLabelText( /Show inactive services/ ) );

		expect( screen.getByRole( 'button', { name: 'All (3)' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Appointments (2)' } ) ).toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// Creation on a two-module site: ONE "New service" button whose only job is to open the menu of
// the two typed choices, so the type is chosen before any form opens and both types are always
// exactly one click deep - it does not rename itself with the active tab.
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - the New service menu button', () => {
	function bothTypes(): void {
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ), eventFixture( { id: 10, name: 'Wine tasting' } ) ] );
	}

	it( 'is one button that opens the menu rather than creating anything itself', async () => {
		bothTypes();
		renderCatalog();
		await awaitRow( 'Haircut' );

		const button = screen.getByRole( 'button', { name: 'New service' } );
		expect( button ).toHaveAttribute( 'aria-haspopup', 'menu' );
		// The split button's typed primary and its separate caret are gone.
		expect( screen.queryByRole( 'button', { name: 'New appointment' } ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'More service types' } ) ).not.toBeInTheDocument();

		fireEvent.click( button );
		expect( window.location.hash ).toBe( '' );
		expect( screen.getByRole( 'menu' ) ).toBeInTheDocument();
	} );

	it( 'keeps the same one label on every tab', async () => {
		bothTypes();
		renderCatalog();
		await awaitRow( 'Haircut' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Events (1)' } ) );
		expect( screen.getByRole( 'button', { name: 'New service' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Appointments (1)' } ) );
		expect( screen.getByRole( 'button', { name: 'New service' } ) ).toBeInTheDocument();
	} );

	it( 'the menu holds both types, and picking one routes to its create page - the form is the page, not a drawer', async () => {
		bothTypes();
		renderCatalog();
		await awaitRow( 'Haircut' );

		fireEvent.click( screen.getByRole( 'button', { name: 'New service' } ) );
		const menu = screen.getByRole( 'menu' );
		expect( within( menu ).getByRole( 'menuitem', { name: /New appointment/ } ) ).toBeInTheDocument();

		fireEvent.click( within( menu ).getByRole( 'menuitem', { name: /New event/ } ) );

		expect( window.location.hash ).toBe( '#/new-event' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// The remembered tab: the memory that replaced the owner-facing module toggle. Session-scoped,
// so opening a booking and coming back does not dump the owner on All, while a closed browser
// starts fresh.
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - the active tab survives leaving the screen', () => {
	it( 'comes back on the tab the owner left open, from sessionStorage', async () => {
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ), eventFixture( { id: 10, name: 'Wine tasting' } ) ] );

		const first = renderCatalog();
		await awaitRow( 'Haircut' );
		fireEvent.click( screen.getByRole( 'button', { name: 'Events (1)' } ) );
		first.unmount();

		renderCatalog();
		await awaitRow( 'Wine tasting' );
		expect( screen.getByRole( 'button', { name: 'Events (1)' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.queryByText( 'Haircut' ) ).not.toBeInTheDocument();
	} );

	it( 'garbage in the stored slot falls back to All instead of an empty screen', async () => {
		window.sessionStorage.setItem( 'reservant-services-tab', 'nonsense' );
		stubAdminBoot();
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ), eventFixture( { id: 10, name: 'Wine tasting' } ) ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.getByRole( 'button', { name: 'All (2)' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
	} );
} );

// -------------------------------------------------------------------------------------------
// The packagings: what one licence, both, or none makes of the same screen.
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - the catalog under one module', () => {
	it( 'an appointments-only site has no tabs and reads the appointment columns', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ) ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.queryByRole( 'button', { name: /^All \(/ } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'columnheader', { name: 'Duration' } ) ).toBeInTheDocument();
		expect( screen.queryByRole( 'columnheader', { name: 'Type' } ) ).not.toBeInTheDocument();
	} );

	it( 'an events-only site has no tabs and reads the event columns', async () => {
		stubAdminBoot( { entitlements: [ 'events' ] } );
		stubCatalog( [ eventFixture( { id: 10, name: 'Wine tasting' } ) ] );
		renderCatalog();
		await awaitRow( 'Wine tasting' );

		expect( screen.queryByRole( 'button', { name: /^All \(/ } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'columnheader', { name: 'Seats' } ) ).toBeInTheDocument();
	} );

	it( 'a single-module site creates with one plain button and no type step at all', async () => {
		stubAdminBoot( { entitlements: [ 'events' ] } );
		stubCatalog( [ eventFixture( { id: 10, name: 'Wine tasting' } ) ] );
		renderCatalog();
		await awaitRow( 'Wine tasting' );

		expect( screen.queryByRole( 'button', { name: 'New service' } ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'New appointment' } ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'New event' } ) );

		// The button already answered the type question; the create page it routes to never asks
		// again (`serviceDetail.test.tsx` pins that page's fields).
		expect( window.location.hash ).toBe( '#/new-event' );
	} );

	it( 'a site entitled to nothing gets no create button at all', async () => {
		stubAdminBoot( { entitlements: [] } );
		stubCatalog( [ serviceFixture( { id: 1, name: 'Haircut' } ) ] );
		renderCatalog();
		await awaitRow( 'Haircut' );

		expect( screen.queryByRole( 'button', { name: /^New / } ) ).not.toBeInTheDocument();
	} );

	it( 'a lapsed seat-maps addon still NAMES the grid in the Seats column, off the row itself', async () => {
		// The seat-maps routes are withheld on this packaging, so the map list can never load -
		// the name rides on the service row (`seat_map_name`) precisely for this case.
		stubAdminBoot( { entitlements: [ 'events' ] } );
		stubCatalog( [ eventFixture( { id: 10, name: 'Wine tasting', seat_map_id: 4, seat_map_name: 'Cellar room' } ) ] );
		renderCatalog();
		await awaitRow( 'Wine tasting' );

		expect( screen.getByText( 'Cellar room' ) ).toBeInTheDocument();
		expect( mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).startsWith( '/admin/seat-maps' ) ) ).toBe( false );
	} );

	it( 'a lapsed module keeps its rows on the table: legacy rows of the other type bring the tabs back', async () => {
		// An events-only licence over a catalog that still holds an appointment sold under an
		// older key. Losing a module removes the ability to make MORE of that type, never the
		// record - so the strip reads the entitlement OR the loaded rows.
		stubAdminBoot( { entitlements: [ 'events' ] } );
		stubCatalog( [ serviceFixture( { id: 1, name: 'Legacy haircut' } ), eventFixture( { id: 10, name: 'Wine tasting' } ) ] );
		renderCatalog();
		await awaitRow( 'Wine tasting' );

		expect( screen.getByRole( 'button', { name: 'All (2)' } ) ).toBeInTheDocument();
		expect( screen.getByText( 'Legacy haircut' ) ).toBeInTheDocument();
	} );
} );

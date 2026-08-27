import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { CalendarBooking, CalendarOccurrence, Resource, Service, SettingsPayload } from '../../api/types';
import type { NavEntry } from '../../boot';
import { Rail } from '../../components/Rail';
import { ToastProvider } from '../../components/Toasts';
import { ALL_FEATURES, type FeatureSlug } from '../../entitlements';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { CalendarScreen } from '../CalendarScreen';
import { ServicesScreen } from '../ServicesScreen';
import { SettingsScreen } from '../SettingsScreen';

/**
 * The packaging matrix: the admin's screen-level reactions to an
 * entitlement set, looped over every packaging a licence can express. The per-behaviour suites
 * (`servicesCatalog`, `calendarFilters`, `bookingFilters`, `settingsScreen`) each pinned their rule
 * on the two or three packagings that motivated it; this file sweeps the same rules across the full
 * grid, so a gate cannot ship correct on the packagings its author tried and wrong on one nobody
 * did. Jest owns the sweep because the set rides on `window.reservantAdmin` - one `stubAdminBoot`
 * override per case, no wp-env.
 *
 * Every case here seeds ROWS THAT MATCH the entitlement set, because that is what a site that has
 * always run its packaging looks like. The one state where rows and entitlements disagree - a
 * lapsed licence over data it sold - is a single case at the bottom, not a second matrix
 * (`Invalid`, `Inactive` and `DomainMismatch` all resolve to the empty set, so they
 * are one entitlement case). Grace is the other single case: `isActive()` is true for exactly
 * `Active` and `Grace`, so a grace-window site keeps its whole set.
 */

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

window.scrollTo = jest.fn();

// ---------------------------------------------------------------------------------------------
// The nine packagings, derived rather than listed
// ---------------------------------------------------------------------------------------------

/** Which module each addon needs, `Licensing\Feature::requires()` restated. */
const REQUIRES: Record< FeatureSlug, FeatureSlug | null > = {
	appointments: null,
	events: null,
	staff: 'appointments',
	'seat-maps': 'events',
};

/** An addon without its module is dropped on construction, never sold as a tenth packaging. */
function wellFormed( set: readonly FeatureSlug[] ): boolean {
	return set.every( ( feature ) => {
		const module = REQUIRES[ feature ];
		return null === module || set.includes( module );
	} );
}

interface Packaging {
	name: string;
	set: FeatureSlug[];
}

/**
 * Every well-formed subset of the four sellable units, the empty set included. Derived from the
 * requires rule rather than written out, so the guard test below - not a stale literal - is what
 * breaks if the feature list ever grows.
 */
const PACKAGINGS: Packaging[] = ( () => {
	const packagings: Packaging[] = [];
	for ( let mask = 0; mask < 1 << ALL_FEATURES.length; mask++ ) {
		const set = ALL_FEATURES.filter( ( _, index ) => 0 !== ( mask & ( 1 << index ) ) );
		if ( wellFormed( set ) ) {
			packagings.push( { name: 0 === set.length ? 'nothing' : set.join( ' + ' ), set } );
		}
	}
	return packagings;
} )();

describe( 'the packaging grid itself', () => {
	it( 'holds exactly nine packagings, counting the unlicensed one', () => {
		expect( PACKAGINGS ).toHaveLength( 9 );
	} );
} );

// ---------------------------------------------------------------------------------------------
// Shared plumbing
// ---------------------------------------------------------------------------------------------

function renderWithClient( ui: ReactElement ) {
	const client = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ client }>
			<ToastProvider>{ ui }</ToastProvider>
		</QueryClientProvider>
	);
}

function expectShown( node: Element | null, shown: boolean ): void {
	if ( shown ) {
		expect( node ).toBeInTheDocument();
	} else {
		expect( node ).not.toBeInTheDocument();
	}
}

function fetched( prefix: string ): boolean {
	return mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).startsWith( prefix ) );
}

/** Today as `yyyy-MM-dd` in UTC - `stubAdminBoot`'s site timezone - so calendar rows land in the drawn week. */
function todayUtc(): string {
	return new Intl.DateTimeFormat( 'en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' } ).format( new Date() );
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

function eventFixture( overrides: Partial< Service > = {} ): Service {
	return serviceFixture( {
		id: 2,
		name: 'Gala Night',
		type: 'event',
		capacity: 40,
		occurrences_total: 24,
		occurrences_upcoming: 7,
		next_start_utc: '2026-09-03 18:00:00',
		...overrides,
	} );
}

/** The catalog rows a site running this packaging would hold: one service per entitled module. */
function catalogFor( set: FeatureSlug[] ): Service[] {
	const services: Service[] = [];
	if ( set.includes( 'appointments' ) ) {
		services.push( serviceFixture() );
	}
	if ( set.includes( 'events' ) ) {
		services.push( eventFixture() );
	}
	return services;
}

function calendarBooking(): CalendarBooking {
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
	};
}

function calendarOccurrence(): CalendarOccurrence {
	return {
		id: 9,
		service_id: 2,
		service_name: 'Gala Night',
		start_utc: `${ todayUtc() } 18:00:00`,
		end_utc: `${ todayUtc() } 20:00:00`,
		capacity: 40,
		remaining: 37,
	};
}

/** One member only: the implicit one, so the staff filter's rows half never fires on its own. */
function resourceFixture(): Resource {
	return {
		id: 1,
		wp_user_id: null,
		name: 'Alex',
		email: null,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		service_ids: [ 1 ],
		rules: [],
	};
}

function settingsFixture(): SettingsPayload {
	return {
		currency: 'EUR',
		checkout_ttl_min: 15,
		approval_ttl_hours: 48,
		payment_ttl_hours: 24,
		purge_on_uninstall: false,
		reminder_lead_hours: 24,
		emails_off: [],
	};
}

function stubCatalogRoutes( services: Service[] ): void {
	mockedApiFetch.mockImplementation( ( path: string ) => {
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( { services } );
		}
		if ( path.startsWith( '/admin/seat-maps' ) ) {
			return Promise.resolve( { seat_maps: [] } );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

function stubCalendarRoutes( bookings: CalendarBooking[], occurrences: CalendarOccurrence[], services: Service[] ): void {
	mockedApiFetch.mockImplementation( ( path: string ) => {
		if ( path.startsWith( '/admin/calendar' ) ) {
			return Promise.resolve( { bookings, occurrences } );
		}
		if ( path.startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources: [ resourceFixture() ] } );
		}
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( { services } );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

beforeEach( () => {
	mockedApiFetch.mockReset();
	window.sessionStorage.clear();
	window.location.hash = '';
} );

// ---------------------------------------------------------------------------------------------
// The rail
// ---------------------------------------------------------------------------------------------

const RAIL: NavEntry[] = [
	{ screen: 'calendar', slug: 'reservant', label: 'Calendar', url: 'https://example.test/wp-admin/admin.php?page=reservant', group: 'today', pending: 0 },
	{ screen: 'bookings', slug: 'reservant-bookings', label: 'Bookings', url: 'https://example.test/wp-admin/admin.php?page=reservant-bookings', group: 'today', pending: 0 },
	{ screen: 'services', slug: 'reservant-services', label: 'Services', url: 'https://example.test/wp-admin/admin.php?page=reservant-services', group: 'setup', pending: 0 },
	{ screen: 'staff', slug: 'reservant-staff', label: 'Staff', url: 'https://example.test/wp-admin/admin.php?page=reservant-staff', group: 'setup', pending: 0 },
	{ screen: 'seat-maps', slug: 'reservant-seat-maps', label: 'Seat maps', url: 'https://example.test/wp-admin/admin.php?page=reservant-seat-maps', group: 'setup', pending: 0 },
	{ screen: 'settings', slug: 'reservant-settings', label: 'Settings', url: 'https://example.test/wp-admin/admin.php?page=reservant-settings', group: 'setup', pending: 0 },
];

/**
 * The rail is filtered in PHP and nowhere else: `AdminPage::navigation()` narrows `NAV` by
 * entitlement as well as capability, and `Rail` renders whatever the
 * bootstrap carried, verbatim. One filter on one side is the contract - the same `Entitlements`
 * object feeds the rail and the route table, so the two surfaces cannot disagree. This loop pins
 * the SPA's half of it: the entitlement set changes NOTHING about the rail, because the rail was
 * already the server's answer. It goes red only if someone teaches `Rail` (or a wrapper) to
 * second-guess the bootstrap with a client-side entitlement gate, which is exactly the fork the
 * one-filter contract forbids.
 */
describe( 'the rail per packaging - the SPA adds no second gate', () => {
	it.each( PACKAGINGS )( 'renders the bootstrapped rail verbatim when entitled to $name', ( { set } ) => {
		const config = stubAdminBoot( { entitlements: set, screens: RAIL } );

		render(
			<Rail
				entries={ config.screens }
				current="calendar"
				onNavigate={ () => undefined }
				theme="auto"
				onThemeChange={ () => undefined }
			/>
		);

		for ( const entry of RAIL ) {
			expect( screen.getByRole( 'link', { name: entry.label } ) ).toBeInTheDocument();
		}
		expect( screen.getAllByRole( 'link' ) ).toHaveLength( RAIL.length );
	} );
} );

// ---------------------------------------------------------------------------------------------
// The catalog: tabs, the create control, and the seat-maps fetch
// ---------------------------------------------------------------------------------------------

/**
 * The tabbed split and the type-following create control: a two-module site
 * tabs the one list and creates through a split button; a one-module site has no tabs and one
 * plain button; a site entitled to nothing has nothing to press. The seat-maps assertion is the
 * addon's catalog footprint - `useSeatMaps` only fetches where the licence sold the addon, so an
 * unentitled site never collects the guaranteed 404.
 */
describe( 'the catalog per packaging - tabs and the create control', () => {
	it.each( PACKAGINGS )( 'shows what a licence for $name sells', async ( { set } ) => {
		const appointments = set.includes( 'appointments' );
		const events = set.includes( 'events' );
		const rows = catalogFor( set );

		stubAdminBoot( { entitlements: set } );
		stubCatalogRoutes( rows );
		renderWithClient( <ServicesScreen /> );

		if ( rows.length > 0 ) {
			expect( await screen.findByText( rows[ 0 ]?.name ?? '' ) ).toBeInTheDocument();
		} else {
			expect( await screen.findByText( 'No services yet' ) ).toBeInTheDocument();
		}

		// The tab strip exists exactly on a two-module site: a filter with one possible value
		// hides itself, and with rows matching the licence the entitlement half decides alone.
		expectShown( screen.queryByRole( 'group', { name: 'Service type' } ), appointments && events );

		// The create control: one "New service" menu button with both types, a plain typed
		// button with one, absent with none.
		expectShown( screen.queryByRole( 'button', { name: 'New service' } ), appointments && events );
		expectShown( screen.queryByRole( 'button', { name: 'New appointment' } ), appointments && ! events );
		expectShown( screen.queryByRole( 'button', { name: 'New event' } ), events && ! appointments );

		expect( fetched( '/admin/seat-maps' ) ).toBe( set.includes( 'seat-maps' ) );
	} );
} );

// ---------------------------------------------------------------------------------------------
// The calendar: the type control, the staff filter, and what each type draws
// ---------------------------------------------------------------------------------------------

/**
 * The calendar's controls follow the one-value rule: the type control exists
 * where more than one type is possible, and the staff filter exists where the addon makes staff
 * plural - the fixture holds exactly the implicit member, so with rows matching the licence both
 * controls read the entitlement half alone. What the grid draws per type rides in the same render:
 * an appointment is its booking block, an event is its occurrence block and nothing else.
 */
describe( 'the calendar per packaging - filters and blocks', () => {
	it.each( PACKAGINGS )( 'draws what a licence for $name schedules', async ( { set } ) => {
		const appointments = set.includes( 'appointments' );
		const events = set.includes( 'events' );

		stubAdminBoot( { entitlements: set } );
		stubCalendarRoutes( appointments ? [ calendarBooking() ] : [], events ? [ calendarOccurrence() ] : [], catalogFor( set ) );
		renderWithClient( <CalendarScreen /> );

		expect( await screen.findByRole( 'button', { name: 'Today' } ) ).toBeInTheDocument();
		await waitFor( () => expect( fetched( '/admin/calendar' ) ).toBe( true ) );

		if ( appointments ) {
			expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		} else {
			expect( screen.queryByText( 'Jane Doe - Haircut' ) ).not.toBeInTheDocument();
		}
		if ( events ) {
			expect( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();
		} else {
			expect( screen.queryByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).not.toBeInTheDocument();
		}

		expectShown( screen.queryByRole( 'group', { name: 'Type' } ), appointments && events );
		expectShown( screen.queryByLabelText( 'Staff' ), set.includes( 'staff' ) );
	} );
} );

// ---------------------------------------------------------------------------------------------
// Settings: the Opening hours section
// ---------------------------------------------------------------------------------------------

/**
 * Opening hours is owned by `appointments`, and the staff addon RELOCATES it to the Staff
 * screen: the section renders while `appointments` is entitled and `staff` is not. Only the
 * section's presence is pinned here - its insides belong to the Settings suite.
 */
describe( 'Settings per packaging - the Opening hours section', () => {
	it.each( PACKAGINGS )( 'follows the licence on a site entitled to $name', async ( { set } ) => {
		stubAdminBoot( { entitlements: set } );
		mockedApiFetch.mockImplementation( ( path: string ) => {
			if ( path.startsWith( '/admin/opening-hours' ) ) {
				return Promise.resolve( { rules: [] } );
			}
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources: [ resourceFixture() ] } );
			}
			// Anything else answers as the settings payload rather than rejecting: only the
			// Opening hours RULE is pinned here, and the Settings suite owns the rest of the
			// screen - a route it grows must not fail the matrix.
			return Promise.resolve( settingsFixture() );
		} );
		renderWithClient( <SettingsScreen /> );

		// A field the loaded form always renders on every packaging - Settings is floor.
		expect( await screen.findByLabelText( 'Checkout hold (minutes)' ) ).toBeInTheDocument();

		expectShown(
			screen.queryByRole( 'heading', { name: 'Opening hours' } ),
			set.includes( 'appointments' ) && ! set.includes( 'staff' )
		);
	} );
} );

// ---------------------------------------------------------------------------------------------
// The two licence states that are not packagings
// ---------------------------------------------------------------------------------------------

/**
 * A lapsed licence is the empty set with rows still present - `Invalid`, `Inactive` and
 * `DomainMismatch` all resolve entitlements the same way, so they are one case, and losing an
 * entitlement over live data is the same shape. The calendar is where that shape
 * has teeth: the occurrence block is still DRAWN, because hiding it is how an owner double-books a
 * room with eighteen people coming, but it is INERT, because the event page it would open no
 * longer exists - and the type control stays, read off the rows the lapse left behind.
 */
describe( 'a lapsed licence over live data - one case, not four', () => {
	// jsdom seals `Location`, so observing that NO navigation happens still needs the swap - a
	// regression would otherwise call the real `assign` and fail nothing.
	const realLocation = window.location;
	let assign: jest.Mock;

	beforeEach( () => {
		assign = jest.fn();
		Reflect.deleteProperty( window, 'location' );
		( window as { location: unknown } ).location = { ...realLocation, assign };
	} );

	afterEach( () => {
		Reflect.deleteProperty( window, 'location' );
		( window as { location: unknown } ).location = realLocation;
	} );

	it( 'keeps both block kinds and the type control, and the occurrence block goes inert', async () => {
		stubAdminBoot( {
			entitlements: [],
			license: {
				state: 'invalid',
				active: false,
				masked_key: '********2222',
				domain: 'example.test',
				last_checked_at: '2026-08-20 09:00:00',
				grace_ends_at: null,
			},
		} );
		stubCalendarRoutes( [ calendarBooking() ], [ calendarOccurrence() ], [ serviceFixture(), eventFixture() ] );
		renderWithClient( <CalendarScreen /> );

		// Sold records stay visible on the floor: the appointment block and the occurrence block
		// both draw, entitled to nothing.
		expect( await screen.findByText( 'Jane Doe - Haircut' ) ).toBeInTheDocument();
		expect( await screen.findByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) ).toBeInTheDocument();

		// The rows half of the one-value union: no entitlement, but rows of both types loaded.
		expect( screen.getByRole( 'group', { name: 'Type' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByText( 'Gala Night', { selector: '.rv-cal-event__title' } ) );
		expect( assign ).not.toHaveBeenCalled();
	} );
} );

/**
 * Grace keeps the whole set: `isActive()` is true for exactly `Active` and `Grace`, because a
 * failing re-check cannot be told apart from somebody else's DNS outage. The
 * bootstrap therefore arrives with the stored entitlements intact, and no screen may narrow them
 * by reading the licence state on its own - the catalog still tabs, and creation is still offered.
 */
describe( 'a licence in its grace window - the set survives', () => {
	it( 'leaves the catalog fully featured', async () => {
		stubAdminBoot( {
			license: {
				state: 'grace',
				active: true,
				masked_key: '********2222',
				domain: 'example.test',
				last_checked_at: '2026-08-20 09:00:00',
				grace_ends_at: '2026-09-03 09:00:00',
			},
		} );
		stubCatalogRoutes( [ serviceFixture(), eventFixture() ] );
		renderWithClient( <ServicesScreen /> );

		expect( await screen.findByText( 'Haircut' ) ).toBeInTheDocument();
		expect( screen.getByRole( 'group', { name: 'Service type' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'New service' } ) ).toBeInTheDocument();
	} );
} );

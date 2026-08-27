import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { format } from 'date-fns';
import { ApiError, siteToUtc } from '../../../shared';
import { apiFetch } from '../../api/client';
import type { Occurrence, Resource, SeatMap, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { ServicesScreen } from '../ServicesScreen';

jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

window.scrollTo = jest.fn();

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
		id: 10,
		name: 'Wine tasting',
		type: 'event',
		capacity: 12,
		occurrences_total: 3,
		occurrences_upcoming: 2,
		next_start_utc: '2026-09-03 18:00:00',
		...overrides,
	} );
}

function occurrenceFixture( overrides: Partial< Occurrence > = {} ): Occurrence {
	return {
		id: 1,
		service_id: 10,
		start_utc: '2026-09-03 18:00:00',
		end_utc: '2026-09-03 20:00:00',
		capacity: 12,
		booked: 3,
		status: 'active',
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
		rules: [ { id: 1, resource_id: 1, weekday: 1, start_time: '09:00', end_time: '17:00', valid_from: null, valid_to: null } ],
		...overrides,
	};
}

interface Wire {
	services?: Service[];
	occurrences?: Occurrence[];
	resources?: Resource[];
	seatMaps?: SeatMap[];
}

/** Answers non-GET requests when a test expects writes; the default refuses them all. */
type WriteHandler = ( method: string, path: string, body: Record< string, unknown > ) => Promise< unknown >;

function stubWire( wire: Wire, onWrite?: WriteHandler ): void {
	mockedApiFetch.mockReset();
	mockedApiFetch.mockImplementation( ( path, options = {} ) => {
		const method = ( options as { method?: string } ).method ?? 'GET';
		if ( 'GET' !== method ) {
			if ( undefined !== onWrite ) {
				const raw = ( options as { body?: string } ).body;
				return onWrite( method, path, undefined === raw ? {} : ( JSON.parse( raw ) as Record< string, unknown > ) );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		}
		if ( path.startsWith( '/admin/services' ) ) {
			return Promise.resolve( { services: wire.services ?? [] } );
		}
		if ( path.startsWith( '/admin/occurrences' ) ) {
			return Promise.resolve( { occurrences: wire.occurrences ?? [] } );
		}
		if ( path.startsWith( '/admin/resources' ) ) {
			return Promise.resolve( { resources: wire.resources ?? [] } );
		}
		if ( path.startsWith( '/admin/seat-maps' ) ) {
			return Promise.resolve( { seat_maps: wire.seatMaps ?? [] } );
		}
		return Promise.reject( new Error( `unexpected path: ${ path }` ) );
	} );
}

function renderScreen( id?: string ) {
	const client = new QueryClient( { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } } );
	return render(
		<QueryClientProvider client={ client }>
			<ToastProvider>
				<ServicesScreen id={ id } />
			</ToastProvider>
		</QueryClientProvider>
	);
}

beforeEach( () => {
	window.sessionStorage.clear();
	window.location.hash = '';
	stubAdminBoot();
} );

/**
 * Picks the 15th of the CURRENT month through a `DateField` and returns the `yyyy-MM-dd` it
 * produces - the eventsScreen suite's own device: the field opens on the current month when
 * empty, and the 15th exists in every month, mid-grid, never duplicated by an adjacent-month
 * cell.
 */
function pickDate( label: string ): string {
	fireEvent.click( screen.getByLabelText( label ) );
	fireEvent.click( screen.getByText( '15' ) );
	return `${ format( new Date(), 'yyyy-MM' ) }-15`;
}

/** Chooses `time` in the TimeField labelled `label` (mousedown - the list closes on blur before a click could land). */
function pickTime( label: string, time: string ): void {
	fireEvent.click( screen.getByLabelText( label ) );
	fireEvent.mouseDown( screen.getByRole( 'option', { name: time } ) );
}

// -------------------------------------------------------------------------------------------
// The catalog row is a link now, not a drawer trigger: a service's editor is its own page,
// reached by the detail-only hash convention BookingsScreen already follows (`App.parseHash`).
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - a catalog row routes to the service detail page', () => {
	it( 'clicking a row writes the detail hash and opens no dialog', async () => {
		stubWire( { services: [ serviceFixture(), eventFixture() ] } );
		renderScreen();
		await screen.findByText( 'Wine tasting' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Wine tasting' } ) );

		expect( window.location.hash ).toBe( '#/10' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// The event detail page: the page is its dates. The header carries the name, a
// type CHIP (never a control - the type is chosen before any form opens), a count of
// what still stands, and the way back to the catalog.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - the header', () => {
	it( 'renders the name, the Event chip, the standing-dates count, and the crumb trail back', async () => {
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [
				occurrenceFixture( { id: 1, start_utc: '2020-05-01 18:00:00', end_utc: '2020-05-01 20:00:00' } ),
				occurrenceFixture( { id: 2, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ),
				occurrenceFixture( { id: 3, start_utc: '2030-09-10 18:00:00', end_utc: '2030-09-10 20:00:00' } ),
				// Cancelled: still listed in the table, but a summary counts what still stands
				// (the same still-standing rule the catalog row's summary fields use).
				occurrenceFixture( { id: 4, start_utc: '2030-09-17 18:00:00', end_utc: '2030-09-17 20:00:00', status: 'cancelled' } ),
			],
		} );
		renderScreen( '10' );

		expect( await screen.findByRole( 'heading', { name: 'Wine tasting' } ) ).toBeInTheDocument();
		expect( screen.getByText( 'Event' ) ).toBeInTheDocument();
		await screen.findByText( '3 filed, 2 upcoming' );
		expect( screen.getByRole( 'link', { name: 'Services' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'link', { name: 'Events' } ) ).toBeInTheDocument();
	} );

	it( 'the crumbs return to the catalog by clearing the detail hash', async () => {
		window.location.hash = '#/10';
		stubWire( { services: [ eventFixture() ], occurrences: [ occurrenceFixture() ] } );
		renderScreen( '10' );

		fireEvent.click( await screen.findByRole( 'link', { name: 'Events' } ) );

		expect( window.location.hash ).toBe( '' );
		// The typed crumb also parks the catalog's tab strip on its type.
		expect( window.sessionStorage.getItem( 'reservant-services-tab' ) ).toBe( 'event' );
	} );

	it( 'an id no service carries reports not-found instead of a blank page', async () => {
		stubWire( { services: [ eventFixture() ] } );
		renderScreen( '999' );

		expect( await screen.findByText( 'No service with this id.' ) ).toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// The 140 dates: one continuous list anchored at today. Past dates fold behind a
// single counted expander, a marker row says where today is, and upcoming dates lead - an owner
// opens this page for what is coming up, almost never for what happened in March.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - the dates list', () => {
	it( 'leads with upcoming rows under a Today marker; past rows hide behind a counted expander', async () => {
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [
				occurrenceFixture( { id: 1, start_utc: '2020-05-01 18:00:00', end_utc: '2020-05-01 20:00:00' } ),
				occurrenceFixture( { id: 2, start_utc: '2020-05-08 18:00:00', end_utc: '2020-05-08 20:00:00' } ),
				occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ),
				occurrenceFixture( { id: 4, start_utc: '2030-09-10 18:00:00', end_utc: '2030-09-10 20:00:00', status: 'cancelled' } ),
			],
		} );
		renderScreen( '10' );

		expect( await screen.findByText( /^Today, / ) ).toBeInTheDocument();
		// Upcoming rows lead; the past stays folded. The date and the times split into their own
		// columns, so the date is printed once per row.
		expect( screen.getByText( 'September 3, 2030' ) ).toBeInTheDocument();
		expect( 0 < screen.getAllByText( '18:00 - 20:00' ).length ).toBe( true );
		expect( screen.queryByText( 'May 1, 2020' ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Show 2 past dates' } ) ).toBeInTheDocument();
		// A cancelled date is a fact about that date and stays listed, marked.
		expect( screen.getByText( 'Cancelled' ) ).toBeInTheDocument();
	} );

	it( 'expanding the past shows the rows, and a past date carries no Edit and no Cancel', async () => {
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [
				occurrenceFixture( { id: 1, start_utc: '2020-05-01 18:00:00', end_utc: '2020-05-01 20:00:00' } ),
				occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ),
			],
		} );
		renderScreen( '10' );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Show 1 past date' } ) );

		const pastRow = screen.getByText( 'May 1, 2020' ).closest( 'tr' ) as HTMLElement;
		expect( within( pastRow ).queryByRole( 'button', { name: 'Edit' } ) ).not.toBeInTheDocument();
		expect( within( pastRow ).queryByRole( 'button', { name: 'Cancel' } ) ).not.toBeInTheDocument();

		const upcomingRow = screen.getByText( 'September 3, 2030' ).closest( 'tr' ) as HTMLElement;
		expect( within( upcomingRow ).getByRole( 'button', { name: 'Edit' } ) ).toBeInTheDocument();
		expect( within( upcomingRow ).getByRole( 'button', { name: 'Cancel' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Hide past dates' } ) );
		expect( screen.queryByText( 'May 1, 2020' ) ).not.toBeInTheDocument();
	} );

	it( 'shows the most recent 50 past dates first, with the older ones behind Show older', async () => {
		// Sixty past Mondays: 2020-01-06 + 7d steps. The most recent 50 start at index 10.
		const past = Array.from( { length: 60 }, ( _, i ) => {
			const day = new Date( Date.UTC( 2020, 0, 6 + 7 * i ) ).toISOString().slice( 0, 10 );
			return occurrenceFixture( { id: 100 + i, start_utc: `${ day } 18:00:00`, end_utc: `${ day } 20:00:00` } );
		} );
		stubWire( { services: [ eventFixture() ], occurrences: past } );
		renderScreen( '10' );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Show 60 past dates' } ) );

		// Index 10 (the oldest of the recent 50) is on screen; index 9 is not, yet.
		expect( screen.getByText( 'March 16, 2020' ) ).toBeInTheDocument();
		expect( screen.queryByText( 'March 9, 2020' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Show 10 older' } ) );
		expect( screen.getByText( 'March 9, 2020' ) ).toBeInTheDocument();
		expect( screen.getByText( 'January 6, 2020' ) ).toBeInTheDocument();
	} );

	it( 'Edit opens the occurrence dialog and Cancel the guarded confirm, per row', async () => {
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
		renderScreen( '10' );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Edit' } ) );
		const drawer = screen.getByRole( 'dialog', { name: 'Edit occurrence' } );
		expect( within( drawer ).getByLabelText( 'Date' ) ).toHaveValue( '2030-09-03' );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Cancel' } ) );

		fireEvent.click( screen.getByRole( 'button', { name: 'Cancel' } ) );
		expect( screen.getByRole( 'dialog', { name: 'Cancel this occurrence?' } ) ).toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// The settings strip: everything that is not a date collapses into a strip above
// the list - the facts an owner scans, and an Edit settings control that expands the full form
// in place. It opens EXPANDED while the event has no dates, so filing a season is the obvious
// next act on a new event rather than something hidden behind a control.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - the settings strip', () => {
	it( 'shows the facts collapsed once dates exist, and Edit settings expands the form in place', async () => {
		stubWire( { services: [ eventFixture() ], occurrences: [ occurrenceFixture() ] } );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		for ( const fact of [ 'Price', 'Payment', 'Capacity', 'Cancel window' ] ) {
			expect( screen.getByText( fact ) ).toBeInTheDocument();
		}
		expect( screen.getByText( 'On-site' ) ).toBeInTheDocument();
		expect( screen.getByText( '24h' ) ).toBeInTheDocument();
		expect( screen.queryByLabelText( 'Name' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );

		expect( screen.getByLabelText( 'Name' ) ).toHaveValue( 'Wine tasting' );
		// Price reads as a person writes it; minor units stay on the wire (the display-versus-machine split,
		// shared by both detail pages). The currency is the site's setting, on the label - the
		// form no longer offers a three-character text box for it.
		expect( screen.getByLabelText( 'Price (EUR)' ) ).toHaveValue( '25.00' );
		expect( screen.queryByLabelText( 'Currency' ) ).not.toBeInTheDocument();
		expect( screen.getByLabelText( 'Capacity per date' ) ).toHaveValue( 12 );
		expect( screen.getByLabelText( 'Seat map' ) ).toBeInTheDocument();
		// No type control anywhere: the chip in the header is all the type gets.
		expect( screen.queryByLabelText( 'Type' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Hide settings' } ) );
		expect( screen.queryByLabelText( 'Name' ) ).not.toBeInTheDocument();
	} );

	it( 'opens expanded while the event has no dates', async () => {
		stubWire( { services: [ eventFixture( { occurrences_total: 0, occurrences_upcoming: 0, next_start_utc: null } ) ], occurrences: [] } );
		renderScreen( '10' );

		expect( await screen.findByLabelText( 'Name' ) ).toBeInTheDocument();
	} );

	it( 'Save settings PUTs minor units and no currency, toasts, and folds the strip back', async () => {
		stubWire( { services: [ eventFixture() ], occurrences: [ occurrenceFixture() ] }, ( method, path, body ) => {
			if ( 'PUT' === method && '/admin/services/10' === path ) {
				return Promise.resolve( { ...eventFixture(), ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Cellar tasting' } } );
		fireEvent.change( screen.getByLabelText( 'Price (EUR)' ), { target: { value: '30' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save settings' } ) );

		await screen.findByText( 'Service saved.' );
		const put = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'PUT' === ( options as { method?: string } )?.method );
		expect( put?.[ 0 ] ).toBe( '/admin/services/10' );
		const body = JSON.parse( ( put?.[ 1 ] as { body: string } ).body ) as Record< string, unknown >;
		expect( body.name ).toBe( 'Cellar tasting' );
		expect( body.price_minor ).toBe( 3000 );
		expect( body.type ).toBe( 'event' );
		expect( body ).not.toHaveProperty( 'currency' );

		await waitFor( () => expect( screen.queryByLabelText( 'Name' ) ).not.toBeInTheDocument() );
	} );
} );

// -------------------------------------------------------------------------------------------
// Seating: one select and one number among the event's other fields. The lock
// announces itself before it is touched, the chip rides on the strip, and a site without the
// addon sees no hint of a feature it has not bought. A lapsed addon over a mapped event NAMES
// the map, read-only - presenting 48 grid seats as plain capacity 48 would be a lie.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - seating', () => {
	const cellarRoom: SeatMap = { id: 4, name: 'Cellar room', grid: { rows: 1, cols: 1 }, zones: [], seats: [] };

	it( 'a booked event disables the seat map select, says why, and wears the strip chip', async () => {
		stubWire( {
			services: [ eventFixture( { has_active_bookings: true } ) ],
			occurrences: [ occurrenceFixture() ],
			seatMaps: [ cellarRoom ],
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		expect( screen.getByText( 'Seating locked' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		const select = screen.getByLabelText( 'Seat map' );
		expect( select ).toBeDisabled();
		expect(
			screen.getByText( /This event already has bookings, so its seating cannot be switched/ )
		).toBeInTheDocument();
		expect( screen.getByText( /cancelled, completed or expired/ ) ).toBeInTheDocument();
	} );

	it( 'an unbooked event keeps the select enabled, with no chip and no lock sentence', async () => {
		stubWire( { services: [ eventFixture() ], occurrences: [ occurrenceFixture() ], seatMaps: [ cellarRoom ] } );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		expect( screen.queryByText( 'Seating locked' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		expect( screen.getByLabelText( 'Seat map' ) ).toBeEnabled();
		expect( screen.queryByText( /seating cannot be switched/ ) ).not.toBeInTheDocument();
	} );

	it( 'without the seat-maps addon: capacity alone, no select, no chip, no seat-maps request', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events' ] } );
		stubWire( {
			services: [ eventFixture( { has_active_bookings: true } ) ],
			occurrences: [ occurrenceFixture() ],
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		// No lock and no chip either: `seat_map_id` cannot change when nothing can set it.
		expect( screen.queryByText( 'Seating locked' ) ).not.toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		expect( screen.getByLabelText( 'Capacity per date' ) ).toBeInTheDocument();
		expect( screen.queryByLabelText( 'Seat map' ) ).not.toBeInTheDocument();
		expect( mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).startsWith( '/admin/seat-maps' ) ) ).toBe( false );
	} );

	it( 'a lapsed addon over a mapped event names the grid read-only, with no way to change it', async () => {
		stubAdminBoot( { entitlements: [ 'events' ] } );
		stubWire( {
			services: [ eventFixture( { seat_map_id: 4, seat_map_name: 'Cellar room', capacity: 48 } ) ],
			occurrences: [ occurrenceFixture() ],
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		// The strip fact names the map even though the seat-maps routes no longer exist.
		expect( screen.getByText( 'Cellar room' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		expect( screen.getAllByText( 'Cellar room' ).length ).toBeGreaterThan( 1 );
		expect( screen.queryByLabelText( 'Seat map' ) ).not.toBeInTheDocument();
		expect( screen.queryByLabelText( 'Capacity per date' ) ).not.toBeInTheDocument();
	} );
} );

// -------------------------------------------------------------------------------------------
// The run composer: the drawer the run builder lived in goes; only the shell
// changes. It expands in place above the table, its three modes and their fields survive, and
// the dates a run generates are pencilled INTO the one list as pending rows - never previewed
// in a second list that could contradict the first.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - the run composer', () => {
	function mature(): void {
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
	}

	it( 'Add dates expands the composer in place - no dialog, no scrim - opening on the single mode', async () => {
		mature();
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		fireEvent.click( screen.getByRole( 'button', { name: 'Add dates' } ) );

		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'group', { name: 'How often' } ) ).toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'One date' } ) ).toHaveAttribute( 'aria-pressed', 'true' );
		expect( screen.getByLabelText( 'Date' ) ).toBeInTheDocument();
		expect( screen.getByLabelText( 'Start time' ) ).toBeInTheDocument();
		expect( screen.getByLabelText( 'Capacity' ) ).toBeInTheDocument();
	} );

	it( 'starts OPEN on an event with no dates to its name - "Create event and add dates" lands here', async () => {
		stubWire( { services: [ eventFixture( { occurrences_total: 0, occurrences_upcoming: 0, next_start_utc: null } ) ], occurrences: [] } );
		renderScreen( '10' );

		// No click: the day slot wizard is the next thing on screen after creating an event,
		// not a further "Add dates" press away.
		expect( await screen.findByRole( 'group', { name: 'How often' } ) ).toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'Add dates' } ) ).not.toBeInTheDocument();

		// Discard closes it, and the button takes over as usual.
		fireEvent.click( screen.getByRole( 'button', { name: 'Discard' } ) );
		expect( screen.queryByRole( 'group', { name: 'How often' } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Add dates' } ) ).toBeInTheDocument();
	} );

	it( 'starts CLOSED once dates exist', async () => {
		mature();
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		expect( screen.queryByRole( 'group', { name: 'How often' } ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Add dates' } ) ).toBeInTheDocument();
	} );

	it( 'the single mode is still the hopper: it files one date and stays open, date cleared, times kept', async () => {
		stubAdminBoot( { timezone: 'Europe/Athens' } );
		stubWire(
			{
				services: [ eventFixture() ],
				occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
			},
			( method, path, body ) => {
				if ( 'POST' === method && '/admin/occurrences' === path ) {
					return Promise.resolve( { id: 99, service_id: 10, status: 'active', booked: 0, ...body } );
				}
				return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
			}
		);
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		fireEvent.click( screen.getByRole( 'button', { name: 'Add dates' } ) );
		const picked = pickDate( 'Date' );
		pickTime( 'Start time', '21:00' );
		pickTime( 'End time', '22:00' );
		fireEvent.change( screen.getByLabelText( 'Capacity' ), { target: { value: '25' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add occurrence' } ) );

		await screen.findByText( 'Occurrence added.' );
		const post = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'POST' === ( options as { method?: string } )?.method );
		const body = JSON.parse( ( post?.[ 1 ] as { body: string } ).body ) as Record< string, unknown >;
		// UTC wall-clock on the wire, converted from the site's timezone - never the picked text.
		expect( body.start_utc ).toBe( siteToUtc( picked, '21:00', 'Europe/Athens' ) );
		expect( body.end_utc ).toBe( siteToUtc( picked, '22:00', 'Europe/Athens' ) );
		expect( body.capacity ).toBe( 25 );
		expect( body.service_id ).toBe( 10 );

		expect( screen.getByLabelText( 'Date' ) ).toHaveValue( '' );
		expect( screen.getByLabelText( 'Start time' ) ).toHaveValue( '21:00' );
		expect( screen.getByLabelText( 'Capacity' ) ).toHaveValue( 25 );
	} );
} );

// -------------------------------------------------------------------------------------------
// The run modes, ported from the drawer suite: the modes, the exact batch wire body, the
// unticked-by-default clash, and the insist path all survive the re-shell - only the shell
// changes. What is new is WHERE the preview lives: pending rows in the one list.
// -------------------------------------------------------------------------------------------

describe( 'EventDetailPage - filing a run', () => {
	/** The `yyyy-MM-dd` `days` after the 15th of the current month, computed independently of the rule code. */
	function fifteenthPlus( days: number ): string {
		const now = new Date();
		const day = new Date( now.getFullYear(), now.getMonth(), 15 + days );
		return format( day, 'yyyy-MM-dd' );
	}

	/** The wire body those dates produce under `blankAddForm`'s default 09:00-10:00, at the stub's UTC site. */
	function entriesFor( dates: string[] ): { start_utc: string; end_utc: string }[] {
		return dates.map( ( date ) => ( {
			start_utc: siteToUtc( date, '09:00', 'UTC' ),
			end_utc: siteToUtc( date, '10:00', 'UTC' ),
		} ) );
	}

	function batchBody(): unknown {
		const call = mockedApiFetch.mock.calls.find( ( [ path ] ) => '/admin/occurrences/batch' === path );
		expect( call ).toBeDefined();
		return JSON.parse( String( ( call?.[ 1 ] as { body?: string } )?.body ) );
	}

	function answerBatch( wire: Wire ): void {
		stubWire( wire, ( method, path, body ) => {
			if ( 'POST' === method && '/admin/occurrences/batch' === path ) {
				const entries = ( body.occurrences as { start_utc: string; end_utc: string }[] | undefined ) ?? [];
				return Promise.resolve( {
					occurrences: entries.map( ( entry, index ) => occurrenceFixture( { id: 900 + index, ...entry } ) ),
				} );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
	}

	async function openComposer(): Promise< void > {
		renderScreen( '10' );
		await screen.findByText( /^Today, / );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add dates' } ) );
	}

	function setUpWeeklyRun( count: number ): void {
		fireEvent.click( screen.getByRole( 'button', { name: 'Repeating' } ) );
		pickDate( 'Starting on' );
		fireEvent.click( screen.getByRole( 'button', { name: 'A number of dates' } ) );
		fireEvent.change( screen.getByLabelText( 'How many dates' ), { target: { value: String( count ) } } );
	}

	beforeEach( () => {
		// `Y-m-d` spells the display exactly like the machine string, so the tick labels below
		// are character-for-character the dates the assertions compute.
		stubAdminBoot( { dateFormat: 'Y-m-d' } );
	} );

	it( 'a weekly run pencils pending rows into the one list and files the batch, then resets', async () => {
		answerBatch( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
		await openComposer();
		setUpWeeklyRun( 3 );

		// Three ghost rows in the SAME table as the filed one - no second list anywhere.
		expect( screen.getAllByText( 'Pending' ) ).toHaveLength( 3 );
		expect( screen.getAllByRole( 'table' ) ).toHaveLength( 1 );
		expect( screen.getByRole( 'button', { name: '3 dates pencilled in below' } ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Add 3 occurrences' } ) );

		await screen.findByText( '3 occurrences added.' );
		expect( batchBody() ).toEqual( {
			service_id: 10,
			capacity: 10,
			occurrences: entriesFor( [ fifteenthPlus( 0 ), fifteenthPlus( 7 ), fifteenthPlus( 14 ) ] ),
		} );
		// The composer resets - nothing stored, nothing pencilled, the filed rows are the record.
		expect( screen.queryByText( 'Pending' ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'group', { name: 'How often' } ) ).toBeInTheDocument();
	} );

	it( 'unticks a date the event already runs on and leaves it out of the batch', async () => {
		answerBatch( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: siteToUtc( fifteenthPlus( 0 ), '09:00', 'UTC' ) } ) ],
		} );
		await openComposer();
		setUpWeeklyRun( 3 );

		expect( screen.getByText( 'Already scheduled' ) ).toBeInTheDocument();
		expect( screen.getByLabelText( fifteenthPlus( 0 ) ) ).not.toBeChecked();

		fireEvent.click( screen.getByRole( 'button', { name: 'Add 2 occurrences' } ) );

		await screen.findByText( '2 occurrences added.' );
		expect( batchBody() ).toEqual( {
			service_id: 10,
			capacity: 10,
			occurrences: entriesFor( [ fifteenthPlus( 7 ), fifteenthPlus( 14 ) ] ),
		} );
	} );

	it( 'lets the owner insist on the clashing date by ticking it back on', async () => {
		answerBatch( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: siteToUtc( fifteenthPlus( 0 ), '09:00', 'UTC' ) } ) ],
		} );
		await openComposer();
		setUpWeeklyRun( 3 );

		fireEvent.click( screen.getByLabelText( fifteenthPlus( 0 ) ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add 3 occurrences' } ) );

		await screen.findByText( '3 occurrences added.' );
		expect( batchBody() ).toEqual( {
			service_id: 10,
			capacity: 10,
			occurrences: entriesFor( [ fifteenthPlus( 0 ), fifteenthPlus( 7 ), fifteenthPlus( 14 ) ] ),
		} );
	} );

	it( 'files a hand-picked list with no date box to contradict it, and Remove drops a row', async () => {
		answerBatch( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
		await openComposer();
		fireEvent.click( screen.getByRole( 'button', { name: 'Chosen dates' } ) );

		expect( screen.queryByLabelText( 'Date' ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Add to the list' } ) ).toBeDisabled();

		pickDate( 'Add a date' );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add to the list' } ) );
		expect( screen.getByText( 'Pending' ) ).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Remove' } ) );
		expect( screen.queryByText( 'Pending' ) ).not.toBeInTheDocument();
		expect( screen.getByRole( 'button', { name: 'Add 0 occurrences' } ) ).toBeDisabled();

		pickDate( 'Add a date' );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add to the list' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add 1 occurrence' } ) );

		await screen.findByText( '1 occurrence added.' );
		expect( batchBody() ).toEqual( {
			service_id: 10,
			capacity: 10,
			occurrences: entriesFor( [ fifteenthPlus( 0 ) ] ),
		} );
	} );

	it( 'a refused batch answers in place and the pencilled rows stay standing', async () => {
		stubWire(
			{
				services: [ eventFixture() ],
				occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
			},
			() =>
				Promise.reject(
					ApiError.fromResponse(
						{
							code: 'rest_invalid_param',
							message: 'invalid_request',
							data: { status: 400, detail: 'Date 2 of this run ends before it starts.' },
						},
						400
					)
				)
		);
		await openComposer();
		setUpWeeklyRun( 2 );

		fireEvent.click( screen.getByRole( 'button', { name: 'Add 2 occurrences' } ) );

		// All or nothing: nothing landed, so the pencilled rows are still an accurate account.
		expect( await screen.findByText( /Date 2 of this run ends before it starts\./ ) ).toBeInTheDocument();
		expect( screen.getAllByText( 'Pending' ) ).toHaveLength( 2 );
	} );

	it( 'a seat-mapped event has no capacity box and its batch carries no capacity key', async () => {
		answerBatch( {
			services: [ eventFixture( { seat_map_id: 4, seat_map_name: 'Cellar room' } ) ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
		await openComposer();

		expect( screen.queryByLabelText( 'Capacity' ) ).not.toBeInTheDocument();
		expect( screen.getByText( "Capacity is derived from this event's seat map." ) ).toBeInTheDocument();

		setUpWeeklyRun( 2 );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add 2 occurrences' } ) );

		await screen.findByText( '2 occurrences added.' );
		expect( batchBody() ).toEqual( {
			service_id: 10,
			occurrences: entriesFor( [ fifteenthPlus( 0 ), fifteenthPlus( 7 ) ] ),
		} );
	} );
} );

describe( 'EventDetailPage - a run that generates off the fold', () => {
	it( 'scrolls to the first pending row when a run generates, and the header count jumps there', async () => {
		const scrollSpy = jest.fn();
		window.HTMLElement.prototype.scrollIntoView = scrollSpy;
		stubAdminBoot( { dateFormat: 'Y-m-d' } );
		stubWire( {
			services: [ eventFixture() ],
			occurrences: [ occurrenceFixture( { id: 3, start_utc: '2030-09-03 18:00:00', end_utc: '2030-09-03 20:00:00' } ) ],
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );
		fireEvent.click( screen.getByRole( 'button', { name: 'Add dates' } ) );

		fireEvent.click( screen.getByRole( 'button', { name: 'Repeating' } ) );
		pickDate( 'Starting on' );
		fireEvent.click( screen.getByRole( 'button', { name: 'A number of dates' } ) );
		fireEvent.change( screen.getByLabelText( 'How many dates' ), { target: { value: '2' } } );

		await waitFor( () => expect( scrollSpy ).toHaveBeenCalled() );

		scrollSpy.mockClear();
		fireEvent.click( screen.getByRole( 'button', { name: '2 dates pencilled in below' } ) );
		expect( scrollSpy ).toHaveBeenCalled();
	} );
} );

// -------------------------------------------------------------------------------------------
// The appointment detail page: a full page of named sections with a sticky save
// bar - the fix for nineteen controls in one flat scroll was grouping, and a drawer was the
// wrong container for it. Timing is the ONLY appointment-only section; everything else on this
// page is shared with the event page as field groups.
// -------------------------------------------------------------------------------------------

describe( 'AppointmentDetailPage - the sections', () => {
	it( 'renders the named sections, the type chip, and the appointment-only Timing fields', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [ resourceFixture() ] } );
		renderScreen( '1' );

		expect( await screen.findByRole( 'heading', { name: 'Haircut' } ) ).toBeInTheDocument();
		expect( screen.getByText( 'Appointment' ) ).toBeInTheDocument();
		for ( const section of [ 'Basics', 'Timing', 'Booking rules', 'Payment', 'Danger zone' ] ) {
			expect( screen.getByRole( 'heading', { name: section } ) ).toBeInTheDocument();
		}
		expect( screen.getByText( 'Appointment only' ) ).toBeInTheDocument();

		expect( screen.getByLabelText( 'Duration (minutes)' ) ).toHaveValue( 30 );
		// "Processing time" reads as how long the service takes, which is what Duration already
		// means - the rename ships with a sentence saying what the gap actually is.
		expect( screen.getByLabelText( 'Processing gap (minutes)' ) ).toBeInTheDocument();
		expect( screen.queryByLabelText( /Processing time/ ) ).not.toBeInTheDocument();
		expect( screen.getByText( /customer is present but the staff member is free/ ) ).toBeInTheDocument();
		expect( screen.getByLabelText( 'Buffer before (minutes)' ) ).toBeInTheDocument();

		expect( screen.getByLabelText( 'Price (EUR)' ) ).toHaveValue( '25.00' );
		expect( screen.queryByLabelText( 'Currency' ) ).not.toBeInTheDocument();
		// Nothing event-shaped, and no type control - the chip is all the type gets.
		expect( screen.queryByLabelText( 'Capacity per date' ) ).not.toBeInTheDocument();
		expect( screen.queryByLabelText( 'Type' ) ).not.toBeInTheDocument();
	} );

	it( 'wears a Type locked chip while the service carries live bookings, and only then', async () => {
		stubWire( { services: [ serviceFixture( { has_active_bookings: true } ) ], resources: [] } );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );
		expect( screen.getByText( 'Type locked' ) ).toBeInTheDocument();
	} );

	it( 'carries no lock chip for a service nobody has booked', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [] } );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );
		expect( screen.queryByText( 'Type locked' ) ).not.toBeInTheDocument();
	} );

	it( 'Save service PUTs minor units and no currency', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [] }, ( method, path, body ) => {
			if ( 'PUT' === method && '/admin/services/1' === path ) {
				return Promise.resolve( { ...serviceFixture(), ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );

		fireEvent.change( screen.getByLabelText( 'Price (EUR)' ), { target: { value: '40' } } );
		fireEvent.change( screen.getByLabelText( 'Processing gap (minutes)' ), { target: { value: '15' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		await screen.findByText( 'Service saved.' );
		const put = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'PUT' === ( options as { method?: string } )?.method );
		const body = JSON.parse( ( put?.[ 1 ] as { body: string } ).body ) as Record< string, unknown >;
		expect( body.price_minor ).toBe( 4000 );
		expect( body.processing_time_min ).toBe( 15 );
		expect( body.type ).toBe( 'appointment' );
		expect( body ).not.toHaveProperty( 'currency' );
	} );
} );

// -------------------------------------------------------------------------------------------
// The danger zone, shared by both pages: delete asks first, a landed delete leaves the page
// (the record is gone), and the 409 referenced refusal offers deactivation in place - the same
// two-step flow the old drawer carried.
// -------------------------------------------------------------------------------------------

describe( 'service detail pages - the danger zone', () => {
	it( 'delete asks first, then removes the service and returns to the catalog', async () => {
		window.location.hash = '#/1';
		stubWire( { services: [ serviceFixture() ], resources: [] }, ( method, path ) => {
			if ( 'DELETE' === method && '/admin/services/1' === path ) {
				return Promise.resolve( undefined );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Delete service' } ) );
		const confirm = screen.getByRole( 'dialog', { name: 'Delete service?' } );
		fireEvent.click( within( confirm ).getByRole( 'button', { name: 'Delete' } ) );

		await screen.findByText( 'Service deleted.' );
		expect( window.location.hash ).toBe( '' );
	} );

	it( 'a referenced delete refuses and deactivating instead PUTs the status patch', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [] }, ( method, path, body ) => {
			if ( 'DELETE' === method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			if ( 'PUT' === method && '/admin/services/1' === path ) {
				return Promise.resolve( { ...serviceFixture(), ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Delete service' } ) );
		fireEvent.click( within( screen.getByRole( 'dialog' ) ).getByRole( 'button', { name: 'Delete' } ) );

		expect(
			await screen.findByText( 'This service is still used by existing bookings and cannot be deleted.' )
		).toBeInTheDocument();

		fireEvent.click( screen.getByRole( 'button', { name: 'Deactivate it instead.' } ) );

		await screen.findByText( /Service deactivated/ );
		const put = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'PUT' === ( options as { method?: string } )?.method );
		expect( JSON.parse( ( put?.[ 1 ] as { body: string } ).body ) ).toEqual( { status: 'inactive' } );
	} );

	it( 'the event page carries the same delete flow inside its expanded strip', async () => {
		stubWire( { services: [ eventFixture() ], occurrences: [ occurrenceFixture() ] }, ( method ) => {
			if ( 'DELETE' === method ) {
				return Promise.resolve( undefined );
			}
			return Promise.reject( new Error( `unexpected ${ method }` ) );
		} );
		renderScreen( '10' );
		await screen.findByText( /^Today, / );

		fireEvent.click( screen.getByRole( 'button', { name: 'Edit settings' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Delete service' } ) );
		fireEvent.click( within( screen.getByRole( 'dialog' ) ).getByRole( 'button', { name: 'Delete' } ) );

		await screen.findByText( 'Service deleted.' );
		expect( window.location.hash ).toBe( '' );
	} );
} );

// -------------------------------------------------------------------------------------------
// Staff: the page gets a checklist, so the service-to-staff link gains a second
// editor - answering "who does this?" where the question is asked, instead of four staff
// drawers each ticking the same service. Hours are NOT edited here: they belong to the staff
// member and are shared across every service they perform, so they show read-only with a
// pointer at the Staff screen. Without the addon the section disappears completely.
// -------------------------------------------------------------------------------------------

describe( 'AppointmentDetailPage - the staff section', () => {
	const alex = resourceFixture( { id: 1, name: 'Alex', service_ids: [ 1, 7 ] } );
	const dana = resourceFixture( { id: 2, name: 'Dana', service_ids: [ 7 ], rules: [] } );

	it( 'lists who performs this service, with their hours read-only and a pointer at the Staff screen', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [ alex, dana ] } );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Staff who perform this' } );

		expect( await screen.findByLabelText( 'Alex' ) ).toBeChecked();
		expect( screen.getByLabelText( 'Dana' ) ).not.toBeChecked();
		// Alex's Monday window, in the site's display format, read-only.
		expect( screen.getByText( /Monday 09:00-17:00/ ) ).toBeInTheDocument();
		const pointer = screen.getByRole( 'link', { name: /Staff screen/ } );
		expect( pointer.getAttribute( 'href' ) ).toContain( 'page=reservant-staff' );
	} );

	it( 'Save writes each CHANGED link through the staff route - both sides write the same column', async () => {
		const resourcePuts: { path: string; body: Record< string, unknown > }[] = [];
		stubWire( { services: [ serviceFixture() ], resources: [ alex, dana ] }, ( method, path, body ) => {
			if ( 'PUT' === method && path.startsWith( '/admin/resources/' ) ) {
				resourcePuts.push( { path, body } );
				return Promise.resolve( { ...alex, ...body } );
			}
			if ( 'PUT' === method && '/admin/services/1' === path ) {
				return Promise.resolve( { ...serviceFixture(), ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Staff who perform this' } );

		fireEvent.click( await screen.findByLabelText( 'Alex' ) );
		fireEvent.click( screen.getByLabelText( 'Dana' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		await screen.findByText( 'Service saved.' );
		// Replace-all per resource, preserving the OTHER services each one performs.
		expect( resourcePuts ).toEqual( [
			{ path: '/admin/resources/1', body: { service_ids: [ 7 ] } },
			{ path: '/admin/resources/2', body: { service_ids: [ 7, 1 ] } },
		] );
	} );

	it( 'an untouched checklist sends no resource PUT at all', async () => {
		stubWire( { services: [ serviceFixture() ], resources: [ alex, dana ] }, ( method, path, body ) => {
			if ( 'PUT' === method && '/admin/services/1' === path ) {
				return Promise.resolve( { ...serviceFixture(), ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Staff who perform this' } );

		fireEvent.click( screen.getByRole( 'button', { name: 'Save service' } ) );

		await screen.findByText( 'Service saved.' );
		expect( mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).startsWith( '/admin/resources/' ) ) ).toBe( false );
	} );

	it( 'disappears completely without the staff addon - no section, no request, no placeholder', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'events', 'seat-maps' ] } );
		stubWire( { services: [ serviceFixture() ] } );
		renderScreen( '1' );
		await screen.findByRole( 'heading', { name: 'Haircut' } );

		expect( screen.queryByRole( 'heading', { name: 'Staff who perform this' } ) ).not.toBeInTheDocument();
		expect( mockedApiFetch.mock.calls.some( ( [ path ] ) => String( path ).startsWith( '/admin/resources' ) ) ).toBe( false );
	} );
} );

// -------------------------------------------------------------------------------------------
// Creation: the New service menu already chose the type (the choice is which entry you press),
// and the form it opens is the detail page itself, blank. A new event lands with its
// settings expanded and no dates section to distract from the save; the first save gives
// it a real id and the page becomes the ordinary event page with the composer already open,
// ready for a season.
// -------------------------------------------------------------------------------------------

describe( 'ServicesScreen - creating a service on the detail page', () => {
	it( 'the create buttons navigate to the typed create hash', async () => {
		stubWire( { services: [ serviceFixture(), eventFixture() ] } );
		renderScreen();
		await screen.findByText( 'Wine tasting' );

		fireEvent.click( screen.getByRole( 'button', { name: 'New service' } ) );
		fireEvent.click( screen.getByRole( 'menuitem', { name: /New appointment/ } ) );
		expect( window.location.hash ).toBe( '#/new-appointment' );

		fireEvent.click( screen.getByRole( 'button', { name: 'New service' } ) );
		fireEvent.click( screen.getByRole( 'menuitem', { name: /New event/ } ) );
		expect( window.location.hash ).toBe( '#/new-event' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );

	it( 'the new-event page is the blank settings form, and the first save moves to the real id', async () => {
		stubWire( { services: [] }, ( method, path, body ) => {
			if ( 'POST' === method && '/admin/services' === path ) {
				return Promise.resolve( { ...eventFixture(), id: 77, ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( 'new-event' );

		expect( await screen.findByRole( 'heading', { name: 'New event' } ) ).toBeInTheDocument();
		expect( screen.getByLabelText( 'Name' ) ).toHaveValue( '' );
		// Nothing to delete, no stored status to flip, and no dates until the row exists.
		expect( screen.queryByRole( 'button', { name: 'Delete service' } ) ).not.toBeInTheDocument();
		expect( screen.queryByLabelText( 'Status' ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'Add dates' } ) ).not.toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Harvest dinner' } } );
		fireEvent.change( screen.getByLabelText( 'Price (EUR)' ), { target: { value: '55.00' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Create event and add dates' } ) );

		await waitFor( () => expect( window.location.hash ).toBe( '#/77' ) );
		const post = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'POST' === ( options as { method?: string } )?.method );
		const body = JSON.parse( ( post?.[ 1 ] as { body: string } ).body ) as Record< string, unknown >;
		expect( body.type ).toBe( 'event' );
		expect( body.name ).toBe( 'Harvest dinner' );
		expect( body.price_minor ).toBe( 5500 );
		// A create NAMES the site currency the price label promised; an edit never sends the key.
		expect( body.currency ).toBe( 'EUR' );
	} );

	it( 'the new-appointment page carries the Timing section and creates with its type', async () => {
		stubWire( { services: [] }, ( method, path, body ) => {
			if ( 'POST' === method && '/admin/services' === path ) {
				return Promise.resolve( { ...serviceFixture(), id: 78, ...body } );
			}
			return Promise.reject( new Error( `unexpected ${ method } ${ path }` ) );
		} );
		renderScreen( 'new-appointment' );

		expect( await screen.findByRole( 'heading', { name: 'New appointment' } ) ).toBeInTheDocument();
		expect( screen.getByLabelText( 'Duration (minutes)' ) ).toBeInTheDocument();
		expect( screen.queryByLabelText( 'Capacity per date' ) ).not.toBeInTheDocument();

		fireEvent.change( screen.getByLabelText( 'Name' ), { target: { value: 'Beard trim' } } );
		fireEvent.click( screen.getByRole( 'button', { name: 'Create appointment' } ) );

		await waitFor( () => expect( window.location.hash ).toBe( '#/78' ) );
		const post = mockedApiFetch.mock.calls.find( ( [ , options ] ) => 'POST' === ( options as { method?: string } )?.method );
		expect( ( JSON.parse( ( post?.[ 1 ] as { body: string } ).body ) as Record< string, unknown > ).type ).toBe( 'appointment' );
	} );

	it( 'a create hash for an unentitled module answers not-found, never a form', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		stubWire( { services: [] } );
		renderScreen( 'new-event' );

		expect( await screen.findByText( 'No service with this id.' ) ).toBeInTheDocument();
		expect( screen.queryByLabelText( 'Name' ) ).not.toBeInTheDocument();
	} );
} );

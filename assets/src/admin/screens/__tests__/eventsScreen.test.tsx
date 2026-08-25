import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { format } from 'date-fns';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { Occurrence, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { ApiError, siteToUtc } from '../../../shared';
import { EventsScreen } from '../EventsScreen';

/**
 * The admin-redesign move, events edition: the add-occurrence form now lives in a right-hand
 * drawer opened by "Add occurrence", with the submit pinned in the footer, and the native
 * date/time inputs replaced by `DateField`/`TimeField`. Before this file the add form had no test
 * driving it at all - `screenSmoke` only proved the button existed - so the conversions the form
 * performs (site-tz date+times -> `siteToUtc` -> UTC wire strings) were unpinned. These pin: the
 * drawer lifecycle (open on demand, STAY OPEN across adds, date-only reset as the double-add
 * guard, discard prompt), the exact wire body, the seat-map capacity split, and the cancel
 * confirm's 409 `referenced` answer. The edit-drawer suite pins the reschedule path the same way:
 * the site-wall-clock prefill (never the wire UTC, never the display-format spellings), the
 * touched-fields-only PUT body, the close-on-save lifecycle the add hopper deliberately lacks,
 * and the two 409 refusals answered inline where the drawer's backdrop would hide a table-level
 * notice.
 */
jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

const TZ = 'Europe/Athens';

function setBootConfig( dateFormat = 'Y-m-d', timeFormat = 'H:i' ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [ 'reservant_manage_bookings', 'reservant_manage_settings' ],
		currency: 'EUR',
		timezone: TZ,
		granularityMin: 15,
		startOfWeek: 1,
		// The drawer's fields and the occurrence table render the site formats on their faces now;
		// the `Y-m-d`/`H:i` defaults spell exactly the machine strings the wire-focused assertions
		// below read, so those suites keep asserting one string that means both the display and
		// the wire value. The format-sensitive suite passes its own contrasting pair per case.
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

function serviceFixture( overrides: Partial< Service > = {} ): Service {
	return {
		id: 2,
		name: 'Gala Night',
		description: '',
		type: 'event',
		duration_min: 120,
		processing_time_min: 0,
		buffer_before_min: 0,
		buffer_after_min: 0,
		capacity: 40,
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

function occurrenceFixture( overrides: Partial< Occurrence > = {} ): Occurrence {
	return {
		id: 1,
		service_id: 2,
		start_utc: '2026-08-07 18:00:00',
		end_utc: '2026-08-07 20:00:00',
		capacity: 40,
		booked: 3,
		status: 'active',
		...overrides,
	};
}

function respondWithCatalog( path: string ): Promise< unknown > {
	if ( path.startsWith( '/admin/services' ) ) {
		return Promise.resolve( {
			services: [ serviceFixture(), serviceFixture( { id: 3, name: 'Seated Recital', seat_map_id: 5 } ) ],
		} );
	}
	if ( path.startsWith( '/admin/occurrences' ) ) {
		return Promise.resolve( { occurrences: [ occurrenceFixture() ] } );
	}
	return Promise.reject( new Error( `unexpected path: ${ path }` ) );
}

/** Selects the plain-capacity event service and waits for its occurrence table. */
async function pickGalaNight(): Promise< void > {
	const eventSelect = await screen.findByLabelText( 'Event' );
	await waitFor( () => expect( within( eventSelect ).getByText( 'Gala Night' ) ).toBeInTheDocument() );
	fireEvent.change( eventSelect, { target: { value: '2' } } );
	await screen.findByText( '3 / 40' );
}

/** Opens the add drawer and answers it as the scope for everything form-side. */
function openAddDrawer(): HTMLElement {
	fireEvent.click( screen.getByRole( 'button', { name: 'Add occurrence' } ) );
	return screen.getByRole( 'dialog', { name: 'Add an occurrence' } );
}

/** Opens the edit drawer from the fixture's one active row - the only place Edit is reachable from. */
function openEditDrawer(): HTMLElement {
	fireEvent.click( screen.getByRole( 'button', { name: 'Edit' } ) );
	return screen.getByRole( 'dialog', { name: 'Edit occurrence' } );
}

/**
 * Picks the 15th of the CURRENT month through the drawer's `DateField` and returns the
 * `yyyy-MM-dd` it produces - the field opens on the current month when empty, and the 15th exists
 * in every month, mid-grid, never duplicated by an adjacent-month cell. Derived rather than
 * hardcoded so the suite never depends on when it runs.
 */
function pickDate( drawer: HTMLElement ): string {
	fireEvent.click( within( drawer ).getByLabelText( 'Date' ) );
	fireEvent.click( within( drawer ).getByText( '15' ) );
	return `${ format( new Date(), 'yyyy-MM' ) }-15`;
}

/** Chooses `time` in the drawer's TimeField labelled `label` (mousedown - the list closes on blur before a click could land). */
function pickTime( drawer: HTMLElement, label: string, time: string ): void {
	fireEvent.click( within( drawer ).getByLabelText( label ) );
	fireEvent.mouseDown( within( drawer ).getByRole( 'option', { name: time } ) );
}

describe( 'EventsScreen - the add-occurrence drawer', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it( 'opens on demand with the date, both times, and a capacity box for a plain-capacity event', async () => {
		renderWithClient( <EventsScreen /> );

		await pickGalaNight();
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();

		const drawer = openAddDrawer();
		expect( within( drawer ).getByLabelText( 'Date' ) ).toHaveTextContent( 'Choose a date' );
		// blankAddForm's defaults, shown on the new triggers.
		expect( within( drawer ).getByLabelText( 'Start time' ) ).toHaveTextContent( '09:00' );
		expect( within( drawer ).getByLabelText( 'End time' ) ).toHaveTextContent( '10:00' );
		expect( within( drawer ).getByLabelText( 'Capacity' ) ).toHaveValue( 10 );
		// No date picked yet, so nothing can be filed.
		expect( within( drawer ).getByRole( 'button', { name: 'Add occurrence' } ) ).toBeDisabled();
	} );

	it( 'offers NO capacity box for a seat-mapped event - the server derives and overrides it', async () => {
		renderWithClient( <EventsScreen /> );

		const eventSelect = await screen.findByLabelText( 'Event' );
		await waitFor( () => expect( within( eventSelect ).getByText( 'Seated Recital' ) ).toBeInTheDocument() );
		fireEvent.change( eventSelect, { target: { value: '3' } } );
		await screen.findByText( '3 / 40' );

		const drawer = openAddDrawer();
		// A box here would promise an input `OccurrencesAdminController` is committed to ignoring
		// on POST and rejecting on PUT.
		expect( within( drawer ).queryByLabelText( 'Capacity' ) ).not.toBeInTheDocument();
		expect( within( drawer ).getByText( 'Capacity is derived from this event\'s seat map.' ) ).toBeInTheDocument();
	} );

	it( 'posts siteToUtc-converted UTC strings and stays open, date cleared, for the next date of the run', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			renderWithClient( <EventsScreen /> );

			await pickGalaNight();
			const drawer = openAddDrawer();

			const picked = pickDate( drawer );
			pickTime( drawer, 'Start time', '18:00' );
			pickTime( drawer, 'End time', '20:00' );
			fireEvent.change( within( drawer ).getByLabelText( 'Capacity' ), { target: { value: '25' } } );

			mockedApiFetch.mockImplementationOnce( () => Promise.resolve( occurrenceFixture( { id: 9 } ) ) );
			fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Add occurrence' } ) );

			// The wire carries UTC wall-clock strings converted from the SITE's timezone - never the
			// raw picked strings (`OccurrencesAdminController::utcDateTime()` parses them as UTC, so
			// sending site-local text would shift every occurrence by the site's offset).
			await waitFor( () => {
				const post = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'POST' === init?.method );
				expect( post ).toBeDefined();
				expect( JSON.parse( String( post?.[ 1 ]?.body ) ) ).toEqual( {
					service_id: 2,
					start_utc: siteToUtc( picked, '18:00', TZ ),
					end_utc: siteToUtc( picked, '20:00', TZ ),
					capacity: 25,
				} );
			} );

			// Stay-open is the decision under test: a schedule is entered in runs, so the drawer
			// holds its ground with only the DATE cleared - the times stand for the next date, and
			// the empty date disables the button so a double press cannot file the same occurrence
			// twice.
			expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Occurrence added.' );
			expect( within( drawer ).getByLabelText( 'Date' ) ).toHaveTextContent( 'Choose a date' );
			expect( within( drawer ).getByLabelText( 'Start time' ) ).toHaveTextContent( '18:00' );
			expect( within( drawer ).getByLabelText( 'End time' ) ).toHaveTextContent( '20:00' );
			expect( within( drawer ).getByRole( 'button', { name: 'Add occurrence' } ) ).toBeDisabled();

			// The baseline moved with the reset, so closing right after a landed add never prompts
			// about work that is already filed.
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).not.toHaveBeenCalled();
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'a dirty drawer asks before discarding and honours a refusal', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' ).mockReturnValue( false );
		try {
			renderWithClient( <EventsScreen /> );

			await pickGalaNight();
			const drawer = openAddDrawer();
			pickDate( drawer );

			// Escape and backdrop clicks are dismissal accidents the old always-on-screen form
			// could not have; a picked date must never be discarded silently.
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).toHaveBeenCalled();
			expect( screen.getByRole( 'dialog', { name: 'Add an occurrence' } ) ).toBeInTheDocument();

			confirmSpy.mockReturnValue( true );
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );
} );

describe( 'EventsScreen - the cancel confirm survives beside the drawer', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it( '"Keep it" backs out without a request; confirming surfaces the 409 referenced refusal', async () => {
		renderWithClient( <EventsScreen /> );

		await pickGalaNight();

		// Step one: back out. The confirm is a styled Modal, never `window.confirm` - the refusal
		// path below needs somewhere visible to land.
		fireEvent.click( screen.getByRole( 'button', { name: 'Cancel' } ) );
		fireEvent.click( within( screen.getByRole( 'dialog', { name: 'Cancel this occurrence?' } ) ).getByRole( 'button', { name: 'Keep it' } ) );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		expect( mockedApiFetch.mock.calls.some( ( [ , init ] ) => 'DELETE' === init?.method ) ).toBe( false );

		// Step two: confirm against an occurrence a booking still actively holds - the server
		// refuses with 409 `referenced`, and the refusal must surface as the inline warning, not
		// vanish into a toastless void now that other flows live in overlays. Keyed on the METHOD,
		// not on call order - a background refetch sneaking in ahead of the DELETE must not eat
		// the rejection.
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'DELETE' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( screen.getByRole( 'button', { name: 'Cancel' } ) );
		fireEvent.click(
			within( screen.getByRole( 'dialog', { name: 'Cancel this occurrence?' } ) ).getByRole( 'button', { name: 'Cancel occurrence' } )
		);

		expect(
			await screen.findByText( 'This occurrence still has active bookings and cannot be cancelled.' )
		).toBeInTheDocument();
	} );
} );

describe( 'EventsScreen - the edit drawer', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it( 'prefills the SITE wall clock, and a clean footer Cancel closes without a prompt', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			renderWithClient( <EventsScreen /> );
			await pickGalaNight();

			const drawer = openEditDrawer();
			// 18:00-20:00 UTC is 21:00-23:00 in Athens that August: a prefill copied off the wire
			// strings would show the UTC clock, and one run through `formatDay`/`formatClock`
			// would hand the fields display spellings they cannot parse back. The machine
			// spellings below are what round-trips.
			expect( within( drawer ).getByLabelText( 'Date' ) ).toHaveTextContent( '2026-08-07' );
			expect( within( drawer ).getByLabelText( 'Start time' ) ).toHaveTextContent( '21:00' );
			expect( within( drawer ).getByLabelText( 'End time' ) ).toHaveTextContent( '23:00' );
			expect( within( drawer ).getByLabelText( 'Capacity' ) ).toHaveValue( 40 );

			// The paired Cancel is the ServicesScreen footer the add drawer deliberately lacks -
			// and an untouched form is not dirty, so no discard prompt stands in its way.
			fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Cancel' } ) );
			expect( confirmSpy ).not.toHaveBeenCalled();
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'PUTs only the touched instants to /admin/occurrences/{id}, then closes and toasts', async () => {
		renderWithClient( <EventsScreen /> );
		await pickGalaNight();
		const drawer = openEditDrawer();

		pickTime( drawer, 'Start time', '19:00' );
		pickTime( drawer, 'End time', '21:30' );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( occurrenceFixture() );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save changes' } ) );

		// The body carries the two instants siteToUtc converted from the SITE's wall clock - and
		// NOTHING else: capacity went untouched, and an untouched field must stay off the wire
		// because the server's guards key on a key's PRESENCE, not on whether it changed anything.
		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( put?.[ 0 ] ).toBe( '/admin/occurrences/1' );
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toEqual( {
				start_utc: siteToUtc( '2026-08-07', '19:00', TZ ),
				end_utc: siteToUtc( '2026-08-07', '21:30', TZ ),
			} );
		} );

		// Close-on-save is the ServicesScreen rule this drawer follows - the exact opposite of
		// the add hopper beside it, which holds its ground across a whole season of adds.
		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Occurrence updated.' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );

	it( 'a capacity-only change sends neither instant - presence alone would trip the schedule guard', async () => {
		renderWithClient( <EventsScreen /> );
		await pickGalaNight();
		const drawer = openEditDrawer();

		fireEvent.change( within( drawer ).getByLabelText( 'Capacity' ), { target: { value: '45' } } );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( occurrenceFixture( { capacity: 45 } ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save changes' } ) );

		// `{capacity}` and nothing else: sending an unchanged start_utc alongside would turn this
		// bump into a 409 `referenced` on any occurrence with active bookings - the one edit the
		// server's schedule-only guard was explicitly shaped to allow.
		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toEqual( { capacity: 45 } );
		} );
	} );

	it( 'answers the 409 referenced refusal inline and keeps the drawer open', async () => {
		renderWithClient( <EventsScreen /> );
		await pickGalaNight();
		const drawer = openEditDrawer();

		pickTime( drawer, 'Start time', '19:00' );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save changes' } ) );

		// Inline INSIDE the drawer, where the admin is looking - the backdrop covers the spot the
		// cancel flow's table-level notice lands on - and the drawer stays up so the times can be
		// put back rather than lost with the dismissal.
		expect(
			await within( drawer ).findByText( 'The date and time cannot be changed while this occurrence has active bookings.' )
		).toBeInTheDocument();
		expect( screen.getByRole( 'dialog', { name: 'Edit occurrence' } ) ).toBeInTheDocument();
	} );

	it( 'answers the 409 capacity refusal with its own message - a distinct refusal, not referenced', async () => {
		renderWithClient( <EventsScreen /> );
		await pickGalaNight();
		const drawer = openEditDrawer();

		fireEvent.change( within( drawer ).getByLabelText( 'Capacity' ), { target: { value: '1' } } );

		// `isReferencedConflict` never matches this one (`message` is 'capacity', not
		// 'referenced'), so lumping it into the referenced wording would tell the admin their
		// dates are locked when it is the number that is too small.
		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'capacity', data: { status: 409 } }, 409 ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( drawer ).getByRole( 'button', { name: 'Save changes' } ) );

		expect(
			await within( drawer ).findByText( 'Capacity cannot drop below what is already booked.' )
		).toBeInTheDocument();
	} );

	it( 'offers NO capacity box for a seat-mapped event - on PUT the server refuses the whole patch', async () => {
		renderWithClient( <EventsScreen /> );

		const eventSelect = await screen.findByLabelText( 'Event' );
		await waitFor( () => expect( within( eventSelect ).getByText( 'Seated Recital' ) ).toBeInTheDocument() );
		fireEvent.change( eventSelect, { target: { value: '3' } } );
		await screen.findByText( '3 / 40' );

		const drawer = openEditDrawer();
		// Sharper than the add drawer's version of this rule: POST quietly overrides a sent
		// capacity, but PUT answers it with a 400 refusing the WHOLE patch - so the omitted box
		// is the difference between saving and not.
		expect( within( drawer ).queryByLabelText( 'Capacity' ) ).not.toBeInTheDocument();
		expect( within( drawer ).getByText( 'Capacity is derived from this event\'s seat map.' ) ).toBeInTheDocument();
	} );
} );

describe( 'EventsScreen - the occurrence table Start and End cells', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it.each( [
		[ 'd/m/Y', 'H:i', '07/08/2026 21:00', '07/08/2026 23:00' ],
		[ 'F j, Y', 'g:i a', 'August 7, 2026 9:00 pm', 'August 7, 2026 11:00 pm' ],
	] )(
		'renders both cells as %s %s says - site formats, site timezone, no seconds',
		async ( dateFormat, timeFormat, start, end ) => {
			setBootConfig( dateFormat, timeFormat );
			renderWithClient( <EventsScreen /> );
			await pickGalaNight();

			// 18:00/20:00 UTC are 21:00/23:00 in Athens that August, so these assert the timezone
			// conversion and the formatting in one reading - and their absence of seconds is what
			// the old `toLocaleString()` cells could not promise on any reader's machine.
			expect( screen.getByText( start ) ).toBeInTheDocument();
			expect( screen.getByText( end ) ).toBeInTheDocument();
			expect( screen.queryByText( '2026-08-07 18:00:00' ) ).not.toBeInTheDocument();
			expect( screen.queryByText( '2026-08-07 20:00:00' ) ).not.toBeInTheDocument();
		}
	);
} );

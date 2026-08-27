import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { Occurrence, Service } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { ApiError, siteToUtc } from '../../../shared';
import { ServicesScreen } from '../ServicesScreen';

/**
 * The per-row occurrence overlays on the event DETAIL page (they moved here when the Events
 * screen went): the edit dialog's site-wall-clock prefill, its touched-fields-only
 * PUT body, the close-on-save lifecycle, the two 409 refusals answered inline, the guarded
 * cancel's 409 landing at table level, and the Date/Time cells spelling the site's own display
 * formats. The run composer's suite lives in `serviceDetail.test.tsx`.
 */
jest.mock( '../../api/client', () => ( {
	...jest.requireActual( '../../api/client' ),
	apiFetch: jest.fn(),
} ) );

const mockedApiFetch = apiFetch as jest.MockedFunction< typeof apiFetch >;

const TZ = 'Europe/Athens';

window.scrollTo = jest.fn();

function setBootConfig( dateFormat = 'Y-m-d', timeFormat = 'H:i' ): void {
	( window as { reservantAdmin?: unknown } ).reservantAdmin = {
		restRoot: '/wp-json/',
		nonce: 'test-nonce',
		caps: [ 'reservant_manage_bookings', 'reservant_manage_settings' ],
		currency: 'EUR',
		timezone: TZ,
		granularityMin: 15,
		startOfWeek: 1,
		// `Y-m-d`/`H:i` spell exactly the machine strings the wire-focused assertions read, so
		// those suites assert one string that means both the display and the wire value. The
		// format-sensitive suite passes its own contrasting pair per case.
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
		has_active_bookings: false,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		updated_at: '2026-01-01 00:00:00',
		...overrides,
	};
}

/** A FUTURE date, so the row still carries Edit and Cancel - a past date deliberately has neither. */
function occurrenceFixture( overrides: Partial< Occurrence > = {} ): Occurrence {
	return {
		id: 1,
		service_id: 2,
		start_utc: '2030-08-07 18:00:00',
		end_utc: '2030-08-07 20:00:00',
		capacity: 40,
		booked: 3,
		status: 'active',
		...overrides,
	};
}

function respondWithCatalog( path: string ): Promise< unknown > {
	if ( path.startsWith( '/admin/services' ) ) {
		return Promise.resolve( {
			services: [ serviceFixture(), serviceFixture( { id: 3, name: 'Seated Recital', seat_map_id: 5, seat_map_name: 'Recital hall' } ) ],
		} );
	}
	if ( path.startsWith( '/admin/occurrences' ) ) {
		return Promise.resolve( { occurrences: [ occurrenceFixture() ] } );
	}
	if ( path.startsWith( '/admin/seat-maps' ) ) {
		return Promise.resolve( { seat_maps: [ { id: 5, name: 'Recital hall', spec: '', seats: [] } ] } );
	}
	return Promise.reject( new Error( `unexpected path: ${ path }` ) );
}

/** Renders the event detail page and waits for its one occurrence row. */
async function openGalaNight( id = '2' ): Promise< void > {
	renderWithClient( <ServicesScreen id={ id } /> );
	await screen.findByText( '3 / 40' );
}

function openEditDialog(): HTMLElement {
	fireEvent.click( screen.getByRole( 'button', { name: 'Edit' } ) );
	return screen.getByRole( 'dialog', { name: 'Edit occurrence' } );
}

/** Chooses `time` in the dialog's TimeField labelled `label` (mousedown - the list closes on blur before a click could land). */
function pickTime( dialog: HTMLElement, label: string, time: string ): void {
	fireEvent.click( within( dialog ).getByLabelText( label ) );
	fireEvent.mouseDown( within( dialog ).getByRole( 'option', { name: time } ) );
}

describe( 'event detail page - the guarded cancel', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it( '"Keep it" backs out without a request; confirming surfaces the 409 referenced refusal', async () => {
		await openGalaNight();

		// Step one: back out. The confirm is a styled Modal, never `window.confirm` - the refusal
		// path below needs somewhere visible to land.
		fireEvent.click( screen.getByRole( 'button', { name: 'Cancel' } ) );
		fireEvent.click(
			within( screen.getByRole( 'dialog', { name: 'Cancel this occurrence?' } ) ).getByRole( 'button', { name: 'Keep it' } )
		);
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		expect( mockedApiFetch.mock.calls.some( ( [ , init ] ) => 'DELETE' === init?.method ) ).toBe( false );

		// Step two: confirm against an occurrence a booking still actively holds. Keyed on the
		// METHOD, not call order - a background refetch must not eat the rejection.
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

describe( 'event detail page - the edit dialog', () => {
	beforeEach( () => {
		setBootConfig();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it( 'prefills the SITE wall clock, and a clean footer Cancel closes without a prompt', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' );
		try {
			await openGalaNight();

			const dialog = openEditDialog();
			// 18:00-20:00 UTC is 21:00-23:00 in Athens that August: a prefill copied off the wire
			// strings would show the UTC clock, and one run through `formatDay`/`formatClock`
			// would hand the fields display spellings they cannot parse back.
			expect( within( dialog ).getByLabelText( 'Date' ) ).toHaveTextContent( '2030-08-07' );
			expect( within( dialog ).getByLabelText( 'Start time' ) ).toHaveTextContent( '21:00' );
			expect( within( dialog ).getByLabelText( 'End time' ) ).toHaveTextContent( '23:00' );
			expect( within( dialog ).getByLabelText( 'Capacity' ) ).toHaveValue( 40 );

			fireEvent.click( within( dialog ).getByRole( 'button', { name: 'Cancel' } ) );
			expect( confirmSpy ).not.toHaveBeenCalled();
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'a dirty edit dialog asks before discarding and honours a refusal', async () => {
		const confirmSpy = jest.spyOn( window, 'confirm' ).mockReturnValue( false );
		try {
			await openGalaNight();
			const dialog = openEditDialog();
			pickTime( dialog, 'Start time', '19:00' );

			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( confirmSpy ).toHaveBeenCalled();
			expect( screen.getByRole( 'dialog', { name: 'Edit occurrence' } ) ).toBeInTheDocument();

			confirmSpy.mockReturnValue( true );
			fireEvent.keyDown( document, { key: 'Escape' } );
			expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
		} finally {
			confirmSpy.mockRestore();
		}
	} );

	it( 'PUTs only the touched instants to /admin/occurrences/{id}, then closes and toasts', async () => {
		await openGalaNight();
		const dialog = openEditDialog();

		pickTime( dialog, 'Start time', '19:00' );
		pickTime( dialog, 'End time', '21:30' );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( occurrenceFixture() );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( dialog ).getByRole( 'button', { name: 'Save changes' } ) );

		// The two instants siteToUtc converted from the SITE's wall clock - and NOTHING else:
		// capacity went untouched, and an untouched field must stay off the wire because the
		// server's guards key on a key's PRESENCE, not on whether it changed anything.
		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( put?.[ 0 ] ).toBe( '/admin/occurrences/1' );
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toEqual( {
				start_utc: siteToUtc( '2030-08-07', '19:00', TZ ),
				end_utc: siteToUtc( '2030-08-07', '21:30', TZ ),
			} );
		} );

		expect( await screen.findByTestId( 'snackbar' ) ).toHaveTextContent( 'Occurrence updated.' );
		expect( screen.queryByRole( 'dialog' ) ).not.toBeInTheDocument();
	} );

	it( 'a capacity-only change sends neither instant - presence alone would trip the schedule guard', async () => {
		await openGalaNight();
		const dialog = openEditDialog();

		fireEvent.change( within( dialog ).getByLabelText( 'Capacity' ), { target: { value: '45' } } );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.resolve( occurrenceFixture( { capacity: 45 } ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( dialog ).getByRole( 'button', { name: 'Save changes' } ) );

		await waitFor( () => {
			const put = mockedApiFetch.mock.calls.find( ( [ , init ] ) => 'PUT' === init?.method );
			expect( put ).toBeDefined();
			expect( JSON.parse( String( put?.[ 1 ]?.body ) ) ).toEqual( { capacity: 45 } );
		} );
	} );

	it( 'answers the 409 referenced refusal inline and keeps the dialog open', async () => {
		await openGalaNight();
		const dialog = openEditDialog();

		pickTime( dialog, 'Start time', '19:00' );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'referenced', data: { status: 409 } }, 409 ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( dialog ).getByRole( 'button', { name: 'Save changes' } ) );

		// Inline INSIDE the dialog, where the admin is looking - the backdrop covers the spot the
		// cancel flow's table-level notice lands on.
		expect(
			await within( dialog ).findByText( 'The date and time cannot be changed while this occurrence has active bookings.' )
		).toBeInTheDocument();
		expect( screen.getByRole( 'dialog', { name: 'Edit occurrence' } ) ).toBeInTheDocument();
	} );

	it( 'answers the 409 capacity refusal with its own message - a distinct refusal, not referenced', async () => {
		await openGalaNight();
		const dialog = openEditDialog();

		fireEvent.change( within( dialog ).getByLabelText( 'Capacity' ), { target: { value: '1' } } );

		mockedApiFetch.mockImplementation( ( path, init ) => {
			if ( 'PUT' === init?.method ) {
				return Promise.reject( ApiError.fromResponse( { code: 'conflict', message: 'capacity', data: { status: 409 } }, 409 ) );
			}
			return respondWithCatalog( path );
		} );
		fireEvent.click( within( dialog ).getByRole( 'button', { name: 'Save changes' } ) );

		expect(
			await within( dialog ).findByText( 'Capacity cannot drop below what is already booked.' )
		).toBeInTheDocument();
	} );

	it( 'offers NO capacity box for a seat-mapped event - on PUT the server refuses the whole patch', async () => {
		await openGalaNight( '3' );

		const dialog = openEditDialog();
		// POST quietly overrides a sent capacity, but PUT answers it with a 400 refusing the
		// WHOLE patch - the omitted box is the difference between saving and not.
		expect( within( dialog ).queryByLabelText( 'Capacity' ) ).not.toBeInTheDocument();
		expect( within( dialog ).getByText( 'Capacity is derived from this event\'s seat map.' ) ).toBeInTheDocument();
	} );
} );

describe( 'event detail page - the date rows Date and Time cells', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( respondWithCatalog );
	} );

	it.each( [
		[ 'd/m/Y', 'H:i', '07/08/2030', '21:00 - 23:00' ],
		[ 'F j, Y', 'g:i a', 'August 7, 2030', '9:00 pm - 11:00 pm' ],
	] )(
		'renders both cells as %s %s says - site formats, site timezone, no seconds',
		async ( dateFormat, timeFormat, date, times ) => {
			setBootConfig( dateFormat, timeFormat );
			await openGalaNight();

			// 18:00/20:00 UTC are 21:00/23:00 in Athens that August, so these assert the timezone
			// conversion and the formatting in one reading - and their absence of seconds is what
			// the old `toLocaleString()` cells could not promise on any reader's machine. The date
			// is spent once, in its own column; the times share the Time cell.
			expect( screen.getByText( date ) ).toBeInTheDocument();
			expect( screen.getByText( times ) ).toBeInTheDocument();
			expect( screen.queryByText( '2030-08-07 18:00:00' ) ).not.toBeInTheDocument();
			expect( screen.queryByText( '2030-08-07 20:00:00' ) ).not.toBeInTheDocument();
		}
	);
} );

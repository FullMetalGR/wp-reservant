import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { apiFetch } from '../../api/client';
import type { SettingsPayload } from '../../api/types';
import { ToastProvider } from '../../components/Toasts';
import { stubAdminBoot } from '../../testing/stubAdminBoot';
import { SettingsScreen } from '../SettingsScreen';

// Same mocking shape as `bookingactions.test.tsx`: only the network boundary is stubbed, every
// hook in `api/queries.ts` runs for real against a real `QueryClient`.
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

function settingsFixture( overrides: Partial< SettingsPayload > = {} ): SettingsPayload {
	return {
		currency: 'EUR',
		checkout_ttl_min: 15,
		approval_ttl_hours: 48,
		payment_ttl_hours: 24,
		purge_on_uninstall: false,
		reminder_lead_hours: 24,
		emails_off: [],
		...overrides,
	};
}

/** One row of `GET /admin/resources`, shaped as the floor listing answers it. */
function resourceFixture( id: number, name: string, overrides: Record< string, unknown > = {} ): Record< string, unknown > {
	return {
		id,
		wp_user_id: null,
		name,
		email: null,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		service_ids: [],
		rules: [ { id, resource_id: id, weekday: 1, start_time: '09:00', end_time: '17:00', valid_from: null, valid_to: null } ],
		...overrides,
	};
}

/**
 * The listing on a site that never bought the staff addon: exactly the implicit business member.
 * `OpeningHoursSection` reads this to tell one-member sites (editable week) from lapsed multi-staff
 * sites (ticket 07's read-only roster), so every fixture that renders the section must answer it.
 */
function implicitOnlyResources(): { resources: Record< string, unknown >[] } {
	return { resources: [ resourceFixture( 1, 'Sunrise Salon', { rules: [] } ) ] };
}

/**
 * The body of the last PUT the screen sent, parsed.
 *
 * Reached by finding the PUT rather than by taking the last call, because a successful save
 * invalidates the settings query and the refetch that follows is the last call. `body` is a JSON
 * STRING (`useSaveSettings` stringifies the patch), so an `objectContaining` matcher against it
 * silently matches nothing.
 */
function lastPutBody(): Record< string, unknown > {
	const put = [ ...mockedApiFetch.mock.calls ]
		.reverse()
		.find( ( call ) => 'PUT' === ( call[ 1 ] as { method?: string } | undefined )?.method );
	if ( undefined === put ) {
		throw new Error( 'no PUT was sent' );
	}
	return JSON.parse( ( put[ 1 ] as { body: string } ).body ) as Record< string, unknown >;
}

/**
 * Review round 1 finding: `canSave` used to check only `currency`, so blanking (or zeroing) a TTL
 * field and clicking Save folded straight through `toPatch()`'s `parseInt(...) || 0` into a
 * 0-minute/0-hour hold sent to the server. These pin that `Save` is disabled - and the mutation
 * never fires - the moment any TTL field is not a positive whole number, mirroring
 * the `canAdd` gating pattern in the events screen's `DatesPanel`.
 */
describe( 'SettingsScreen - TTL gating (review round 1)', () => {
	beforeEach( () => {
		stubAdminBoot();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockResolvedValue( settingsFixture() );
	} );

	it( 'enables Save once the loaded settings are all valid', async () => {
		renderWithClient( <SettingsScreen /> );
		await screen.findByLabelText( 'Checkout hold (minutes)' );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).not.toBeDisabled();
	} );

	it( 'disables Save when the checkout TTL is blanked out, and never calls the save mutation', async () => {
		renderWithClient( <SettingsScreen /> );

		const checkoutField = await screen.findByLabelText( 'Checkout hold (minutes)' );
		fireEvent.change( checkoutField, { target: { value: '' } } );

		const save = screen.getByRole( 'button', { name: 'Save settings' } );
		expect( save ).toBeDisabled();

		// A disabled native <button> never dispatches click, but assert the mutation never ran too -
		// only the initial GET /admin/settings should have happened.
		fireEvent.click( save );
		expect( mockedApiFetch ).toHaveBeenCalledTimes( 1 );
	} );

	it( 'disables Save when a TTL field is exactly "0"', async () => {
		renderWithClient( <SettingsScreen /> );

		const checkoutField = await screen.findByLabelText( 'Checkout hold (minutes)' );
		fireEvent.change( checkoutField, { target: { value: '0' } } );

		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).toBeDisabled();
	} );

	it( 'disables Save when a TTL field holds non-numeric garbage', async () => {
		renderWithClient( <SettingsScreen /> );

		const approvalField = await screen.findByLabelText( 'Approval hold (hours)' );
		fireEvent.change( approvalField, { target: { value: 'abc' } } );

		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).toBeDisabled();
	} );

	it( 're-enables Save once the blanked field is filled back in with a positive integer', async () => {
		renderWithClient( <SettingsScreen /> );

		const paymentField = await screen.findByLabelText( 'Payment hold (hours)' );
		fireEvent.change( paymentField, { target: { value: '' } } );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).toBeDisabled();

		fireEvent.change( paymentField, { target: { value: '12' } } );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).not.toBeDisabled();
	} );
} );

/**
 * The reminder lead time is the one number on this screen where zero is an answer rather than a
 * blanked-out field - it is how "send no reminders" is stored - so it deliberately does NOT share
 * the positive-integer gate the three TTL fields use. These pin that the two rules stay apart.
 */
describe( 'SettingsScreen - reminder lead time', () => {
	beforeEach( () => {
		stubAdminBoot();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockResolvedValue( settingsFixture() );
	} );

	it( 'keeps Save enabled when the lead time is exactly "0", and sends the zero through', async () => {
		renderWithClient( <SettingsScreen /> );

		const lead = await screen.findByLabelText( 'Reminder lead time (hours)' );
		fireEvent.change( lead, { target: { value: '0' } } );

		const save = screen.getByRole( 'button', { name: 'Save settings' } );
		expect( save ).not.toBeDisabled();

		fireEvent.click( save );
		await screen.findByLabelText( 'Reminder lead time (hours)' );
		expect( lastPutBody().reminder_lead_hours ).toBe( 0 );
	} );

	it( 'says "before the booking", never "before the appointment" - events get reminders too (ticket 15)', async () => {
		renderWithClient( <SettingsScreen /> );
		await screen.findByLabelText( 'Reminder lead time (hours)' );

		expect(
			screen.getByText( 'How long before the booking a reminder is sent. Zero switches reminders off.' )
		).toBeInTheDocument();
	} );

	it( 'disables Save when the lead time is blanked out or holds garbage', async () => {
		renderWithClient( <SettingsScreen /> );
		const lead = await screen.findByLabelText( 'Reminder lead time (hours)' );

		fireEvent.change( lead, { target: { value: '' } } );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).toBeDisabled();

		fireEvent.change( lead, { target: { value: 'soon' } } );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).toBeDisabled();

		fireEvent.change( lead, { target: { value: '2' } } );
		expect( screen.getByRole( 'button', { name: 'Save settings' } ) ).not.toBeDisabled();
	} );
} );

/**
 * The stored value is an OFF list and the checkbox reads "send this", so every one of these is
 * about the inversion holding in both directions. Getting it backwards would silently switch off
 * every message the moment an owner opened the screen and saved.
 */
describe( 'SettingsScreen - email switches', () => {
	beforeEach( () => {
		stubAdminBoot();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockResolvedValue( settingsFixture() );
	} );

	it( 'renders one checkbox per bootstrapped message, all on for a site that switched nothing off', async () => {
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByLabelText( 'Customer: your booking is confirmed' ) ).toBeChecked();
		expect( screen.getByLabelText( 'Customer: reminder before the booking' ) ).toBeChecked();
	} );

	it( 'shows a switched-off message as unchecked', async () => {
		mockedApiFetch.mockResolvedValue( settingsFixture( { emails_off: [ 'booking_reminder' ] } ) );
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByLabelText( 'Customer: your booking is confirmed' ) ).toBeChecked();
		expect( screen.getByLabelText( 'Customer: reminder before the booking' ) ).not.toBeChecked();
	} );

	it( 'unchecking a message adds its key to the off list it sends', async () => {
		renderWithClient( <SettingsScreen /> );

		fireEvent.click( await screen.findByLabelText( 'Customer: reminder before the booking' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save settings' } ) );

		await screen.findByLabelText( 'Reminder lead time (hours)' );
		expect( lastPutBody().emails_off ).toEqual( [ 'booking_reminder' ] );
	} );

	it( 'checking a switched-off message takes its key back out of the off list', async () => {
		mockedApiFetch.mockResolvedValue( settingsFixture( { emails_off: [ 'booking_reminder' ] } ) );
		renderWithClient( <SettingsScreen /> );

		fireEvent.click( await screen.findByLabelText( 'Customer: reminder before the booking' ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save settings' } ) );

		await screen.findByLabelText( 'Reminder lead time (hours)' );
		expect( lastPutBody().emails_off ).toEqual( [] );
	} );
} );

/**
 * Nothing asserted what the save actually SENDS until now, and adding the two notification fields
 * to `toPatch()` quietly dropped `purge_on_uninstall` out of it - every save silently stopped
 * carrying the uninstall choice, and eleven passing tests said nothing. A patch that names every
 * key is cheap; discovering the omission from a support ticket is not.
 */
describe( 'SettingsScreen - the saved patch', () => {
	beforeEach( () => {
		stubAdminBoot();
		mockedApiFetch.mockReset();
		mockedApiFetch.mockResolvedValue( settingsFixture( { purge_on_uninstall: true } ) );
	} );

	it( 'carries every settings field, not merely the ones most recently edited', async () => {
		renderWithClient( <SettingsScreen /> );
		await screen.findByLabelText( 'Checkout hold (minutes)' );

		fireEvent.click( screen.getByRole( 'button', { name: 'Save settings' } ) );
		await screen.findByLabelText( 'Reminder lead time (hours)' );

		expect( lastPutBody() ).toEqual( {
			currency: 'EUR',
			checkout_ttl_min: 15,
			approval_ttl_hours: 48,
			payment_ttl_hours: 24,
			purge_on_uninstall: true,
			reminder_lead_hours: 24,
			emails_off: [],
		} );
	} );
} );

/**
 * Ticket 15's gating rule: Opening hours is owned by `appointments` and hides when that module is
 * unentitled, and the staff addon RELOCATES the editor to the Staff screen - the section leaves
 * Settings because its content moved, never because an absence revealed it. Three packagings pin
 * the three sides of that rule.
 */
describe( 'SettingsScreen - Opening hours per packaging', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path: string ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( implicitOnlyResources() );
			}
			if ( path.startsWith( '/admin/opening-hours' ) ) {
				return Promise.resolve( { rules: [] } );
			}
			return Promise.resolve( settingsFixture() );
		} );
	} );

	it( 'shows Opening hours on an appointments site without the staff addon', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByRole( 'heading', { name: 'Opening hours' } ) ).toBeInTheDocument();
	} );

	it( 'never shows Opening hours on an events-only site - nothing there reads the implicit hours', async () => {
		stubAdminBoot( { entitlements: [ 'events' ] } );
		renderWithClient( <SettingsScreen /> );

		// Settle on a field the loaded form always renders, then assert the absence.
		await screen.findByLabelText( 'Checkout hold (minutes)' );
		expect( screen.queryByRole( 'heading', { name: 'Opening hours' } ) ).not.toBeInTheDocument();
	} );

	it( 'relocates Opening hours once the staff addon is bought - the Staff screen owns hours then', async () => {
		stubAdminBoot( { entitlements: [ 'appointments', 'staff' ] } );
		renderWithClient( <SettingsScreen /> );

		await screen.findByLabelText( 'Checkout hold (minutes)' );
		expect( screen.queryByRole( 'heading', { name: 'Opening hours' } ) ).not.toBeInTheDocument();
	} );
} );

/**
 * The editor itself: `GET /admin/opening-hours` in, replace-all `PUT` out. The rules are ordinary
 * availability rules on the implicit staff member, so the section reuses the staff drawer's weekly
 * editor - what these pin is the wiring around it: the stored week appears, and a save sends the
 * WHOLE week to the id-less route (`OpeningHoursAdminController::update()` replaces, so a partial
 * body would silently close the days it omitted).
 */
describe( 'SettingsScreen - Opening hours editor', () => {
	function primeOpeningHours( rules: { weekday: number; start_time: string; end_time: string }[] ): void {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path: string ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( implicitOnlyResources() );
			}
			if ( path.startsWith( '/admin/opening-hours' ) ) {
				return Promise.resolve( { rules } );
			}
			return Promise.resolve( settingsFixture() );
		} );
	}

	beforeEach( () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
	} );

	it( 'renders the stored week: one window on Monday shows its start and end', async () => {
		primeOpeningHours( [ { weekday: 1, start_time: '09:00', end_time: '17:00' } ] );
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByLabelText( 'Start' ) ).toHaveTextContent( '09:00' );
		expect( screen.getByLabelText( 'End' ) ).toHaveTextContent( '17:00' );
	} );

	it( 'saving after removing the last window PUTs an empty week - replace-all, not a patch', async () => {
		primeOpeningHours( [ { weekday: 1, start_time: '09:00', end_time: '17:00' } ] );
		renderWithClient( <SettingsScreen /> );

		fireEvent.click( await screen.findByRole( 'button', { name: 'Remove' } ) );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save opening hours' } ) );

		await screen.findByText( 'Opening hours saved.' );
		expect( mockedApiFetch ).toHaveBeenCalledWith(
			'/admin/opening-hours',
			expect.objectContaining( { method: 'PUT' } )
		);
		expect( lastPutBody() ).toEqual( { rules: [] } );
	} );

	it( 'a window added through the editor rides in the saved week', async () => {
		primeOpeningHours( [] );
		renderWithClient( <SettingsScreen /> );

		// Seven "Add window" buttons, one per weekday in ISO order - the first is Monday.
		const addButtons = await screen.findAllByRole( 'button', { name: 'Add window' } );
		fireEvent.click( addButtons[ 0 ]! );
		fireEvent.click( screen.getByRole( 'button', { name: 'Save opening hours' } ) );

		await screen.findByText( 'Opening hours saved.' );
		expect( lastPutBody() ).toEqual( { rules: [ { weekday: 1, start_time: '09:00', end_time: '17:00' } ] } );
	} );
} );

/**
 * Ticket 07's lapse rule: the staff addon gone with several active staff left behind, and Opening
 * hours turns into a read-only roster of all of them, with the reason - nominating one of three
 * arbitrarily would be worse than editing none. The branch reads the LOADED ROWS, never a lapse
 * flag: a never-entitled site has exactly one active row (the implicit member) and keeps its
 * editor, so multiplicity is the whole signal.
 */
describe( 'SettingsScreen - Opening hours after a staff lapse (ticket 07)', () => {
	function primeResources( resources: Record< string, unknown >[] ): void {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path: string ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( { resources } );
			}
			if ( path.startsWith( '/admin/opening-hours' ) ) {
				return Promise.resolve( { rules: [] } );
			}
			return Promise.resolve( settingsFixture() );
		} );
	}

	beforeEach( () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
	} );

	it( 'lists every active staff member read-only, each with their hours and the reason', async () => {
		primeResources( [
			resourceFixture( 1, 'Sunrise Salon' ),
			resourceFixture( 2, 'Alex', {
				rules: [ { id: 2, resource_id: 2, weekday: 2, start_time: '10:00', end_time: '14:00', valid_from: null, valid_to: null } ],
			} ),
			resourceFixture( 3, 'Sam' ),
		] );
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByText( 'Alex' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Sunrise Salon' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Sam' ) ).toBeInTheDocument();
		expect( screen.getByText( 'Tuesday: 10:00 - 14:00' ) ).toBeInTheDocument();
		expect(
			screen.getByText(
				'The staff addon is no longer active on this site, so these hours are read-only. Each staff member keeps the hours they already have, and bookings keep using them.'
			)
		).toBeInTheDocument();

		expect( screen.queryByRole( 'button', { name: 'Save opening hours' } ) ).not.toBeInTheDocument();
		expect( screen.queryByRole( 'button', { name: 'Add window' } ) ).not.toBeInTheDocument();
	} );

	/**
	 * "Active" in ticket 07's rule is load-bearing: a member deactivated back while the addon was
	 * on takes no bookings and holds no editable hours, so counting them would freeze a site that
	 * is, in every way that matters, a one-person business again.
	 */
	it( 'keeps the editable week when only one staff member is still active', async () => {
		primeResources( [
			resourceFixture( 1, 'Sunrise Salon', { rules: [] } ),
			resourceFixture( 2, 'Alex', { status: 'inactive' } ),
		] );
		renderWithClient( <SettingsScreen /> );

		expect( await screen.findByRole( 'button', { name: 'Save opening hours' } ) ).toBeInTheDocument();
		expect( screen.queryByText( /read-only/ ) ).not.toBeInTheDocument();
	} );
} );

/**
 * Ticket 15's section ruling: named sections rather than tabs, in a settled order, with Opening
 * hours slotted between Booking rules and Emails on the one packaging that shows it. Pinned as the
 * full ordered heading list because a section quietly dropped OR reordered should fail loudly -
 * an equality check catches both where a per-heading `toBeInTheDocument` catches neither.
 */
describe( 'SettingsScreen - sections (ticket 15)', () => {
	beforeEach( () => {
		mockedApiFetch.mockReset();
		mockedApiFetch.mockImplementation( ( path: string ) => {
			if ( path.startsWith( '/admin/resources' ) ) {
				return Promise.resolve( implicitOnlyResources() );
			}
			if ( path.startsWith( '/admin/opening-hours' ) ) {
				return Promise.resolve( { rules: [] } );
			}
			return Promise.resolve( settingsFixture() );
		} );
	} );

	it( 'names its sections in the settled order - all four units bought, so no Opening hours', async () => {
		stubAdminBoot();
		renderWithClient( <SettingsScreen /> );
		await screen.findByLabelText( 'Checkout hold (minutes)' );

		expect( screen.getAllByRole( 'heading' ).map( ( heading ) => heading.textContent ) ).toEqual( [
			'General',
			'Booking rules',
			'Emails',
			'License',
			'Danger zone',
		] );
	} );

	it( 'slots Opening hours between Booking rules and Emails when the packaging shows it', async () => {
		stubAdminBoot( { entitlements: [ 'appointments' ] } );
		renderWithClient( <SettingsScreen /> );
		await screen.findByLabelText( 'Checkout hold (minutes)' );

		expect( screen.getAllByRole( 'heading' ).map( ( heading ) => heading.textContent ) ).toEqual( [
			'General',
			'Booking rules',
			'Opening hours',
			'Emails',
			'License',
			'Danger zone',
		] );
	} );
} );

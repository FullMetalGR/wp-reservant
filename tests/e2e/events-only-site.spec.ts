import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';

/**
 * The packaging e2e: one flow on the packaging furthest from what the other two
 * specs cover. `admin-smoke` is appointments plus staff at full entitlement and `public-booking`
 * books an appointment chain, so this spec puts the site on `events` ALONE - no appointments, no
 * staff, no seat maps - and drives the one flow that packaging exists for: an owner files an
 * event with a date, and a visitor books it. It is a wiring check that the entitlement set
 * genuinely reaches both surfaces; per-feature boundary assertions live in the Jest and PHPUnit
 * suites, so no other packaging earns a browser run.
 *
 * THE LEVER is the stored slug list on the `reservant_license` option row. Entitlement resolution
 * writes the resolved slugs onto the row and `LicenseRecord::statusAt()` reads that row on every
 * request touching no network, so a WP-CLI patch of the `entitlements` key takes
 * effect on the very next page load - no restart, no mu-plugin, no resolver. The documented
 * alternative, `RESERVANT_ENTITLEMENTS`, is wrong here: it lives in `.wp-env.json`, so changing
 * it means restarting the environment, and it would re-shape every suite that shares it. The
 * `afterAll` restore writes all four slugs OUTRIGHT rather than saving and restoring whatever was
 * there: the wp-env dev site is always fully entitled, so the deterministic write means a run
 * that crashed before its restore is healed by the next run's, while a save-and-restore would
 * faithfully re-save the crashed run's leftovers.
 *
 * This runs against wp-env's :8888 dev site (Playwright's baseURL), same as the other two specs.
 * Its licence row is the afterStart activation in `.wp-env.json`; the row this spec patches is
 * that one.
 *
 * What the flow asserts, beyond the booking itself:
 * - The rail names the catalog "Events" (`AdminPage::labelFor()` - the label follows what the
 *   site sells) and carries no Staff and no Seat maps entry (`AdminPage::NAV` `owners`
 *   filtering).
 * - The create control is ONE plain "New event" button: on a one-module site the "New service"
 *   menu button collapses to its only entry and there is no menu step at all
 *   (`services/NewServiceButton.tsx`).
 * - Settings has no Opening hours section. It is owned by `appointments`
 *   (`settings/OpeningHoursSection.tsx`), and an events-only site must not see an hours editor
 *   that nothing reads (Opening hours is the one Settings section that moves with packaging).
 * - The public gate is the CATALOG: the fixture
 *   guarantees an active appointment service ("Cut") EXISTS as a row, and the widget must offer
 *   the event while not listing Cut at all. To a visitor an unentitled type does not exist.
 *
 * The admin selectors were read off the real components, the `admin-smoke` convention:
 * `services/NewServicePage.tsx` (the `#/new-event` create page, "Create event and add dates"),
 * `events/EventDetailPage.tsx` (the "%d filed, %d upcoming" header summary, refetched from
 * `GET /admin/occurrences` after a date files), `events/DatesPanel.tsx` (the date composer,
 * already open on an event with no active dates; its default "One date" mode needs only a date
 * picked - times default 09:00-10:00
 * and capacity 10), and `components/ui/DateField.tsx` (the month-grid popover the admin smoke
 * already documents). The visitor selectors come from `public/BookingFlow.tsx` and its
 * components: the event pick lands on the when step directly (the staff step skips itself when
 * no segment's service lists staff), which renders `OccurrencePicker` plus the "Number of
 * places" input, and the defaults-built event needs no approval and no payment, so the journey
 * ends on "Your booking is confirmed." exactly as `public-booking` does.
 *
 * The visitor half runs in a second, cookie-less browser context: the admin's context is logged
 * in, and a logged-in visitor is a different code path (core sends nocache headers for logged-in
 * users - the `public-booking` header says why that matters).
 */

/** Runs WP-CLI in the DEV site's container; stdout is the command's own (wp-env logs on stderr). */
function wpCli( args: string[] ): string {
	return execFileSync( 'npx', [ 'wp-env', 'run', 'cli', 'wp', ...args ], {
		encoding: 'utf8',
	} );
}

/** Writes the stored entitlement slugs on the licence row - the lever the header explains. */
function setEntitlements( slugs: string[] ): void {
	wpCli( [
		'option',
		'patch',
		'update',
		'reservant_license',
		'entitlements',
		JSON.stringify( slugs ),
		'--format=json',
	] );
}

let postId = '';

test.beforeAll( () => {
	// The plugin ships inactive on a fresh wp-env volume (the guard every suite carries).
	try {
		wpCli( [ 'plugin', 'is-active', 'reservant' ] );
	} catch {
		wpCli( [ 'plugin', 'activate', 'reservant' ] );
	}
	// The fixture is not booked through - it guarantees the appointment row whose ABSENCE from
	// the visitor catalog is the gate assertion. Seeded before the narrowing because the engine
	// is entitlement-blind either way and the order should not look load-bearing.
	wpCli( [ 'reservant', 'fixture' ] );
	// Clear any rate-limit counter a previous local iteration left ticking.
	wpCli( [ 'transient', 'delete', '--all' ] );
	setEntitlements( [ 'events' ] );
	postId = wpCli( [
		'post',
		'create',
		'--post_status=publish',
		'--post_title=Events only e2e',
		'--post_content=[reservant_booking]',
		'--porcelain',
	] ).trim();
} );

test.afterAll( () => {
	// Deterministic, not save-and-restore - the header says why.
	setEntitlements( [ 'appointments', 'events', 'staff', 'seat-maps' ] );
} );

test( 'on an events-only site the owner files an event with a date and a visitor books it', async ( { page, browser, baseURL } ) => {
	const unique = Date.now();
	const eventName = `Recital E2E ${ unique }`;
	const customerName = `Ticket Holder E2E ${ unique }`;
	const customerEmail = `ticket-e2e-${ unique }@example.com`;

	// A week out - always in the future whatever hour the suite runs, and at most one month
	// boundary away from the picker's opening month. Local getters, the admin smoke's rule: the
	// date is chosen through a month-grid picker, so caption and day number must come from one
	// clock.
	const occurrenceDate = new Date();
	occurrenceDate.setDate( occurrenceDate.getDate() + 7 );

	// --- Log in (wp-env's own default admin account) ---------------------------------------
	await page.goto( '/wp-login.php' );
	await page.fill( '#user_login', 'admin' );
	await page.fill( '#user_pass', 'password' );
	await page.click( '#wp-submit' );
	await expect( page ).toHaveURL( /wp-admin/ );

	// --- The rail wears the packaging: catalog labelled "Events", Staff and Seat maps gone --
	await page.goto( '/wp-admin/admin.php?page=reservant-services' );
	const rail = page.getByRole( 'navigation', { name: 'Reservant' } );
	await expect( rail.getByRole( 'link', { name: 'Events', exact: true } ) ).toBeVisible();
	await expect( rail.getByRole( 'link', { name: 'Staff', exact: true } ) ).toHaveCount( 0 );
	await expect( rail.getByRole( 'link', { name: 'Seat maps', exact: true } ) ).toHaveCount( 0 );

	// The one-module create control: a single plain typed button - the "New service" menu button
	// collapsed to its only entry, so there is no menu and no appointment entry.
	await expect( page.getByRole( 'button', { name: 'New event', exact: true } ) ).toBeVisible();
	await expect( page.getByRole( 'button', { name: 'New service', exact: true } ) ).toHaveCount( 0 );
	await expect( page.getByRole( 'button', { name: 'New appointment', exact: true } ) ).toHaveCount( 0 );

	// --- Settings holds no Opening hours section on this packaging -------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant-settings' );
	// The anchor first: absence only means something once the settings form has rendered.
	await expect( page.getByRole( 'heading', { name: 'General', exact: true } ) ).toBeVisible();
	await expect( page.getByRole( 'heading', { name: 'Opening hours', exact: true } ) ).toHaveCount( 0 );

	// --- Create the event on its creation page (`#/new-event`) -----------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant-services' );
	await page.getByRole( 'button', { name: 'New event', exact: true } ).click();
	await expect( page ).toHaveURL( /#\/new-event$/ );
	await expect( page.getByRole( 'heading', { name: 'New event' } ) ).toBeVisible();
	await page.getByLabel( 'Name', { exact: true } ).fill( eventName );
	await page.getByRole( 'button', { name: 'Create event and add dates' } ).click();
	// The hash moves to the saved row's real id only from the create mutation's `onSuccess`
	// (`NewServicePage.handleCreate`), where the event's own page renders - the admin smoke
	// makes the same argument for its appointment.
	await expect( page ).toHaveURL( /#\/\d+$/ );
	await expect( page.getByRole( 'heading', { name: eventName } ) ).toBeVisible();

	// --- File one date through the composer's default "One date" mode ----------------------
	// No button press first: on an event with no active dates the composer starts open - the
	// create button promised "and add dates", so the Date field is already waiting.
	await page.getByLabel( 'Date', { exact: true } ).click();
	const datePopover = page.getByRole( 'dialog', { name: 'Date' } );
	await expect( datePopover ).toBeVisible();
	const targetCaption = occurrenceDate.toLocaleDateString( 'en-US', { month: 'long', year: 'numeric' } );
	const caption = datePopover.locator( '.rv-cal__caption-label' );
	for ( let hop = 0; hop < 2 && ( await caption.innerText() ) !== targetCaption; hop += 1 ) {
		await datePopover.getByRole( 'button', { name: 'Next month' } ).click();
	}
	await expect( caption ).toHaveText( targetCaption );
	await datePopover.getByText( String( occurrenceDate.getDate() ), { exact: true } ).click();
	await expect( datePopover ).toBeHidden();
	// Times and capacity ride the composer's defaults (09:00-10:00, capacity 10).
	await page.getByRole( 'button', { name: 'Add occurrence', exact: true } ).click();
	// The header summary counts the REFETCHED occurrence rows, so this is the server confirming
	// the date was filed, not the composer echoing itself.
	await expect( page.getByText( '1 filed, 1 upcoming' ) ).toBeVisible();

	// --- The visitor half, in a fresh logged-out context ------------------------------------
	const visitor = await browser.newContext();
	const shopfront = await visitor.newPage();
	await shopfront.goto( `${ baseURL }/?p=${ postId }` );
	const flow = shopfront.locator( '.reservant-flow' );
	await expect( flow ).toBeVisible();

	// The catalog gate: the entitled event is offered, and the fixture's appointment service is
	// not listed AT ALL - not greyed, not refused, absent. The presence assertion first, so the
	// absence is judged against a catalog that has actually answered.
	const choiceNames = shopfront.locator( '.reservant-service-picker__name' );
	await expect( choiceNames.filter( { hasText: eventName } ) ).toBeVisible();
	await expect( choiceNames.filter( { hasText: /^Cut$/ } ) ).toHaveCount( 0 );

	await shopfront
		.locator( '.reservant-service-picker__choice' )
		.filter( { has: shopfront.locator( '.reservant-service-picker__name', { hasText: eventName } ) } )
		.click();
	await shopfront.getByRole( 'button', { name: 'Continue' } ).click();

	// An event lists nobody to pick, so the staff step skips itself and the when step renders
	// the occurrence list: the one date filed above, all ten places still open. Places stays at
	// its default of 1.
	await expect( flow ).toHaveAttribute( 'data-step', 'when' );
	await expect( shopfront.getByLabel( 'Number of places' ) ).toHaveValue( '1' );
	const choice = shopfront.locator( '.reservant-occurrence-picker__choice' );
	await expect( choice ).toHaveCount( 1 );
	await expect( choice.locator( '.reservant-occurrence-picker__remaining' ) ).toHaveText( '10 places left' );
	await choice.click();

	// --- Details fire the hold; review confirms it ------------------------------------------
	await expect( flow ).toHaveAttribute( 'data-step', 'details' );
	await shopfront.getByLabel( 'Name', { exact: true } ).fill( customerName );
	await shopfront.getByLabel( 'Email', { exact: true } ).fill( customerEmail );
	await shopfront.getByRole( 'button', { name: 'Continue' } ).click();

	await expect( flow ).toHaveAttribute( 'data-step', 'review' );
	await expect( shopfront.locator( '.reservant-review__service', { hasText: eventName } ) ).toBeVisible();
	// No approval and no payment on the defaults-built event, so the honest outcome is
	// CONFIRMED - the same sentence `public-booking` pins.
	await shopfront.getByRole( 'button', { name: 'Confirm booking' } ).click();
	await expect( shopfront.getByText( 'Your booking is confirmed.' ) ).toBeVisible();

	await visitor.close();
} );

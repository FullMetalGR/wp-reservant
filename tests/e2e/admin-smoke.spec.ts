import { expect, test } from '@playwright/test';

/**
 * The one Playwright smoke spec (AGENTS.md P4, final task): log in, configure a staff member and
 * a service linked to them, confirm they show up on the calendar, then book them through the
 * manual-booking drawer and confirm the booking lands. One test, serial, on purpose - this is a
 * smoke test for the whole admin SPA wired to the real REST surface, not a per-screen unit suite
 * (those already exist under `assets/src/admin/**\/__tests__`).
 *
 * Every selector below was read off the real components rather than guessed:
 * - `src/Admin/AdminPage.php` for the wp-admin menu slugs (`reservant`, `reservant-staff`,
 *   `reservant-services`, `reservant-bookings`).
 * - `assets/src/admin/screens/StaffScreen.tsx` for the staff form - `name`/`email` fields, the
 *   per-weekday "Add window" button (not "Add hours"), and the "Services performed" checklist
 *   (checkbox label = the service's own name; a service must exist before it can be checked).
 * - `assets/src/admin/screens/ServicesScreen.tsx` for the service form - it lives in a right-hand
 *   drawer (`Modal` with `variant="drawer"`, dialog name "New service") that CLOSES on a
 *   successful save; defaults already give a bookable appointment service
 *   (`type: 'appointment'`, `duration_min: 30`) once `name` is set.
 * - `assets/src/admin/components/App.tsx` for "New booking" - it lives in the SPA header, not on
 *   any one screen, and opens `ManualBookingDrawer` with no slot prefill.
 * - `assets/src/admin/screens/ManualBookingDrawer.tsx` for the drawer's own fields ("Service",
 *   "Staff", the "Available times" slot buttons grouped inside `.rv-slots` - their labels are
 *   the site's own `time_format` rendering, so this spec finds them by their group and never by
 *   their text - "Customer name"/"Customer email", and the submit button "Create booking" - the
 *   sketch's guessed "Book" does not exist).
 * - `assets/src/admin/components/ui/DateField.tsx` for the drawer's "Date" control: a BUTTON
 *   trigger (so `fill()` no longer applies) opening a react-day-picker popover (`role="dialog"`,
 *   named by the field's label), month navigation labelled "Next month", day cells carrying the
 *   bare day number. The trigger's visible text is the site's own `date_format` rendering -
 *   wp-env's fresh-install default is `F j, Y` - which is what the post-pick assertion reads.
 *
 * The service is created before the staff member (reversed from the plan's sketch) because
 * linking only happens one way in this UI: the "Services performed" checklist on the STAFF form,
 * which can only list a service that already exists. Creating staff first and the service second
 * would need a second edit round-trip to go back and check the box - functionally identical, just
 * an extra step. The flow's contract - staff-with-hours and a service ends up linked to them,
 * visible on the calendar, then bookable - holds either way.
 *
 * The drawer's date is deliberately pushed a week out rather than left on "today": the staff
 * member's weekly hours are seeded for every weekday precisely so this test's result does not
 * depend on what time of day (or which weekday) the suite happens to run.
 *
 * Permalinks: `.wp-env.json`'s `lifecycleScripts.afterStart` forces pretty permalinks
 * (`wp rewrite structure '/%postname%/'`) on this environment. WordPress's own default for a
 * fresh install is PLAIN permalinks, under which `rest_url()` returns a URL that already owns a
 * `?` (`.../index.php?rest_route=/`) rather than a plain directory URL - a shape that broke this
 * exact flow (`GET /admin/calendar` and `/admin/availability`, both query-bearing) until
 * `assets/src/admin/api/client.ts`'s `buildRequestUrl()` was fixed to merge query strings rather
 * than naively concatenate them. That fix is covered directly and exhaustively by
 * `assets/src/admin/__tests__/client.test.ts` (exact-URL assertions under both permalink modes,
 * with and without a query-bearing path) - far cheaper and more deterministic than running this
 * whole multi-step browser flow twice, once per permalink mode, would be. The lifecycle hook stays
 * for a different reason: it keeps this smoke test's environment deterministic (wp-env's own
 * default permalink structure is not part of its documented contract) rather than to hide the
 * permalink-join bug class, which jest now owns.
 */
test( 'owner can configure a staff member and service, then book them end to end', async ( { page } ) => {
	const unique = Date.now();
	const serviceName = `Trim E2E ${ unique }`;
	const staffName = `Eva E2E ${ unique }`;
	const staffEmail = `eva-e2e-${ unique }@example.com`;
	const customerName = `Walk In E2E ${ unique }`;
	const customerEmail = `walkin-e2e-${ unique }@example.com`;

	// A week out - inside every service's default 60-day horizon, and always in the future
	// regardless of when in the day (or week) this test runs. Local getters, not `toISOString()`:
	// the date is now CHOSEN through a month-grid picker, so the month caption and the day number
	// below must come from one clock, and the UTC slice could name a different day than the
	// local caption near midnight.
	const bookingDate = new Date();
	bookingDate.setDate( bookingDate.getDate() + 7 );

	// --- Log in (wp-env's own default admin account) ---------------------------------------
	await page.goto( '/wp-login.php' );
	await page.fill( '#user_login', 'admin' );
	await page.fill( '#user_pass', 'password' );
	await page.click( '#wp-submit' );
	await expect( page ).toHaveURL( /wp-admin/ );

	// --- Create a service (`reservant-services`) - defaults already make it bookable ---------
	await page.goto( '/wp-admin/admin.php?page=reservant-services' );
	await page.getByRole( 'button', { name: 'New service' } ).click();
	const serviceDrawer = page.getByRole( 'dialog', { name: 'New service' } );
	await expect( serviceDrawer ).toBeVisible();
	await serviceDrawer.getByLabel( 'Name', { exact: true } ).fill( serviceName );
	await serviceDrawer.getByRole( 'button', { name: 'Save service' } ).click();
	// The save landed, proven twice over. The drawer closes only from the save mutation's own
	// `onSuccess` (`ServicesScreen.handleSave` - a validation or server error leaves it open with
	// an error toast instead), and the list behind it re-renders solely from the invalidation
	// REFETCH of `GET /admin/services` (`useSaveService` invalidates, never inserts locally), so a
	// row carrying this run's unique name is the server's catalog answering back, not client state.
	await expect( serviceDrawer ).toBeHidden();
	await expect( page.getByRole( 'row' ).filter( { hasText: serviceName } ) ).toBeVisible();

	// --- Create a staff member with hours, linked to that service (`reservant-staff`) -------
	await page.goto( '/wp-admin/admin.php?page=reservant-staff' );
	await page.getByRole( 'button', { name: 'New staff member' } ).click();
	await page.getByLabel( 'Name', { exact: true } ).fill( staffName );
	await page.getByLabel( 'Email', { exact: true } ).fill( staffEmail );

	// One "Add window" button per weekday row (Monday..Sunday, in that order) - clicking each
	// once gives every weekday a 09:00-17:00 window (`WeeklyRulesEditor`'s own default for a
	// freshly added rule).
	const addWindowButtons = page.getByRole( 'button', { name: 'Add window' } );
	await expect( addWindowButtons ).toHaveCount( 7 );
	for ( let day = 0; day < 7; day += 1 ) {
		await addWindowButtons.nth( day ).click();
	}

	// `.first()` guards a locally re-run dev site where an earlier attempt's same-named service
	// was never cleaned up - any checkbox literally labelled with `serviceName` links the two
	// correctly, since `serviceName` itself is unique per run.
	await page.getByRole( 'checkbox', { name: serviceName } ).first().check();

	await page.getByRole( 'button', { name: 'Save staff member' } ).click();
	// The per-resource exceptions panel only renders once `selected` resolves to the saved
	// resource (`StaffScreen`'s own `null !== selected` guard) - proof the save round-tripped a
	// real id, the same way the service's "Delete service" button proved it above.
	await expect( page.getByText( 'Exceptions (this staff member)' ) ).toBeVisible();

	// --- The new staff member shows up on the calendar (`reservant`, the top-level slug) ----
	await page.goto( '/wp-admin/admin.php?page=reservant' );
	// `selectOption` throws if no option carries this label - a direct assertion that Eva is a
	// real, selectable entry in the calendar's own staff filter, not just present elsewhere.
	await page.getByLabel( 'Staff', { exact: true } ).selectOption( { label: staffName } );

	// --- Book them through the manual-booking drawer (header action, not screen-specific) ---
	await page.getByRole( 'button', { name: 'New booking' } ).click();
	const drawer = page.getByRole( 'dialog', { name: 'New booking' } );
	await expect( drawer ).toBeVisible();

	// The Date control is `DateField`: a button trigger opening a month-grid popover, so the date
	// is PICKED, not typed. The popover opens on the month of the drawer's default (the site's
	// today); a +7-day target crosses at most one month boundary, so at most two "Next month"
	// hops - bounded, and overshooting is impossible because the loop stops on the caption.
	await drawer.getByLabel( 'Date', { exact: true } ).click();
	const datePopover = drawer.getByRole( 'dialog', { name: 'Date' } );
	await expect( datePopover ).toBeVisible();
	const targetCaption = bookingDate.toLocaleDateString( 'en-US', { month: 'long', year: 'numeric' } );
	const caption = datePopover.locator( '.rv-cal__caption-label' );
	for ( let hop = 0; hop < 2 && ( await caption.innerText() ) !== targetCaption; hop += 1 ) {
		await datePopover.getByRole( 'button', { name: 'Next month' } ).click();
	}
	await expect( caption ).toHaveText( targetCaption );
	await datePopover.getByText( String( bookingDate.getDate() ), { exact: true } ).click();
	await expect( datePopover ).toBeHidden();
	// The trigger reads the pick back in the SITE's own date_format - `F j, Y` on a fresh
	// wp-env install - which is this flow's one live proof that the Settings > General option
	// crossed PHP -> bootstrap -> control rather than being hardcoded client-side.
	await expect( drawer.getByLabel( 'Date', { exact: true } ) ).toContainText(
		bookingDate.toLocaleDateString( 'en-US', { month: 'long', day: 'numeric', year: 'numeric' } )
	);

	await drawer.getByLabel( 'Service', { exact: true } ).selectOption( { label: serviceName } );
	await drawer.getByLabel( 'Staff', { exact: true } ).selectOption( { label: staffName } );

	// Slots are found by their home - the `.rv-slots` group renders nothing but slot buttons
	// (`AvailabilitySlots`) - never by their text: the labels follow the site's `time_format`
	// option, so a text pattern would pin this flow to whatever Settings > General happens to
	// hold (the old `/^\d{2}:\d{2}$/` match broke on any 12-hour site).
	const firstSlot = drawer.locator( '.rv-slots' ).getByRole( 'button' ).first();
	await expect( firstSlot ).toBeVisible();
	await firstSlot.click();

	await drawer.getByLabel( 'Customer name', { exact: true } ).fill( customerName );
	await drawer.getByLabel( 'Customer email', { exact: true } ).fill( customerEmail );
	await drawer.getByRole( 'button', { name: 'Create booking' } ).click();

	// The drawer closes only on a successful create (`ManualBookingDrawer`'s `onSuccess` calls
	// `onClose()`); a validation or server error leaves it open instead.
	await expect( drawer ).toBeHidden();

	// --- The booking appears (`reservant-bookings`), confirmed - an admin-mode booking never
	// sits in a hold state (AGENTS.md Task 6/10: "`HoldRequest::$admin` lands it straight on
	// confirmed") -------------------------------------------------------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant-bookings' );
	const bookingRow = page.getByRole( 'row' ).filter( { hasText: customerName } );
	await expect( bookingRow ).toBeVisible();
	await expect( bookingRow ).toContainText( 'Confirmed' );
} );

import { expect, test } from '@playwright/test';

/**
 * The one Playwright smoke spec: log in, configure a staff member and
 * a service linked to them, confirm they show up on the calendar, then book them through the
 * manual-booking wizard and confirm the booking lands. One test, serial, on purpose - this is a
 * smoke test for the whole admin SPA wired to the real REST surface, not a per-screen unit suite
 * (those already exist under `assets/src/admin/**\/__tests__`).
 *
 * Every selector below was read off the real components rather than guessed:
 * - `src/Admin/AdminPage.php` for the wp-admin menu slugs (`reservant`, `reservant-staff`,
 *   `reservant-services`, `reservant-bookings`).
 * - `assets/src/admin/screens/StaffScreen.tsx` for the staff form - `name`/`email` fields, the
 *   per-weekday "Add window" button (not "Add hours"), and the "Services performed" checklist
 *   (checkbox label = the service's own name; a service must exist before it can be checked).
 * - `assets/src/admin/screens/ServicesScreen.tsx` and `services/NewServiceButton.tsx` for the
 *   create entry point: one "New service" button whose only job is to open the menu of typed
 *   entries. Pressing an entry IS the type choice - no dialog opens, the hash moves to the
 *   creation page instead.
 * - `assets/src/admin/screens/services/NewServicePage.tsx` for that page, at `#/new-appointment`:
 *   the blank form for the chosen type, submitted by "Create appointment", after which the hash
 *   moves to the saved row's real id and `services/AppointmentDetailPage.tsx` renders the
 *   service's own page with its breadcrumb trail. Defaults already give a bookable
 *   appointment service (`duration_min: 30`) once `name` is set.
 * - `assets/src/admin/components/App.tsx` for "New booking" - it lives in the SPA header, not on
 *   any one screen, and opens `ManualBookingModal` with no slot prefill.
 * - `assets/src/admin/screens/ManualBookingModal.tsx` for the WIZARD the modal holds now:
 *   three steps - services, then date AND time in one panel, then customer - walked with the
 *   footer's "Continue", under a strip whose "Date & time" entry records the pick in the site's
 *   own `date_format` (wp-env's fresh-install default is `F j, Y` - what the post-pick assertion
 *   reads, and the flow's one live proof that Settings > General crossed PHP -> bootstrap ->
 *   control). The when panel renders the react-day-picker month grid INLINE, no popover: month
 *   navigation labelled "Next month", day cells carrying the bare day number, the caption in
 *   `.rv-cal__caption-label`; beside it the day's slot buttons group inside `.rv-slotgrid`
 *   sections - their labels are the site's own `time_format` rendering, so this spec finds them
 *   by their home and never by their text (the old `/^\d{2}:\d{2}$/` match broke on any 12-hour
 *   site). Then "Customer name"/"Customer email" and the submit button "Create booking" - the
 *   sketch's guessed "Book" does not exist.
 *
 * The service is created before the staff member (reversed from the plan's sketch) because
 * linking only happens one way in this UI: the "Services performed" checklist on the STAFF form,
 * which can only list a service that already exists. Creating staff first and the service second
 * would need a second edit round-trip to go back and check the box - functionally identical, just
 * an extra step. The flow's contract - staff-with-hours and a service ends up linked to them,
 * visible on the calendar, then bookable - holds either way.
 *
 * The wizard's date is deliberately pushed a week out rather than left on "today": the staff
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
	// The "New service" button opens the menu of the two typed entries; the entry chooses the
	// type and routes to the creation page. The menuitem match is deliberately NOT exact: the
	// entry's accessible name carries its blurb line after the label.
	await page.getByRole( 'button', { name: 'New service', exact: true } ).click();
	await page.getByRole( 'menuitem', { name: 'New appointment' } ).click();
	await expect( page ).toHaveURL( /#\/new-appointment$/ );
	await expect( page.getByRole( 'heading', { name: 'New appointment' } ) ).toBeVisible();
	await page.getByLabel( 'Name', { exact: true } ).fill( serviceName );
	await page.getByRole( 'button', { name: 'Create appointment' } ).click();
	// The save landed, proven twice over. The hash moves to the saved row's real id only from the
	// create mutation's own `onSuccess` (`NewServicePage.handleCreate` - a validation or server
	// error leaves the form up with an error toast instead), and the page rendering there is
	// `AppointmentDetailPage` resolving that id against the invalidation REFETCH of
	// `GET /admin/services` (`useSaveService` invalidates, never inserts locally) - so the heading
	// below is the server's catalog answering back, not client state.
	await expect( page ).toHaveURL( /#\/\d+$/ );
	await expect( page.getByRole( 'heading', { name: serviceName } ) ).toBeVisible();
	// And the catalog lists the new row once the hash routes back to it. The way back is the
	// breadcrumb's first crumb, scoped to the trail: the navigation rail carries a "Services"
	// link of its own and an unscoped name would be ambiguous between the two.
	await page
		.getByRole( 'navigation', { name: 'Breadcrumb' } )
		.getByRole( 'link', { name: 'Services' } )
		.click();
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

	// --- Book them through the manual-booking wizard (header action, not screen-specific) ---
	await page.getByRole( 'button', { name: 'New booking' } ).click();
	const dialog = page.getByRole( 'dialog', { name: 'New booking' } );
	await expect( dialog ).toBeVisible();

	// Step 1 - the chain. The wizard opens on the services step: the service is what
	// availability is computed of, so it leads.
	await dialog.getByLabel( 'Service', { exact: true } ).selectOption( { label: serviceName } );
	await dialog.getByLabel( 'Staff', { exact: true } ).selectOption( { label: staffName } );
	await dialog.getByRole( 'button', { name: 'Continue' } ).click();

	// Step 2 - the when panel: the INLINE month grid beside the day's times, so the date is
	// PICKED, not typed. The grid opens on the month of the wizard's default (the site's
	// today); a +7-day target crosses at most one month boundary, so at most two "Next month"
	// hops - bounded, and overshooting is impossible because the loop stops on the caption.
	const monthGrid = dialog.locator( '.rv-cal' );
	await expect( monthGrid ).toBeVisible();
	const targetCaption = bookingDate.toLocaleDateString( 'en-US', { month: 'long', year: 'numeric' } );
	const caption = monthGrid.locator( '.rv-cal__caption-label' );
	for ( let hop = 0; hop < 2 && ( await caption.innerText() ) !== targetCaption; hop += 1 ) {
		await monthGrid.getByRole( 'button', { name: 'Next month' } ).click();
	}
	await expect( caption ).toHaveText( targetCaption );
	await monthGrid.getByText( String( bookingDate.getDate() ), { exact: true } ).click();
	// The strip's "Date & time" entry reads the pick back in the SITE's own date_format -
	// `F j, Y` on a fresh wp-env install - which is this flow's one live proof that the
	// Settings > General option crossed PHP -> bootstrap -> control rather than being
	// hardcoded client-side.
	await expect( dialog.getByLabel( 'Date & time', { exact: true } ) ).toContainText(
		bookingDate.toLocaleDateString( 'en-US', { month: 'long', day: 'numeric', year: 'numeric' } )
	);
	// The day's slots, beside the grid. They are found by their home - the `.rv-slotgrid`
	// sections render nothing but slot buttons (`WhenStep`) - never by their text: the labels
	// follow the site's `time_format` option.
	const firstSlot = dialog.locator( '.rv-slotgrid' ).getByRole( 'button' ).first();
	await expect( firstSlot ).toBeVisible();
	await firstSlot.click();
	await dialog.getByRole( 'button', { name: 'Continue' } ).click();

	// Step 3 - the customer, over the summary of the other answers (whose Time fact now runs
	// start to end on the server's own chain geometry).
	await dialog.getByLabel( 'Customer name', { exact: true } ).fill( customerName );
	await dialog.getByLabel( 'Customer email', { exact: true } ).fill( customerEmail );
	await dialog.getByRole( 'button', { name: 'Create booking' } ).click();

	// The dialog closes only on a successful create (`ManualBookingModal`'s `onSuccess` calls
	// `onClose()`); a validation or server error leaves it open instead.
	await expect( dialog ).toBeHidden();

	// --- The booking appears (`reservant-bookings`), confirmed - an admin-mode booking never
	// sits in a hold state (`HoldRequest::$admin` lands it straight on
	// confirmed) -------------------------------------------------------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant-bookings' );
	const bookingRow = page.getByRole( 'row' ).filter( { hasText: customerName } );
	await expect( bookingRow ).toBeVisible();
	await expect( bookingRow ).toContainText( 'Confirmed' );
} );

/**
 * The seat-map wave's own walk: paint a zoned map in the grid editor, sell against it through
 * the wizard's event branch, and read the zone surcharge back off the booking. Selectors, as
 * ever, read off the real components:
 * - `assets/src/admin/screens/SeatMapsScreen.tsx` + `screens/seatmaps/*` for the editor: the
 *   fill helper's three inputs and "Fill rows", the toolbar brushes ("Seats", the zone's own
 *   name, "Erase" - a press is a pointerdown, which a Playwright click fires), the live seat
 *   count ("%d seats."), the zones panel ("Add zone", the "Modifier type" segmented control,
 *   "Percent on base"), and "Save seat map".
 * - `assets/src/admin/screens/services/fieldGroups.tsx` for the event form's "Seat map" select
 *   and the currency-labelled "Price (EUR)" field; `events/DatesPanel.tsx` for the composer
 *   that starts open on a dateless event ("Add occurrence", capacity DERIVED for a mapped
 *   event - no capacity box at all).
 * - `assets/src/admin/screens/ManualBookingModal.tsx` for the fork: the first Service select
 *   carries an Events optgroup, the when step becomes the occurrences panel (`.rv-slotgrid`
 *   buttons carrying the time span and the free count), and a chosen occurrence reveals the
 *   `SeatGrid` below - seats by their labels, the picked pair quoted by name and TOTAL on the
 *   summary. 20.00 base + 50% on the zoned A1 = 30.00, plus base A2 = 50.00 total, which is
 *   also what the bookings list and the booking dialog's item table must both read back.
 */
test( 'owner paints a zoned seat map and sells two seats through the wizard', async ( { page } ) => {
	const unique = Date.now();
	const mapName = `Hall E2E ${ unique }`;
	const zoneEventName = `Gala E2E ${ unique }`;
	const customerName = `Front Row E2E ${ unique }`;
	const customerEmail = `frontrow-e2e-${ unique }@example.com`;
	const occurrenceDate = new Date();
	occurrenceDate.setDate( occurrenceDate.getDate() + 7 );
	const targetCaption = occurrenceDate.toLocaleDateString( 'en-US', { month: 'long', year: 'numeric' } );

	// --- Log in (wp-env's own default admin account) ---------------------------------------
	await page.goto( '/wp-login.php' );
	await page.fill( '#user_login', 'admin' );
	await page.fill( '#user_pass', 'password' );
	await page.click( '#wp-submit' );
	await expect( page ).toHaveURL( /wp-admin/ );

	// --- Paint the map: fill 2x3, erase one seat, zone another -----------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant-seat-maps' );
	await page.getByRole( 'button', { name: 'New seat map' } ).click();
	await page.getByLabel( 'Name', { exact: true } ).fill( mapName );
	await page.getByLabel( 'Rows to fill' ).fill( '2' );
	await page.getByLabel( 'Seats per row' ).fill( '3' );
	await page.getByRole( 'button', { name: 'Fill rows' } ).click();
	await expect( page.getByText( '6 seats.' ) ).toBeVisible();

	// The eraser takes B3; the live count is the proof the press painted.
	await page.getByRole( 'button', { name: 'Erase', exact: true } ).click();
	await page.getByRole( 'button', { name: 'B3', exact: true } ).click();
	await expect( page.getByText( '5 seats.' ) ).toBeVisible();

	// A percent zone, painted onto A1 with its own brush; the seat wears the zone class.
	await page.getByRole( 'button', { name: 'Add zone' } ).click();
	await page.getByRole( 'group', { name: 'Modifier type' } ).getByRole( 'button', { name: 'Percent' } ).click();
	await page.getByLabel( 'Percent on base' ).fill( '50' );
	await page.getByRole( 'button', { name: 'Zone 1', exact: true } ).click();
	await page.getByRole( 'button', { name: 'A1', exact: true } ).click();
	await expect( page.getByRole( 'button', { name: 'A1', exact: true } ) ).toHaveClass( /rv-seat--zone-/ );

	await page.getByRole( 'button', { name: 'Save seat map' } ).click();
	// The first save of a new map routes to its real id - the same create-then-detail motion
	// every create form here shares.
	await expect( page ).toHaveURL( /#\/\d+$/ );

	// --- The event that sells against it: price 20.00, the map attached at creation --------
	await page.goto( '/wp-admin/admin.php?page=reservant-services' );
	await page.getByRole( 'button', { name: 'New service', exact: true } ).click();
	await page.getByRole( 'menuitem', { name: 'New event' } ).click();
	await expect( page ).toHaveURL( /#\/new-event$/ );
	await page.getByLabel( 'Name', { exact: true } ).fill( zoneEventName );
	await page.getByLabel( /^Price \(/ ).fill( '20' );
	await page.getByLabel( 'Seat map', { exact: true } ).selectOption( { label: mapName } );
	await page.getByRole( 'button', { name: 'Create event and add dates' } ).click();
	await expect( page ).toHaveURL( /#\/\d+$/ );

	// One date through the composer, which starts open on a dateless event. Times ride the
	// defaults; capacity is DERIVED from the map (5 seats), so there is no capacity box.
	await page.getByLabel( 'Date', { exact: true } ).click();
	const datePopover = page.getByRole( 'dialog', { name: 'Date' } );
	const composerCaption = datePopover.locator( '.rv-cal__caption-label' );
	for ( let hop = 0; hop < 2 && ( await composerCaption.innerText() ) !== targetCaption; hop += 1 ) {
		await datePopover.getByRole( 'button', { name: 'Next month' } ).click();
	}
	await datePopover.getByText( String( occurrenceDate.getDate() ), { exact: true } ).click();
	await expect( datePopover ).toBeHidden();
	await page.getByRole( 'button', { name: 'Add occurrence', exact: true } ).click();
	await expect( page.getByText( '1 filed, 1 upcoming' ) ).toBeVisible();

	// --- Sell A1 + A2 through the wizard's event branch ------------------------------------
	await page.goto( '/wp-admin/admin.php?page=reservant' );
	await page.getByRole( 'button', { name: 'New booking' } ).click();
	const dialog = page.getByRole( 'dialog', { name: 'New booking' } );
	await expect( dialog ).toBeVisible();

	// The fork: the event sits in the first select's Events optgroup, and choosing it
	// collapses the chain machinery.
	await dialog.getByLabel( 'Service', { exact: true } ).selectOption( { label: zoneEventName } );
	await expect( dialog.getByRole( 'button', { name: 'Add segment' } ) ).toHaveCount( 0 );
	await dialog.getByRole( 'button', { name: 'Continue' } ).click();

	// The occurrences panel: only the filed day is enabled on the calendar; its one occurrence
	// carries the span and the derived free count.
	const monthGrid = dialog.locator( '.rv-cal' );
	const wizardCaption = monthGrid.locator( '.rv-cal__caption-label' );
	for ( let hop = 0; hop < 2 && ( await wizardCaption.innerText() ) !== targetCaption; hop += 1 ) {
		await monthGrid.getByRole( 'button', { name: 'Next month' } ).click();
	}
	await monthGrid.getByText( String( occurrenceDate.getDate() ), { exact: true } ).click();
	const occurrence = dialog.locator( '.rv-slotgrid' ).getByRole( 'button' ).first();
	await expect( occurrence ).toContainText( '(5 free)' );
	await occurrence.click();

	// The seat grid the occurrence reveals: the zoned A1 plus the base A2.
	await dialog.getByRole( 'button', { name: 'A1', exact: true } ).click();
	await dialog.getByRole( 'button', { name: 'A2', exact: true } ).click();
	await dialog.getByRole( 'button', { name: 'Continue' } ).click();

	// The summary quotes the seats by name and the server-priced total: 30.00 + 20.00.
	await expect( dialog.getByText( 'A1, A2' ) ).toBeVisible();
	await expect( dialog.getByText( /50\.00/ ) ).toBeVisible();

	await dialog.getByLabel( 'Customer name', { exact: true } ).fill( customerName );
	await dialog.getByLabel( 'Customer email', { exact: true } ).fill( customerEmail );
	await dialog.getByRole( 'button', { name: 'Create booking' } ).click();
	await expect( dialog ).toBeHidden();

	// --- The booking reads the surcharge back: the list row, then the item table -----------
	await page.goto( '/wp-admin/admin.php?page=reservant-bookings' );
	const bookingRow = page.getByRole( 'row' ).filter( { hasText: customerName } );
	await expect( bookingRow ).toBeVisible();
	await expect( bookingRow ).toContainText( 'Confirmed' );
	await expect( bookingRow ).toContainText( /50\.00/ );

	// The dialog's item table names each claimed seat, the zoned one with its tier.
	await bookingRow.click();
	const bookingDialog = page.getByRole( 'dialog', { name: customerName } );
	await expect( bookingDialog ).toBeVisible();
	await expect( bookingDialog.getByText( 'A1 - Zone 1' ) ).toBeVisible();
	await expect( bookingDialog.getByText( 'A2', { exact: true } ) ).toBeVisible();
	await expect( bookingDialog.getByText( /30\.00/ ) ).toBeVisible();
} );

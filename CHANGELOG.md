# Changelog

Every released version of Reservant, newest first. Work that is finished but has not
yet been cut into a version is listed under Unreleased, at the top.

A version here is the value of the `Version:` header in `reservant.php`, which is also the number
WordPress shows on the Plugins screen. Dates are the day the version was cut.

There is no 0.5.1 and no 0.5.2. Neither was ever released; the project went from 0.5.0 to 0.5.3.

## Unreleased

* **A loading list no longer claims to be empty.** The catalog screens used to show their
  "No services yet" / "No staff yet" / "No seat maps yet" panel beside the spinner while the
  list was still on its way; the empty state now waits for the list's actual answer.
* **An opted-in purge removes the zones table too.** Zones added a fourteenth database table,
  but the uninstall handler's deliberately hand-kept list still named thirteen: deleting the
  plugin with "remove all data on uninstall" ticked would have left `reservant_seat_map_zones`
  behind. The list is back in step with the schema.
* **Seat maps are painted, not typed.** The text spec ("rows A-J, 12 per row, aisle after 6") is
  gone: a seat map's page is now a grid you paint - toggle tiles on and off, drag to sweep, and
  any shape a room takes (a centre aisle, a U, a head table) is just the tiles you leave dark.
  Seats name themselves the way theatres do, numbering straight across aisles, and any seat can
  be renamed by hand. A fill helper still builds the boring rectangle in one press. Existing maps
  convert in place, every label preserved.
* **Zones charge above the base price.** Paint named zones onto the grid - a colour, and one
  modifier each, a flat amount or a percent of the service's base - and every seat in the zone
  sells at its zone's price. The engine prices each claimed seat under the same lock that claims
  it, so the total is decided exactly once, server-side; automatic assignment now seats parties
  in the cheapest tier first, so nobody is silently charged for a better seat they never chose.
* **Customers pick their seats.** A seat-mapped event in the booking widget now shows the room:
  choosing a sitting reveals the grid, taken seats render struck out, zones wear their colours
  with a priced legend, and the running total follows the picks. A seat lost to another visitor
  mid-booking comes back as the ordinary polite conflict - the grid redraws, the dead pick is
  cleared, the sitting survives. The review step, the manage page and the emails all name the
  seats.
* **The wizard books events too.** The manual-booking wizard's service list now carries events:
  choosing one swaps the calendar step for the event's own sittings, with the same seat grid the
  widget shows (or a places count for open seating) below, and the summary quotes the seats by
  name and the exact server-priced total - the first way an owner has ever been able to take an
  event booking by phone.
* **The manual booking is a wizard now.** Three steps: build the service chain with its staff
  pins first - the service is what availability is computed of - then pick the date and the time
  together on one panel, an inline month grid beside the day's open times in Morning / Afternoon /
  Evening sections, then fill in the customer over a summary of everything already decided. The
  summary's time runs start to end, computed on the same geometry the engine books with, so the
  operator sees when the chair frees up. A strip across the top records each answer and walks
  back to any finished step.
* **Every dialog is a centred modal.** The right-hand drawers - the booking detail, the manual
  booking, the occurrence edit - now open in the middle of the screen, wide where their content
  earns it, so what they show reads as a page rather than a sidebar.
* **Every field stands at the same height, in the same face.** The date and time pickers rendered
  their values in the tables' monospace figures, and WordPress's own form styles were quietly
  holding plain inputs and selects taller than the design's height. A filter row now reads as one
  family of controls.
* **The service catalog's type strip sits beside "New service"**, sized to its labels and set
  against the right edge - the same one-row arrangement the bookings screen already uses, instead
  of a strip stretched across the width of the page.

## 0.6.0 - 2026-08-26

Sold in parts, and a catalog that holds both kinds of thing.

* **The plugin is now sold in parts.** Appointments and events are modules; staff and seat maps are
  addons on top of them. What your license covers decides which screens exist at all, so a site that
  runs only events is never shown a staff rota it cannot use.
* **Appointments and events share one catalog.** One list, one tab strip, and one "New service"
  button that opens the two choices. A site that runs only one of the two gets a plain typed
  button and no tabs.
* **An event's page is its dates.** The dates lead, the past folds away behind a count, and a whole
  run is composed in place, with every date it is about to add pencilled into that same list first.
  Creating an event lands straight in that composer - "Create event and add dates" means it.
* **An appointment has a page of its own**, in named sections, and its price is typed the way you
  write it rather than in cents.
* **Staff members and seat maps open on pages of their own too.** Every record under Set up now
  edits the same way - a full page with named sections and a save bar - instead of some in a side
  panel and some on a page.
* **The calendar and the bookings list filter by type**, and remember what you last chose. An
  event's block carries its booked-of-capacity count in its own corner, where a long name can no
  longer truncate it away.
* **Fixed:** switching screens through the side rail could briefly carry the previous screen's
  open record along, and a just-created record's page could flash "not found" before it loaded.
* **Losing a module never takes your records.** A site whose staff addon lapses keeps the people it
  created and their hours, read-only, with the reason said plainly. What it loses is the ability to
  add more.
* **Fixed:** event bookings were listed on the appointments calendar, where they could not be opened
  and showed a staff member that an event does not have.
* **Fixed:** a booking link to a service the site no longer sells dead-ended the widget with an
  error. It now returns the visitor to the service picker.
* **Fixed:** the reminder setting said "appointment" on sites that run only events.

A new admin, and dates that read the way the site is set up.

- **A whole season of dates can be added in one go.** "Add occurrence" now offers three ways to
  say when an event runs: one date, a repeat, or a list of dates you type yourself. A repeat can be
  every so many days, on chosen weekdays, monthly on the same date, or monthly on a weekday - the
  first Monday, the last Friday - and it runs either until a date you pick or for a set number of
  dates. Before anything is saved you see every date it is about to add, with any your event
  already runs on marked and left out unless you tick it back on. The whole run is saved together:
  if one date is wrong, nothing is added, so you never have to work out which half landed.
- **A repeating time keeps its hour through the clock change.** A class you set for 9pm every
  Tuesday is still at 9pm after the clocks go forward, not 8pm.
- **Months too short for a date are skipped, not moved.** A run on the 31st simply has no February
  date, and "the fifth Monday" produces nothing in the months that have four. Neither is quietly
  shifted onto a date you did not choose.
- **The admin has its own look.** It keeps the WordPress admin bar and nothing else: its own
  navigation rail, its own type, and one page that swaps screens without reloading the browser.
  Every design decision lives in one file, so the whole admin can be recoloured from a single
  place.
- **Dark mode**, off by default and chosen from the rail. There is also a "match my system"
  setting, off unless you ask for it - wp-admin has no dark mode, and one screen turning dark
  inside a light admin is a surprise rather than a feature.
- **The typefaces ship with the plugin** and are served from your own site, so the admin loads no
  fonts from anywhere else and reads the same on every machine.
- **The calendar says which dates it is showing.** The toolbar now carries the date - `23 - 29
  August 2026` for a week, `Monday, 24 August 2026` for a day. Day view previously had nothing
  anywhere on screen naming the day you were looking at.
- **Calendar entries were redrawn.** A booking is a tinted block with a solid edge in the staff
  member's colour, carrying its own title and times. Every colour the calendar can paint is
  measured against the WCAG AA contrast floor automatically, in both themes, so a palette change
  cannot quietly leave a label unreadable.
- **Dates are picked from the plugin's own calendar** rather than whatever popup the browser
  supplies. It looks the same in every browser, and it follows the site's settings instead of the
  reader's.
- **Times are picked from a list stepped at your booking interval**, so a time the schedule cannot
  hold is never offered. A time already on record that does not sit on the interval is shown as it
  stands and is not quietly moved.
- **Dates and times across the admin now follow Settings > General** - your date format, your time
  format, and the day your week starts on. Screens that used to show the reader's browser format,
  or a raw `2026-08-12 (09:00-10:00)`, now read the way the rest of the site does.
- **Editing happens in a panel that slides in over the list.** Services, staff, seat maps and
  events open their form to the right of the screen instead of pushing the list down the page, and
  closing one with unsaved changes asks before discarding them.
- **A staff member can be removed.** Deleting one asks first, and says what goes with them: their
  weekly hours and their blackout dates. Somebody who already has bookings cannot be deleted at
  all - the admin now explains that refusal where it happens, and offers to make them inactive
  instead, which is almost always what was meant.
- **An event's date, time and capacity can be corrected.** Occurrences could be added and
  cancelled but never edited, so a seminar entered an hour out had to be cancelled and retyped -
  which is not the same thing to anybody already holding a place on it. A date cannot be moved
  while people hold places on it, and capacity cannot drop below the seats already taken; each of
  those says so where the edit was attempted.
- **Rejecting and cancelling a booking ask in the plugin's own dialogs** rather than the browser's
  unstyled prompt and confirm boxes. The rejection reason is now marked optional, which the box it
  replaces had no way of saying.

Fixed:

- **An event with assigned seating could not be booked at all.** Every attempt was refused, in
  the booking widget and in the admin alike, because the plugin insisted the customer name their
  seats and gave them nowhere to do it. Seats are now picked for them - together in one row where
  the row has room, nearest the front otherwise - so a seated event sells today rather than when
  the seat picker arrives.
- **A service's type could be changed while it held bookings.** An event that had already sold
  places could be turned into an appointment, which left its dates, and everyone booked onto them,
  attached to a service that no longer had dates at all. The type is now locked, and says so,
  while any live booking stands.
- **An event's seating could be switched while it held bookings.** Adding a seat map to a booked
  event, or taking one away, left the places people had already bought pointing at seats that no
  longer meant anything. The seating control is now locked, and says so, until those bookings are
  cancelled or have passed.
- **The seat map catalog counted aisles as seats.** A 120-seat room with aisles read 130 under a
  column headed "Seats", while the booking side went on selling the correct 120. The number the
  owner reads was the wrong one.
- **The processing-gap label was invisible in dark mode** - the block was drawn and its label was
  not.
- **Edit forms had lost their spacing.** A three-character currency code stretched the full width
  of the window, and help text touched the next label.
- **The calendar scrolled the page instead of the grid**, rendered all 24 hours at full length, and
  so appeared to ignore its own "scroll to this time" behaviour.
- **An open panel put its title and close button underneath the WordPress admin bar** - the two
  things you need the moment it opens.
- **An empty day opened the calendar at 07:00** while the setting said 08:00.
- **The built-in license key is now one that can actually be typed.** The previous one was checked
  against a value whose plaintext was never written down, so no person could enter it.

## 0.5.3 - 2026-08-20

Licensing, and the zip that carries it.

- **License activation.** A key is activated on the Settings screen and bound to this site's
  domain. The site re-checks it once a day in the background.
- **Five states, five different answers.** Active; grace period; not licensed; invalid; registered
  to another domain. The states are told apart because the fix is different in each one, and the
  Settings screen says which one you are in and what to do about it.
- **A failed re-check opens a 14-day grace period and pauses nothing.** A validator that cannot be
  reached means "unknown", not "unlicensed", and a site is not turned off over somebody else's
  outage. The next successful check clears the grace period by itself.
- **What an unlicensed site loses: changes to its setup, and nothing else.** Services, staff,
  availability, events, seat maps and settings stop accepting changes. Everything else keeps
  running - customers can still search, book, pay, cancel and reschedule, and the owner can still
  approve, reject, cancel, reschedule, complete and manually book. Reads are never blocked, so the
  Settings screen where the key is entered stays reachable.
- **Deactivation** unbinds this site from the license so the seat can be used somewhere else. It
  asks for confirmation first, and bookings are unaffected either way.
- **A cancelled booking that was paid for now leaves a note on its WooCommerce order** saying the
  slot is released and that nothing has been refunded. Reservant still never issues a refund by
  itself; the note is there so the money is a decision somebody makes rather than one nobody sees.
- **`composer package` builds the distributable zip.** One command produces
  `reservant-<version>.zip`, laid out the way the "Add Plugin -> Upload Plugin" screen expects, with
  the asset bundles rebuilt and the production dependency tree installed fresh. The archive is
  re-opened and inspected before it is written; if anything is missing, no zip is produced at all.

## 0.5.0 - 2026-08-19

Payments, through WooCommerce, and only if you want them.

- **A payment seam with WooCommerce behind it.** Services can be free, pay on arrival, or pay
  online. Pay online needs a payment plugin; WooCommerce is the one that ships supported.
- **A service set to pay online mirrors to a hidden, virtual WooCommerce product.** Reservant's
  price is the source of truth, and every order line is priced from the booking, so a service
  repriced later never silently reprices a total the customer already saw.
- **One order per booking.** A held booking becomes a cart, a paid order confirms the booking, and
  a cancelled, failed or refunded order releases the slot. A partial refund deliberately releases
  nothing: that is compensation for a booking that still stands.
- **Approve first, pay after.** For a service that needs approval, no order exists until you
  approve. The booking then moves to awaiting payment, the customer is emailed a payment link, and
  the slot stays held for as long as that link is good.
- **The hold is the authority, not the cart and not the payment link.** Every door into payment
  re-checks the booking under the same locks that took it, so a cart or a link that outlived its
  hold is refused before the gateway is ever reached, and a tampered cart cannot pay for one seat
  and confirm three.
- **With no payment plugin active, pay online behaves as pay on arrival.** Bookings still complete,
  and wp-admin says plainly that nothing is currently taking money - the degrade is deliberate, but
  it is not silent.
- Internally, the four guarded booking transitions - cancel, approve, reject, expire - moved onto
  one shared implementation instead of four transcriptions of the same locking sequence.

## 0.4.0 - 2026-08-19

Everything the plugin sends by email.

- **The customer email set:** request received, confirmed, moved, cancelled, request expired, and a
  reminder before the appointment.
- **The approver email set:** a booking needs your decision, and a reminder that one is still
  waiting.
- **Calendar invitations.** Every confirmation carries an `.ics` file, and a rescheduled booking
  moves the existing entry in the guest's calendar rather than adding a second one.
- **Reminders** run on Action Scheduler, with the lead time set once in Settings. The reminder
  re-reads the booking before it goes out, so a cancelled appointment never gets one.
- **An off switch per message.** Settings lists every message Reservant can send, each with its own
  checkbox.
- **The guest's manage link now expires** 30 days after the last appointment in the booking ends,
  so a link sitting in an old mailbox stops disclosing the customer's contact details.

## 0.3.2 - 2026-08-18

The booking widget itself.

- **The customer-facing flow:** service picker, chain builder, staff picker, day strip and slot
  grid, a live countdown on the hold, and recovery when somebody else takes the slot first.
- **The guest manage view**, reached from the link in the confirmation email: see the booking,
  cancel it, or reschedule it, with no account and no login.
- **Appearance controls** on the block - accent colour, corner radius, density - plus an error
  boundary and a message for visitors with JavaScript off.
- **Fixed: zero-decimal currencies were undercharged.** Prices in currencies with no minor unit
  (JPY and similar) were formatted as though they had one.
- Internally, one module each now decides what a caller may see of a booking, who may serve a
  chain segment, how money is formatted, and how lock keys are ordered.

## 0.3.1 - 2026-08-17

The widget's plumbing, and a batch of concurrency fixes.

- **The booking widget is placeable** as the "Booking Widget" block or the `[reservant_booking]`
  shortcode, with its scripts loaded only on pages that actually use it.
- **The magic-link manage page** works under both pretty and plain permalinks.
- **Reschedule moves the whole booking or none of it.** All segments are released and re-held as
  one atomic act under the union of the old and new locks; partial success is impossible.
- **Fixed:** several writes that a held lock was supposed to protect were not actually guarded by
  it, a lock that could not be taken was treated as though it had been, and a busy lock could not
  be told apart from a booking somebody else had already moved.
- **WordPress 6.6 is now the minimum.** The bundles depend on a core script registered in 6.6; on
  older WordPress the dependency was dropped silently and the widget rendered nothing.

## 0.3.0 - 2026-08-07

The whole admin.

- **Screens:** Calendar (week and day), Bookings with a detail drawer, Services, Staff,
  Events, Seat Maps and Settings.
- **Manual booking** from the calendar, through the same hold protocol customers go through, so an
  owner cannot double-book by hand.
- **The approval queue.** A service can require approval; the request holds the slot while the
  owner decides. Approve or reject arrives by email as a signed link that opens a confirmation page
  and needs one human click - the link itself does nothing, so an email security scanner cannot
  trip it, and no wp-admin login is needed. Reminders go out at 25%, 50% and 75% of the decision
  window, and when it closes the service decides whether the slot is released or approved
  automatically.
- **Service descriptions**, editable in admin and shown to customers.
- **Uninstall honours the "purge all data on uninstall" setting**, which is off by default.
- **The demo data seeder page was removed.** Seeding is a command-line tool now, and it refuses to
  run on a production site.

## 0.2.0 - 2026-08-05

- **Custom capabilities and a `reservant_staff` role**, mapped on activation, so booking work can
  be delegated without handing out administrator access. Reservant never checks `manage_options`.
- Schema upgrades now run automatically when the plugin version changes, not only on activation.

## 0.1.1 - 2026-08-05

- A Tools page for seeding demo data without shell access. (Removed again in 0.3.0.)

## 0.1.0 - 2026-08-04

First build: the booking engine.

- **The availability engine.** Weekly rules per staff member, date overrides and blackouts, buffers
  before and after, processing gaps, lead time and booking horizon, all computed as bitmask algebra
  rather than one query per candidate start time - and correct across daylight-saving boundaries.
- **Service chains.** "Cut, then colour" is one booking made of several segments, which may use
  different staff and may declare a gap between them during which the staff member is free.
  Feasibility is solved without searching, and the whole chain is booked atomically or not at all.
- **The hold protocol.** Every write takes the slot's row locks in a fixed global order, re-checks
  availability under those locks, and rolls the whole booking back if any segment fails. Expired
  holds are free by time comparison in the query itself, so correctness never depends on a
  background job having run.
- **The schema**, complete: bookings as containers of items, occurrences, seat maps and seats,
  resource-day mutex rows, and an audit row for every status transition.
- **The public REST API** (`reservant/v1`): service lookup, availability, seat grids, holds,
  confirm, cancel, and the guest's signed manage token.

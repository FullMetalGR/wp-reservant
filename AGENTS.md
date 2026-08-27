# Reservant

A premium WordPress plugin for booking time slots - both **appointments** (haircuts, nails, beauty,
consultations) and **events/seminars** (fixed occurrences, with or without assigned seats).
Works with or without money. WooCommerce is an *optional* payment bridge, never a hard dependency.

- Slug / text domain: `reservant`
- PHP namespace: `Reservant\`
- DB tables: `{$wpdb->prefix}reservant_*`
- Options: `reservant_*` , Hooks: `reservant/*` , REST: `reservant/v1`
- Constants: `RESERVANT_VERSION`, `RESERVANT_FILE`, `RESERVANT_PATH`, `RESERVANT_URL`

---

## 1. Product decisions (settled - do not relitigate)

| Decision | Choice |
|---|---|
| Booking model | **One unified engine.** Appointment = generated slots, capacity 1. Event = fixed occurrence, capacity N or a seat grid. |
| Booking shape | **A booking is a container of one or more items.** A single haircut is a one-item booking; "cut + colour" is a multi-item chain. Capacity is consumed per *item*. |
| Chains | Segments may use **different staff** and may declare **processing gaps**. Booked atomically - all segments or none. |
| Processing gaps | **The staff member is free during the gap.** The gap blocks nothing; the next segment holds its own range. |
| Cancellation granularity | **Whole booking only.** Status lives on the container. Items have no independent lifecycle. |
| Payments | **Optional WooCommerce bridge.** Plugin activates and fully works with WC absent. |
| Approval queue | Per service: booking may require owner approval. **Approve -> emailed payment link -> paid -> confirmed.** No money moves before a human says yes. |
| Approval holds | A pending request **blocks the slot**. On timeout (default 48h) the service's `on_approval_timeout` applies: `expire` or `auto_approve`. Owner emails carry signed approve/reject links; each opens a confirm page requiring one human click before the decision executes (scanner-proof). |
| Seats | Optional per service: capacity-only, or a **seat grid the customer picks from**, painted in a visual tile editor (the original "no visual canvas editor" ruling was overruled 2026-08-27). Zones group seats and charge above the base price, flat or percent. |
| Resources | **Multiple staff, single location.** Rooms/equipment and multi-location are v2. |
| Distribution | **Premium only.** Licensing abstracted behind an interface, vendor undecided. |
| Packaging | **Four separately licensable units**, one zip. Modules: Appointments, Events. Addons: Staff, Seat maps. The key decides what lights up - see section 1.1. |
| Concurrency | **Held rows + TTL**, written under deterministically-ordered DB row locks. |
| Availability | **Quantized free/busy bitmasks** per resource-day (default 5-min grid), cached and revision-invalidated. Chain feasibility is mask algebra, not search. |
| Storage | **Custom InnoDB tables.** No CPT/postmeta for bookings or availability. |
| Time | **UTC in the DB.** Site-timezone display, optional "show in my timezone". |
| UI | **React + TypeScript + REST.** `@wordpress/scripts` build; widget via shortcode *and* block; admin SPA. All asset sources are TypeScript (strict); fallow gates JS/TS health in CI. |
| Identity | **Guest booking + signed magic link** for self-service manage/cancel/reschedule. |
| Cancellation policy | Policy engine per service; slot auto-releases. **Refunds are flagged, never automatic.** |
| Notifications | **Email + `.ics` + reminders** via Action Scheduler. |
| Payment modes | Per service: **free / pay online in full / pay on site**. |
| PHP | **8.1+**, typed, namespaced, Composer PSR-4. WP 6.6+ (the built bundles depend on the `react-jsx-runtime` core script, registered in 6.6; on older WP the dependency is silently dropped and the widget renders nothing). |
| Testing | **Unit + integration + Playwright E2E.** PHPCS (WPCS) + PHPStan >=6. |

**Non-goals for v1:** Google/Outlook calendar sync, deposits/partial payments, prepaid packages
& credits, memberships/subscriptions, SMS, recurring bookings, waitlists, multi-location,
rooms/equipment, automatic refunds, competing (non-blocking) approval requests, per-segment
cancellation, multisite network activation, reschedule of seat-mapped bookings (a re-pick with a
price delta needs a payment story - cancel and rebook is the road). Two former entries here -
"per-seat price tiers" and "visual seat-map editor" - were overruled 2026-08-27 and shipped as
zones and the grid editor.

"Recurring bookings" above means a CUSTOMER holding a standing weekly slot, and is unchanged. An
owner describing an event's season as a repeat is data entry, not a booking model: the admin
expands the rule to dates and files them as ordinary, independent occurrences
(`POST /admin/occurrences/batch`). No series id, no stored rule, nothing in the engine that knows
one date came from the same run as another - which is exactly what keeps editing or cancelling a
single date of a season the question it always was.

---

### 1.1 Packaging: modules, addons and entitlements

Reservant ships as ONE zip. Modularity is licence ENTITLEMENT, never separate builds and never
separate plugins: the whole product installs, the key decides what lights up, and a customer who
buys a second module later just gets a new key. Nothing is downloaded, nothing is activated, and
no site ever runs a different codebase from any other.

**Four sellable units.** Two MODULES, each owning a booking type, and two ADDONS, each meaningful
only inside one module:

| Slug | Kind | Requires | What it sells |
|---|---|---|---|
| `appointments` | Module | - | Services typed `appointment`: generated slots, capacity 1, chains. |
| `events` | Module | - | Services typed `event`: filed occurrences, capacity N. |
| `staff` | Addon | `appointments` | More than one staff member: their own hours, service assignment, the `reservant_staff` role. |
| `seat-maps` | Addon | `events` | Selling an occurrence against a grid of named seats instead of a capacity number; zones and both seat pickers ride this addon, never a unit of their own. |

Nine packagings exist, counting the unlicensed one. An addon without its module is not a tenth:
it is DROPPED on construction, never a fatal, because a garbled plan id must produce a smaller
working site rather than lock out an owner who has paid.

**The types.** `Licensing\Feature` is a string-backed enum with those four cases and a
`requires(): ?Feature` naming the owning module (null for the two modules); `isAddon()` is derived
from it rather than stored. `Licensing\Entitlements` is a value object wrapping a set of `Feature`
and exposing `allows( Feature ): bool`, `toSlugs()`, `fromSlugs()`, `all()` and `none()`. One
general predicate and no named ones (`hasEvents()`), because both the navigation and the route
table LOOP over data and a named predicate would force each into a `match`.

The plural in `seat-maps` and `appointments` is load bearing. A slug `event` would sit one
character from `ServiceType::Event->value` while meaning something entirely different.

**Where an entitlement set comes from.** `LicenseStatus` carries a readonly `entitlements`
property, with no default on the constructor, so every guard that already holds a status holds the
set too and no caller assembles its own. The `reservant_license` option row stores the resolved
slug list and the raw vendor identifier beside it, because `LicenseRecord::statusAt()` builds a
status in all five branches while reading no options and touching no network - the set has to be a
stored fact on the row for that promise to survive.

Resolution happens only inside `activate()` and `revalidate()`, the two methods already permitted
to reach a validator. No vendor sends module slugs for a single product, so an
`EntitlementResolver` interface sits beside `LicenseManager`, resolved and filtered through
`Providers` the same way, mapping a plan or product identifier onto a `Feature` set. A remote
resolver drops in without touching `LicenseStatus`, `AdminGuard` or a single route.

The shipped implementation is `LocalPlanResolver`, `LocalKeyLicense`'s twin, and it fakes the one
thing there is no data for: the LOOKUP. Inventing a catalogue of plan names nobody sells would be
guessing dressed as configuration, so it skips the table by reading a plan AS its own slug list -
`events,seat-maps` buys events and seat maps, the same syntax `RESERVANT_ENTITLEMENTS` takes.
`LocalKeyLicense` therefore reports a plan naming every unit this build sells, derived from
`Feature::cases()`, and hands it to the resolver like any other; it no longer decides a set itself.

**A plan this build does not recognise buys NOTHING**, and the loudness is deliberate. Granting
everything to an unknown identifier fails silently in the direction that costs the vendor money: add
a cheaper plan, forget to ship a plugin update, and every customer on it quietly receives the whole
product until somebody notices. An empty set costs those customers their catalog screens by the next
daily re-check - a support ticket within the hour, with a narrowing notice on their own settings
screen naming what went - while the floor keeps working throughout, so nobody is shut out of
bookings already taken. This is the one place entitlements do NOT follow `AdminGuard::licensed()`'s
rule that somebody else's failure must not turn a paying customer's plugin off, because an unknown
plan is not a failure: the resolver answered, and the answer was no.

`LicenseStatus` carries the raw `plan` and the `narrowed` list beside `entitlements`, both with
constructor defaults, unlike `entitlements` itself - no guard reads either, so a silent default costs
a support agent one question rather than a customer their features.

**Licence state and entitlements are two axes and must never collapse into one check.**

    $entitlements = $state->isActive() ? $stored : Entitlements::none();

Licence state gates configuration WRITES, which `AdminGuard::configureSite()` has done since P8 and
which is unchanged. Entitlements gate whether a feature EXISTS. `isActive()` is already true for
exactly `Active` and `Grace`, so `Invalid`, `Inactive` and `DomainMismatch` lock and a sixth state
cannot silently break a hand-assembled list, because there is no list. `Grace` deliberately does
not lock: the window exists because a failing re-check cannot be told apart from somebody else's
DNS outage.

A manager that THROWS grants everything, following `AdminGuard::licensed()`, which made that call in
P8 for the same reason - `status()` may not touch the network, so a throw is a fault in somebody's
filter rather than an outage. It matters more at this gate than at that one: entitlements are read
during `rest_api_init`, so falling closed on a third-party fault would unregister eight routes and
hide the screens that drive them, and the plugin would present as one that had quietly lost half its
features with nothing on any screen naming the cause. This is NOT the corrupt-row rule, which does
fall closed. A garbled slug list is a site saying badly what it bought; an exception is a site
saying nothing at all.

**The floor.** Calendar, Bookings, Settings and the licence screen are NOT features. They never
appear in a slug set, `Feature` has no fifth case for "core", and a resolver returning an empty set
must still leave all four working. Cancelling a booking already sold is the one thing that must
never break, and a thing that must never be false should not be representable as false. A
just-installed plugin therefore has Calendar, Bookings and Settings, all empty, and no catalog menu
at all until a key activates - stated on those screens by an admin notice rather than left silent.

**Two overrides, and no third.** Both are applied in ONE place, `Licensing\SiteEntitlements::current()`,
which memoizes the answer per request and is what every gate asks. The memo is dropped by
`LicenseRecord::persist()` and `LicenseRecord::clear()`, the row's only two writers, so a request
that activates or deactivates a key cannot go on quoting the licence it just replaced. Deliberately not a decorator
around `Providers::get()`: that resolver is documented as having the same shape as
`Application\Payment\Providers` so neither surprises anyone who has read the other, and handing back
a wrapper instead of the manager a site installed is exactly that surprise. The licence SCREEN still
asks `Providers::get()->status()` directly, because there the subject is the key rather than the
features.

`reservant/entitlements` runs last and wins:

    apply_filters( 'reservant/entitlements', Entitlements $default, LicenseStatus $status )

A return that is not an `Entitlements` is ignored rather than fatal. The constant
`RESERVANT_ENTITLEMENTS` holds a comma-separated slug list and grants AHEAD of licence state, so
any of the nine packagings is one `wp-config.php` line away in `wp-env` and one env var in
Playwright. Precedence is constant, then filter.

There is NO owner-facing switch for turning off a module a site is entitled to, and that refusal is
deliberate. A toggle would make every gate three-valued, roughly double the QA matrix, and buy an
owner four small things, since the catalog is one screen and its Events tab is the whole of the
clutter. `emails_off` is the house's one existing owner kill switch and it argues the same way from
the other side: it stores what is OFF, fails OPEN on a corrupt row, and touches no boundary at all,
where entitlements fail closed and gate everything. A preference and a boundary are different
things. A site that genuinely wants less uses the filter, which is code the site wrote about
itself; note that dropping `events` really does remove `POST /admin/occurrences`, so an integration
writing occurrences breaks. What replaces the toggle is memory rather than configuration: the
catalog remembers its active tab per screen in `sessionStorage`.

**The admin boundary has TWO HALVES and a reader given only the first will read the second as a
bug.** Of 22 admin routes, only eight are owned by a feature outright: events owns the three
occurrence routes, staff the three resource routes, seat maps two. Appointments owns NONE - they
live in `/admin/services` with `type=appointment`, `/admin/availability` and `/admin/bookings`, all
shared.

One of the eight is owned by VERB rather than by path: on `/admin/resources` the staff addon owns
`POST` (and the whole of `/admin/resources/{id}`), while the collection `GET` is floor. Losing a
module removes the ability to make MORE of that type, never the record of what was sold - a lapsed
site's bookings still name its staff rows, and the SPA's entitlement-or-loaded-rows rule reads
those rows exactly when the entitlement is gone, so a 404 on the listing would strand both. The
floor listing publishes nothing about packaging: a site that never bought the addon lists only the
implicit business member, and every site has that row.

1. **Registration** withholds the eight. Every registration call goes through a
   `self::route( Feature $owner, ... )` wrapper, so the owner is declared beside its path and the
   skip is written once; a path table kept in sync by hand fails OPEN on a typo. An unregistered
   route means WordPress answers its own `rest_no_route` 404, and a hidden screen over a live route
   is a rumour rather than a boundary.
2. **A controller check** refuses an unentitled type arriving in a SHARED route's body, with 403
   `feature_required`. This hole is real today: `POST /admin/services` declares no `args`, so
   `type` arrives unguarded and an appointments-only site can create an event. 403 and never 404,
   because the route genuinely exists and the owner can see it.

One new route exists, `/admin/opening-hours`, always registered and carrying NO id in its path,
which is what makes "one implicit staff member" enforceable by the route's shape rather than by
convention. It is not `/admin/resources/{id}` because that route would let a caller name any
resource.

**The public side refuses the same thing differently, and the difference is the audience.** The
public gate is the CATALOG rather than route registration: an unentitled type is simply not listed,
and every step after it becomes unreachable without a check of its own. The filter lives in
`ServicesController::index()`, NOT in `ServiceRepository::allActive()`, so the engine stays
entitlement-blind and the admin catalog goes on listing rows an owner still has to manage.

TWO public doors reach a service, not one. `GET /services/{id}` (`AvailabilityController::service()`)
is the widget's preselected-service path and never passes the catalog, so it carries the same check -
a catalog that hides a row while that route still serves it is a slower way to find the row rather
than a boundary. `POST /holds` carries a third, because a hand-written request saw neither: there the
request's own SHAPE names the type, since `HoldRequest` permits exactly one of `appointment` or
`event`, so it needs no lookup and cannot disagree with the engine. A row whose `type` this build
does not recognise is dropped with the unentitled ones, the same fall-closed rule a garbled slug list
gets.

It answers 404 `not_found`, never `feature_required`. To a customer an unlicensed event and a
deleted one are the same fact; what the site bought is not their business, and a `feature_required`
in a public payload publishes the vendor's packaging to anyone who curls the endpoint. Of ten
public routes seat maps owns one, `GET /occurrences/{id}/seats`, which is gated at registration
because seat maps owns it outright.

Nothing about packaging reaches the visitor bundle: `window.reservantWidget` keeps its six keys.
Everything the widget needs falls out of the catalog it already fetches, and an entitlement list in
page source publishes what the site bought to every visitor and every scraper. The block EDITOR
bundle is the opposite case and may read entitlements freely, because it ships to wp-admin and
never to a visitor. The block TYPE is registered on every site regardless of entitlement:
unregistering one that already sits in post content turns every page carrying it into an editor
error and renders nothing on the front end. A licence lapse must not vandalise a customer's pages.

**What a lapse costs.** A lapsed or unentitled module STOPS NEW SALES; it does not unwind old ones.
Existing bookings stay honoured, visible and cancellable, and ticket holders keep the magic link,
cancel, and reschedule to another occurrence of the same event - a reschedule buys no new capacity
and moving a customer is not a configuration write. But a site taking fresh ticket money for a
module it no longer pays for is the product running unlicensed, and the sale would land in a
catalog whose screens are hidden and whose routes are gated, where nobody could manage it. The
magic-link manage page needs no check of its own: `ManageRoute` never looks the booking up and
answers 200 unconditionally, with the REST guard as the only verifier.

**What each surface does about it.** One `Feature` map, read by two surfaces, but they do different
things with it.

- The catalog menu label follows the licence: "Appointments" alone, "Events" alone, "Services" for
  both. Label only - the table stays `services`, the enum stays `ServiceType`, the route stays
  `/services`.
- `AdminPage::navigation()` already filters `NAV` by capability; entitlements join that same loop.
  The SPA gets a top-level `entitlements: string[]` in its boot config, deliberately NOT inside
  `LicensePayload`, because `license` is null for a staff-only viewer who still needs a correct
  rail and has no business seeing licence diagnostics.
- A control whose choices collapse to one value hides itself, and the rule reads the ENTITLEMENT or
  the rows actually loaded, never the loaded rows alone. The entitlement half keeps the type
  control visible on a brand new two-module site with no events filed, which is exactly when an
  owner is hunting for the events half; the rows half brings it back on a site that has LOST an
  entitlement while still holding rows of that type.
- An occurrence block on the calendar routes to its event's detail page, EXCEPT where the events
  entitlement is absent, when it is drawn but inert. Hiding it is how an owner double-books a room
  that already has eighteen people coming; linking it is a link to a page that no longer exists.
- Settings holds NOTHING a `Feature` owns, because it holds site facts and booking-lifecycle
  policy and both are floor. A proposed setting that would be module-owned is describing that
  module's behaviour, which is the service record's job. Settings therefore never empties on any
  packaging.
- Settings > Opening hours is the one section that moves rather than hides. It is owned by
  `appointments`, hides when that module is unentitled, and RELOCATES to the Staff screen when the
  staff addon is bought, because its content has become that screen's. It is not a section that
  appears when a feature is absent, and writing it that way would show an events-only site an hours
  editor that nothing reads.

**Appointments without the staff addon** run on one implicit staff member representing the
business: an ordinary `reservant_resources` row written by `Migrations::run()` on EVERY site,
entitled or not, so the engine stays entitlement-blind, with its id in
`reservant_implicit_resource_id`. Named from the site name, never rendered while the addon is off,
and its hours are ordinary availability rules edited through Settings > Opening hours. Buying the
addon turns that row into an ordinary, editable, renameable staff member keeping its rules and its
bookings. One rule covers the notification templates, needing no entitlement check at render time:
a template NAMES the staff member when the booking's resource is not the site's implicit one. On a
lapse the engine keeps selling across all three staff, because the addon buys MANAGEMENT of
multiplicity rather than the multiplicity itself.

**Existing installs are grandfathered into all four features**, written by a migration in
`Plugin::boot()`'s existing version-gated block onto any licence row that already exists. The
grant is TEMPORARY and the spec says so out loud because "grandfathered" reads as forever: a
successful resolve overwrites the stored set, so a grandfathered site that later buys a narrower
plan downgrades within 24 hours. The migration's job is to remove the absent case rather than
branch on it, so the corrupt-falls-closed rule needs no permanent exception for a one-time
situation. Grandfathering is not data-driven: the implicit resource row makes "uses staff" true
everywhere.

When a resolve writes a set SMALLER than the stored one, that fact is recorded on the licence row
and the floor screens name which features went and why, following the unlicensed notice and
`Admin\PaymentNotice`. Without it the temporary grant reaches an owner as a screen that quietly
changed shape overnight.

`LicenseRecord::narrowingAgainst()` has three cases and the middle one is load bearing. A resolve
that TAKES something away records what it took. A resolve that gives something back CLEARS the
record, because a notice naming features the site has again is worse than no notice. A resolve that
changes nothing KEEPS whatever is recorded - without that the daily job erases the notice within 24
hours, long before an owner who logs in on Monday could see what changed on Saturday. There is no
fourth case for dismissal: the record describes the licence, not the reader, and a screen that wants
to stop showing it is describing a preference it owns itself.

The record is a plain slug list and NOT an `Entitlements`, because what a plan takes away is very
often an addon whose module stayed - and `Entitlements` would drop a lone `staff` as an orphan,
naming nothing at all in the case an owner most needs named. A corrupt stored value is filtered to
slugs this build knows rather than coerced through the value object, which keeps arbitrary strings
off an admin screen without losing that same case.

---

## 2. The one invariant that matters

**Capacity is never exceeded, a booking is atomic across all its items, and availability shown
in the UI is never trusted.**

### 2.1 What "blocking" means

One predicate, used by *every* availability read and every re-validation:

```
is_blocking(item) :=
     booking.status = 'confirmed'
  OR (booking.status IN ('pending','awaiting_approval','awaiting_payment')
      AND booking.hold_expires_at > UTC_NOW())
```

Expired holds are free **by time comparison, in the query**. Correctness must never depend on the
sweeper job having run - the sweeper only tidies rows and fires notifications.

### 2.2 Write protocol

```
-- before the transaction: ensure every mutex row exists
INSERT IGNORE INTO reservant_resource_days (resource_id, day_utc) VALUES ...   -- per appointment item
-- (event items use the occurrence row itself as the mutex)

BEGIN
  -- 1. LOCK, IN A DETERMINISTIC GLOBAL ORDER  <- deadlock protection, not optional
  --    sort every key as ('resource_day', resource_id, day_utc) / ('occurrence', occurrence_id)
  --    ascending, then SELECT ... FOR UPDATE each in turn.

  -- 2. reap expired holds touching these keys (keeps DB constraints honest)
  UPDATE bookings SET status='expired' ... WHERE status IN (held) AND hold_expires_at <= UTC_NOW()
  UPDATE booking_items SET seat_claim = NULL WHERE booking_id IN (...)

  -- 3. RE-VALIDATE every item under the lock, ignoring what the client believed
  --    appointment : range-overlap query against blocking items on that resource/day
  --    event (open): booked_seats + requested <= capacity
  --    event (grid): each requested seat_id has no blocking claim on that occurrence

  -- 4. INSERT booking + all items, or none
  --    status   = 'awaiting_approval' if the service requires approval, else 'pending'
  --    hold_ttl = approval_hold_hours (default 48) or checkout_hold_minutes (default 15)
COMMIT
```

Rules that are not optional:

- **Lock ordering.** A chain locks several resource-days; two chains booking the same pair in
  opposite order will deadlock. Always sort keys before locking. Test this with parallel chains.
- **Appointments contend on overlapping ranges**, not equal start times - a 10:00-10:45 booking
  blocks a 10:30 start. A unique index on `start_utc` is *wrong* here.
- **Buffers are part of the range.** Overlap is checked against
  `start_utc - buffer_before` ... `end_utc + buffer_after`.
- **Processing gaps are not part of the range.** A segment with processing time occupies
  `start_utc ... start_utc + service_time`; the gap that follows blocks nothing. The next segment
  begins at `start_utc + service_time + processing_time` and holds its own range.
- **Seats:** the occurrence row lock is the primary mechanism. As a hard backstop, a unique index
  on `(occurrence_id, seat_claim)` with `seat_claim` NULLable - set to the seat id while blocking,
  NULLed on release/expiry/cancellation (MySQL permits many NULLs in a unique index).
- **Atomicity.** If any item fails re-validation, the whole transaction rolls back and the API
  returns `409` naming the failing segment. Never partially book a chain.
- The availability endpoint is advisory. It may return a slot that is gone 200ms later. The hold
  endpoint is the only authority, and `409 Conflict` is a normal, expected response.

The block above is the HOLD (insert) shape. The four guarded **state transitions** - cancel,
approve, reject, expire - run the same protocol with a compare-and-set in place of the insert, and
share one implementation in `Application\GuardedWrite`: mutex rows outside the transaction, lock in
sorted order, re-read under the mutex, guard, compare-and-set on the status read there, release seat
claims where the target status frees them, bump `rev`, audit, commit, and only then fire the hook.
A new transition of that shape goes through it rather than transcribing the sequence again;
`HoldBooking` (insert plus nested reap) and `RescheduleBooking` (delete-then-insert behind a key-set
guard) are different acts and stay outside it.

This protocol gets tests before it gets a UI. Concurrency tests - parallel holds on one slot,
parallel chains in opposing lock order, parallel claims on one seat - are mandatory and may not
be skipped in CI.

### 2.3 Status machine (on the booking container)

```
                      +- free / pay-on-site --------------> confirmed
request -+- no approval -> pending -+
         |                         +- pay online -> (WC order paid) -> confirmed
         |
         +- approval -> awaiting_approval -+- approve, free/onsite ---> confirmed
                                          +- approve, paid -> awaiting_payment
                                          |                    +- paid -> confirmed
                                          +- reject ---------------> rejected

confirmed -> completed | no_show | cancelled
any held state, TTL elapsed -> expired
```

Three hold classes, each with its own TTL, all writing `hold_expires_at`:
`pending` = checkout (default 15 min) , `awaiting_approval` = owner decision (default 48 h) ,
`awaiting_payment` = payment link validity (default 24 h).

Transitions go through `Application/`, never a raw repository update, and every one writes an
audit row. A chain requiring approval on *any* segment requires approval as a whole.

On approval timeout the service's `on_approval_timeout` decides: `expire` (release the slot) or
`auto_approve` (proceed as if the owner said yes). Owners get a nag at 25/50/75% of the window,
and every approval email carries signed approve/reject URLs; each opens a confirm page requiring
one human click before the decision executes (scanner-proof - the link itself is inert, so an
email security scanner that GETs every link in the message never trips it), so the decision never
requires a wp-admin login.

### 2.4 How availability is computed

**Never query per candidate start time.** For a window `[from, to]`:

1. Quantize to `granularity_min` (default 5; a day is 288 bits).
2. Build the bitmasks per `(resource, day)`: an **open** mask (availability rules minus exceptions)
   and a **not-booked** mask (everything minus blocking items, section 2.1). They stay separate because
   they constrain different spans - see the buffer note in step 4. **One** range query for the
   whole window across all resources - not one per slot, not one per resource-day.
3. "Resource *r* can start a *d*-minute segment at slot *s*" = `runs(mask, n)` with
   `n = ceil(d / granularity)`, computed by shift-and (`f &= f >> 1`, log2n times), never by
   looping over slots - applied to both masks per step 2: the segment start is valid iff
   `runs(busyfree_r, bb+d+ba)` holds at `s - bb` AND `runs(open_r, d)` holds at `s`.
4. **Chain segments never overlap in time, so the staff choice for one segment does not constrain
   another.** Feasibility therefore decomposes - no backtracking, no search:

   ```
   feasible(t) = INTERSECT over segments i of  shift( UNION over eligible staff r of startmask(r, i), -offset_i )
   offset_i = sum (duration + processing) of all preceding segments
   (buffers shape each segment's staff occupancy - [start - buf_before, start + duration + buf_after) - not the customer timeline;
    buffers contend with other bookings only - they may extend outside opening hours, so the
    open mask constrains [start, start + duration) while the not-booked mask constrains the wider
    block range, which is exactly what section 2.2 re-validates under lock)
   ```

   The optional "same staff for the whole chain" preference is the same expression with the union
   moved outside the intersection. Both are linear.
5. **Availability math and staff assignment are separate steps.** Concrete staff are chosen only
   at hold time (customer pick, else least-loaded), then re-validated under lock per section 2.2.
6. Masks cache per `(resource, day)`, keyed on `reservant_resource_days.rev`, which is bumped
   inside the write transaction. The cache is an optimisation only: a cold cache must produce
   byte-identical results, and tests run both ways.

---

## 3. Layout

```
reservant/
+-- reservant.php              # header, guards (PHP/WP version), bootstrap only
+-- uninstall.php              # honors reservant_settings['purge_on_uninstall'] (default: keep)
+-- composer.json  package.json
+-- src/
|   +-- Plugin.php             # container + hook registration, nothing else
|   +-- Domain/                # PURE PHP. No WP functions, no $wpdb, no globals.
|   |   +-- Availability/      # SlotGenerator, AvailabilityRule, Exceptions, Buffers
|   |   +-- Chain/             # ChainResolver - segment->staff assignment search
|   |   +-- Booking/           # Booking, BookingItem, BookingRequest, CancellationPolicy
|   |   +-- Seating/           # SeatMap, SeatGrid, SeatSelection
|   |   +-- Money/             # Money (integer minor units), Currency
|   |   +-- Enum/              # BookingStatus, ServiceType, PaymentMode, HoldClass
|   +-- Application/           # use cases: HoldBooking, ConfirmBooking, ApproveBooking,
|   |                          #   RejectBooking, CancelBooking, RescheduleBooking, ExpireHolds
|   |                          #   GuardedWrite: the shared section-2.2 state transition
|   |   +-- Payment/           # PaymentProvider seam, NullPaymentProvider, Providers (resolution)
|   +-- Infrastructure/
|   |   +-- Db/                # Repositories, Schema, Migrations, LockManager, TransactionRunner
|   |   +-- Scheduler/         # Action Scheduler wrapper
|   +-- Rest/                  # controllers: sanitize in, permission checks, DTO out
|   +-- Admin/                 # menus, settings, SPA mount, approval inbox
|   +-- Frontend/              # shortcode, block registration, template loader
|   +-- Notifications/         # mailers, templates, IcsBuilder
|   +-- Integrations/
|   |   +-- WooCommerce/       # the ONLY place WC symbols may appear
|   +-- Licensing/             # LicenseManager seam + Providers (resolution, filterable),
|                              #   LicenseState/LicenseStatus, LicenseRecord (the
|                              #   reservant_license row + grace arithmetic), SiteDomain
|                              #   (the binding), LocalKeyLicense (stub validator)
+-- assets/src/{booking,admin}/  # React
+-- templates/                 # overridable via theme: yourtheme/reservant/*.php
+-- languages/  tests/{Unit,Integration,e2e}  bin/
```

`Domain/` is pure so the availability, chain and policy engines run in millisecond unit tests with
no WordPress bootstrap. Keep it that way - a single `get_option()` in there and it's over.

---

## 4. Schema

All datetimes are `DATETIME` in **UTC**. All money is **integer minor units** (`price_minor`) plus
a 3-letter currency. No floats, ever.

| Table | Purpose / key columns |
|---|---|
| `reservant_services` | `type` (appointment\|event), `duration_min`, `processing_time_min`, `buffer_before/after`, `capacity`, `seat_map_id` (NULL = capacity-only; frozen while bookings block the service - see section 5), `price_minor`, `currency`, `payment_mode` (free\|online\|onsite), `requires_approval`, `approval_hold_hours`, `on_approval_timeout` (expire\|auto_approve), `cancel_window_hours`, `reschedule_window_hours`, `lead_time_min`, `horizon_days`, `wc_product_id` |
| `reservant_resources` | staff. `wp_user_id` (nullable), `name`, `email`, `status` |
| `reservant_service_resource` | which staff perform which service |
| `reservant_availability_rules` | recurring weekly windows per resource: `weekday`, `start_time`, `end_time`, `valid_from/to` |
| `reservant_availability_exceptions` | date overrides / blackouts; `resource_id` NULL = business-wide |
| `reservant_occurrences` | events only: `service_id`, `start_utc`, `end_utc`, `capacity`, `booked_seats`, `status` |
| `reservant_seat_maps` | `name`, `grid_rows`, `grid_cols` (the editor's canvas; tiles address 0-based coordinates inside it) |
| `reservant_seat_map_zones` | `seat_map_id`, `name`, `palette_slot` (0-7, cosmetic), `kind` (flat\|percent), `amount` (minor units, or integer percent of the service base) |
| `reservant_seats` | `seat_map_id`, `seat_label` (VARCHAR 32), `named` (1 = admin override pinned to the tile), `sort_row`, `sort_col`, `zone_id` (NULL = base price). Only seats are rows - an aisle or a blocked cell is an ABSENT tile; `Migrations::convertSeatMapSpecs()` converted the text-spec era in place, labels preserved (numeric-row labels survive as overrides) |
| `reservant_resource_days` | mutex rows: PK `(resource_id, day_utc)`, plus `rev` (bumped in-transaction on any write touching that resource-day - the free/busy mask cache key). |
| `reservant_bookings` | **container.** `uuid`, `status`, `hold_expires_at`, `hold_class`, customer fields, `total_minor`, `currency`, `payment_mode`, `requires_approval`, `approved_at`, `approved_by`, `rejection_reason`, `wc_order_id`, `manage_token_hash`, timestamps |
| `reservant_booking_items` | **the unit that consumes capacity.** `booking_id`, `sort`, `service_id`, `resource_id`, `occurrence_id`, `start_utc`, `end_utc`, `block_start_utc`, `block_end_utc` (denormalized staff-occupied range incl. buffers - immune to later service edits), `processing_ends_utc`, `seats`, `seat_claim` (NULLable), `price_minor` |
| `reservant_booking_meta` | custom intake fields |
| `reservant_audit_log` | every status transition: `booking_id`, `actor`, `action`, `payload_json` |

Required indexes:
`booking_items(resource_id, block_start_utc, block_end_utc)` , `booking_items(booking_id)` ,
`booking_items(occurrence_id)` , **unique** `booking_items(occurrence_id, seat_claim)` ,
`bookings(status, hold_expires_at)` , **unique** `bookings(uuid)` ,
`occurrences(service_id, start_utc)`.

Items carry no status - they inherit the container's. Availability joins items to their booking
and applies `is_blocking()` (section 2.1). That join is on the hot path: index it and check the query
plan, don't assume. Grid-seat bookings create ONE item per claimed seat (seats=1, seat_claim=seat
id, price_minor = service base + the seat's zone surcharge, resolved UNDER the occurrence lock -
percent rounds half up on the surcharge; the booking total is re-summed off the final items in the
same transaction); open-capacity event bookings are a single item with seats=N. Callers that name
no seats get the house assignment (`SeatAssignment::choose()`): cheapest tier first, adjacency
preferred within the tier - nobody is silently charged a surcharge a cheaper free seat would have
avoided.

Migrations are versioned and run through `Infrastructure/Db/Migrations` on activation and on
`RESERVANT_VERSION` change. `dbDelta` for creates; explicit SQL for data migrations.

---

## 5. REST API (`/wp-json/reservant/v1`)

| Route | Notes |
|---|---|
| `GET /services`, `GET /services/{id}` | public |
| `GET /availability` | the query string describes the **whole chain**: `items` (a JSON list of `{service_id, resource_id\|null}`), `from`, `to`, optional `same_staff` and `tz`. Appointments answer the start times for which a complete valid chain exists; an EVENT service answers its occurrences with remaining places instead. Advisory either way. |
| `GET /occurrences/{id}/seats` | the one route both seat pickers draw: `grid` {rows, cols}, `zones` with prices RESOLVED against this occurrence's service (`surcharge_minor`, `price_minor`), `seats` as {id, row, col, label, zone_id}, and `claimed` - the seat ids currently blocking |
| `POST /holds` | takes `items[]` (with optional `seat_ids`), creates the container + items under lock. Returns the booking (`uuid`, `status`, `hold_expires_at`, items) plus `manage_token` - the guest's only credential, shown exactly once, in a `no-store` response - and, for a hold that cannot be confirmed until it is paid, `checkout_url`: the section 6 entry link, built from that same once-shown token because this is the only moment it exists. `409` names the failing segment. **Rate-limited.** |
| `DELETE /holds/{uuid}` | releases immediately; requires `token` |
| `POST /bookings/{uuid}/confirm` | free / pay-on-site path; `token` or `reservant_manage_bookings` |
| `GET /bookings/{uuid}` | guest self-service read, requires `token` (or `reservant_manage_bookings`) |
| `POST /bookings/{uuid}/cancel` , `/reschedule` | policy-checked. Reschedule moves **all** segments as one atomic release + re-hold; partial success is impossible. |
| `GET /admin/bookings` | search/list; `reservant_manage_bookings` |
| `POST /admin/bookings` | the owner's manual booking - lands on `confirmed` directly, never a hold; `reservant_manage_bookings` |
| `GET /admin/bookings/{uuid}` | detail plus the audit trail; `reservant_manage_bookings` |
| `POST /admin/bookings/{uuid}/approve` , `/reject` | `reservant_approve_bookings` alone is enough - a staff member without `reservant_manage_bookings` is scoped to bookings with an item on their own resource. Approve lands the booking on `confirmed` for a free/onsite service - and for an `online` one with no provider able to take money (the section 6 degrade). An `online` service with a live provider lands on `awaiting_payment` instead: the WC order is created after the transition commits, the customer is emailed the payment link, and the slot stays held for `payment_ttl_hours`, after which the ordinary hold sweeper reclaims it |
| `POST /admin/bookings/{uuid}/cancel` , `/no_show` , `/complete` | manager overrides; `reservant_manage_bookings` |
| `GET /admin/calendar` | the week/day grid; `reservant_manage_bookings` or `reservant_view_own_calendar` |

**What a caller may see of a booking is `Rest\BookingPayload`'s to decide, on every surface.** It is
a whitelist: each field that reaches the wire is named there, so a column added to
`reservant_bookings` is invisible until someone classifies it, and `BookingPayloadTest` reads the
live schema and fails on an unclassified one rather than waiting for it to leak. Customer contact
details (`customer_email`, `customer_phone`) require `reservant_manage_bookings` - approving a
booking or viewing a calendar does not qualify - and a guest holding a signed manage token receives
them because the booking is their own. `id` and `manage_token_hash` reach nobody.
| `GET /admin/availability` | chain feasibility for the manual-booking wizard, same request shape as the public `GET /availability`; `reservant_manage_bookings` or `reservant_view_own_calendar` |
| `GET\|POST /admin/services`, `GET\|PUT\|DELETE /admin/services/{id}` | service catalog CRUD; `reservant_manage_settings` throughout, except the collection `GET`, which also answers `reservant_manage_bookings` (the manual-booking wizard reads the catalog). `PUT` refuses a CHANGE of `seat_map_id` - map added, removed, or swapped - with 409 `seating_locked` while any booking currently blocks the service (the section 2.1 predicate, so cancelled and expired bookings free it again): an event uses a seat map or plain capacity, never both, and it cannot switch once booked. Re-sending the unchanged value is not a switch and always passes - the admin editor re-sends every field on save. A CHANGE of `type` is refused the same way with 409 `type_locked`, on the same predicate: turning a booked event into an appointment strands its occurrences and every item claiming a place on them, and the reverse strands items holding a resource on a service that no longer generates slots. Both `GET`s carry a computed `has_active_bookings` per service. |
| `GET\|POST /admin/resources`, `GET\|PUT\|DELETE /admin/resources/{id}` | staff CRUD - identity, linked WP user, services performed, weekly rules; `reservant_manage_settings` throughout, except the collection `GET`, which also answers `reservant_manage_bookings` |
| `POST\|DELETE /admin/resources/{id}/exceptions` | one resource's own blackout dates; `reservant_manage_settings` |
| `GET\|POST\|DELETE /admin/exceptions` | business-wide blackout dates (`GET` also lists a single resource's own, via `resource_id`); `reservant_manage_settings` |
| `GET\|POST /admin/occurrences`, `PUT\|DELETE /admin/occurrences/{id}` | event occurrences; `reservant_manage_settings` |
| `POST /admin/occurrences/batch` | one run of occurrences, all or nothing in a single transaction; `reservant_manage_settings`. Takes `service_id`, one shared `capacity`, and `occurrences` - a list of up to 200 explicit `{start_utc, end_utc}` pairs. The route knows nothing about recurrence: the admin's repeat rules are expanded to dates on the CLIENT (`occurrenceRule.ts`), so the rows land independent and indistinguishable from ones created one at a time. Per entry it applies exactly `POST /admin/occurrences`'s rules, duplicates included, which are accepted here as they are there |
| `GET\|POST /admin/seat-maps`, `GET\|PUT\|DELETE /admin/seat-maps/{id}` | the grid editor's CRUD; `reservant_manage_settings`. The body is a structured layout - `grid` {rows, cols}, `zones` [{name, palette_slot, kind, amount}], `seats` [{row, col, name?, zone?}] with `zone` indexing the payload's zone list - validated by `SeatMapLayout` (26x40 cap, unique labels, modifier ranges). A PUT that replaces the layout re-derives capacity for every occurrence of every service pointing at the map, inside the save transaction; a name-only PUT renames without touching the grid. The 409 `referenced` claim lock is unchanged |
| `GET\|PUT /admin/settings` | plugin settings; `reservant_manage_settings` |
| `GET\|POST\|DELETE /admin/license` | the site's license: read the status, activate a key, deactivate. `reservant_manage_settings`, and deliberately NOT the license gate below - this is the way back. `POST` takes `key`; all three answer the same payload (`Rest\Admin\LicensePayload`): `state`, `active`, `masked_key`, `domain`, `last_checked_at`, `grace_ends_at`. The plaintext key never crosses the wire in either direction of a response |

**License enforcement.** An unlicensed site (`Licensing\LicenseStatus::isActive()` false - so
`inactive`, `invalid` or `domain_mismatch`; `grace` counts as licensed) loses **configuration
writes and nothing else**.

FROZEN: creating, editing and deleting services, staff/resources, availability rules and blackout
exceptions, occurrences, seat maps, and settings. Every one of those verbs is on
`Rest\Admin\AdminGuard::configureSite()` - the `reservant_manage_settings` capability plus an
active license - and the refusal is a `403` whose code is `reservant_license_required`, whose
message is `license_required`, and whose `data.state` and `data.detail` name which of the three
situations it is and where to fix it.

NEVER FROZEN, under any circumstance:

- **Every public and guest route.** Search availability, hold, confirm, pay, cancel, reschedule. A
  billing lapse at the salon must never turn away the salon's customers.
- **The entire admin booking lifecycle** - approve, reject, cancel, reschedule, manual booking,
  no-show, complete. This one is not a convenience: `awaiting_approval` bookings sit on a TTL and
  `ExpireHolds` reclaims them, so a frozen approval queue would let held bookings expire on their
  own and turn away paying customers because of an unpaid invoice, silently, while the owner
  watched. That is strictly worse than an unlicensed site being unable to edit its service list.
- **Every READ.** The owner still sees their calendar, their bookings, their catalog and their
  settings. `GET /admin/settings` in particular shares its permission callback with the settings
  WRITE, and gating it would lock a lapsed owner out of the very screen where they enter their key.
- **The license routes themselves.**

The admin SPA gets the current status in its bootstrap (`window.reservantAdmin.license`) in the
same shape `GET /admin/license` answers with, so a configuration screen can render itself read-only
without a round trip first. It is `null` for a caller without `reservant_manage_settings`.

Auth: `X-WP-Nonce` for logged-in/admin; for guests a **signed manage token** - random secret in the
email link, only its hash stored (`manage_token_hash`), compared with `hash_equals()`. The token
expires 30 days after the LAST segment ends, filterable via `reservant/manage_token_days_after`
(zero switches expiry off). It has no stored expiry of its own, so the lifetime is derived from the
booking in `Routes::guard()` - the single verifier - and an expired link is refused in the same
shape as a wrong one, adding no way to tell the two apart. What the expiry protects is the contact
details on `GET /bookings/{uuid}`: the lifecycle routes are already self-limiting, since a finished
booking cannot be cancelled or rescheduled, but a link that lives in a mailbox forever would
otherwise disclose the customer's email and phone to whoever holds that mailbox years later.

The plaintext secret exists only inside `HoldBooking::execute()`, so exactly two moments can put it
in an email and both do: the `held` hook (grafted onto the snapshot BEFORE the action fires - it
used to be grafted after, so no listener could ever see it) and `ConfirmBooking`, which echoes back
the token the guest just presented after re-verifying it against that booking's own hash.
`BookingSnapshot::toArray()` refuses to emit it in either case.

Sanitize at the REST boundary, escape at output, `$wpdb->prepare()` always. Domain objects never
see `$_POST`. Every route declares a real `permission_callback` - `__return_true` is only
acceptable on genuinely public reads.

---

## 6. WooCommerce bridge

**No WC class, function, or constant may be referenced outside `src/Integrations/WooCommerce/`.**
That namespace only loads when `class_exists( 'WooCommerce' )`, and that call itself appears in
exactly one place: `Application\Payment\Providers`, which decides who takes the money. Everything
else - use cases, REST controllers, the admin - talks to the six methods of
`Application\Payment\PaymentProvider` (`isAvailable`, `syncService`, `createOrder`, `paymentUrl`,
`checkoutUrl`, `flagOrder`) and never learns whose order it holds. The resolved provider is filterable at
`reservant/payment_provider`, which is how a site supplies its own gateway - and how the test suite
reaches the WC-absent path on a machine where WooCommerce is installed.

**Absence is a supported configuration, not an error.** `NullPaymentProvider` answers every method
instead of throwing: `ConfirmBooking` stops refusing `online_payment_required`, `ApproveBooking`
keeps landing approvals on `confirmed` rather than stranding them in a state nothing could ever
pay for, and an `online` service behaves as `onsite` - the booking completes and the owner takes
the money in person. Silent to the guest, loud to the owner: `Admin\PaymentNotice` warns in
wp-admin whenever active `online` services exist and no provider does, because from the outside the
degrade is indistinguishable from bookings that simply stopped being paid for.

- **The service mirror.** Each service with `payment_mode=online` mirrors to a **virtual,
  catalog-hidden WC product** (`services.wc_product_id`), rewritten by
  `WooPaymentProvider::syncService()` on every save through `ServicesAdminController` - which owns
  that column; no request may set it. Reservant's price is the source of truth and nothing is ever
  read back out of the mirror. Virtual, so WooCommerce skips shipping and stock; hidden, because a
  product page "Add to cart" would sell time nobody reserved. Leaving `online` mode **trashes** the
  mirror rather than purging it - past orders still render their line items from the product - and
  a product without `_reservant_service_id` is never touched, so a shop that reused the id keeps
  it. A mirror failure never fails the save: it is reported on `reservant/error` and repaired by
  the next save, or on demand when a cart line needs a product to hang on.
- **One WC order per booking, one line item per booking item.** The order carries the booking uuid
  (`_reservant_booking_uuid`), cart lines carry it too, and each order line names the
  `booking_items` row it settles. Every line is priced from the BOOKING, never from the mirrored
  product: the price was fixed when the hold was taken, and a service repriced since must not
  silently reprice a total the customer already saw.
- **Non-approval flow: hold -> cart -> order paid -> `ConfirmBooking`.** `CartBridge` boards a live
  `pending` hold from the front-channel link `?reservant_checkout={uuid}&token={manage_token}` -
  the guest's manage token is the credential here as everywhere else (section 5), and a missing
  booking and a wrong token give the same answer, so the entry is no existence oracle. **The guest
  gets that link from the `POST /holds` 201, as `checkout_url` beside the manage token**: the
  plaintext credential exists only while `HoldBooking::execute()` runs, so no later read could
  build it and no email covers the gap (`BookingEmails` deliberately says nothing about a
  `checkout` hold). It appears for exactly the holds whose confirm would answer 402 -
  `ConfirmBooking::requiresOnlinePayment()` is the one implementation of that question - and only
  where the provider has somewhere to send them, which is `CartBridge::boardable()`'s ruling and
  the same one the door itself enforces. The widget's review step then reads "Continue to payment"
  and goes there rather than pressing a confirm it knows is refused. Boarding
  empties the cart first (an order that also sold a shampoo would tie that shampoo's fate to the
  booking's), re-asserts the booking's prices on every totals run, and refuses quantity edits.
  Removing a booking line releases the whole booking and sweeps its siblings out of the cart -
  cancellation granularity is the container (section 1), and half a chain must never reach
  checkout.
- **Approval flow: no order exists until approval.** On approve, `ApproveBooking` lands an `online`
  booking on `awaiting_payment` with `hold_expires_at = now + payment_ttl_hours` in the same
  compare-and-set, creates the order AFTER that commits, and fires `reservant/booking/payment_due`
  with the pay-for-order URL, which `Notifications\ApprovalEmails` mails as `booking_payment_due`.
  All of it post-commit and unfailable: an order that cannot be created is reported on
  `reservant/error` and the payment TTL reclaims the seat - a committed approval never reports
  failure. `awaiting_payment` is a held status (section 2.1) and is already selected by the hold
  sweeper, so payment expiry needs no machinery of its own.
- **Order status is the ear.** `OrderObserver` listens on `woocommerce_order_status_changed` and
  nowhere else - every path money takes ends in a status change. Arrival at a paid status
  (`wc_get_is_paid_statuses()`, so a shop that widened the definition is honoured) confirms the
  booking; `cancelled`, `failed` or `refunded` releases it. A PARTIAL refund changes no status and
  deliberately releases nothing: that is the owner compensating a customer whose booking still
  stands. An order with no booking uuid on it is not ours and is ignored completely. Repeat
  deliveries are normal and are told apart from real failures by re-reading the booking.
- **The hold TTL is the authority, not the cart and not the payment link.** `CheckoutGuard`
  re-validates under the section-2.2 locks at every door into payment: classic checkout
  (`woocommerce_after_checkout_validation`), the Store API / block checkout
  (`woocommerce_store_api_cart_errors`), and the emailed pay-for-order link
  (`woocommerce_checkout_validate_order_before_payment`, `woocommerce_before_pay_action`, plus
  `before_woocommerce_pay_form` for the courtesy display). A cart or link that outlived its hold is
  refused before the gateway is reached. On the cart doors the guard also checks that the cart
  still says what the booking says - every item present, at the quantity it boarded with - so a
  tampered cart cannot pay for one seat and confirm three. It fails CLOSED: a check that cannot run
  refuses the payment, while carts and orders carrying no booking of ours are never touched, so a
  Reservant fault can never block a shop's ordinary sales.
- **Nothing in this namespace may throw at WooCommerce.** Every handler fires mid-checkout, mid
  webhook or mid order screen, outside any Reservant transaction; failures are caught, reported on
  `reservant/error` with the booking uuid as context, and swallowed.
- Taxes, invoicing and refunds are WooCommerce's job, and the plugin never issues a refund by
  itself in v1. `PaymentProvider::flagOrder()` is the seam for leaving the owner a note on the
  order (a note, deliberately not a refund), and `CancelBooking` calls it - post-commit, for every
  cancelled booking that carries a `wc_order_id`, with a note naming the booking and saying that the
  slot is released and nothing has been refunded. Unfailable like the approval's order write: a
  provider that throws is reported on `reservant/error` and never turns a released seat back into a
  failure. A booking with no order (free, onsite, never checked out) flags nothing, and provider
  availability is deliberately not consulted - `NullPaymentProvider::flagOrder()` is the right
  no-op for a site that deactivated WooCommerce with the stale id still on the row.

---

## 7. Conventions

- **Time:** `DateTimeImmutable` with an explicit `DateTimeZone`, always. Never `date()`,
  `strtotime()`, or a naive string. Convert at the edges: UTC in the DB, site/user tz in the UI.
  Test across a DST boundary - that's where slot generation breaks.
- **Money:** integers. Chain total = sum of item prices. Format only at the presentation layer.
- **Chain resolution:** `ChainResolver` takes free/busy masks in and returns feasible start times
  by mask algebra (section 2.4) - it does not search, and it does not touch the DB. Assignment of
  concrete staff is a separate, deterministic step at hold time, so failures reproduce in tests.
- **Hooks** (signatures read off the call sites in `src/`; the DTO rule is a split, not one
  sentence - ACTIONS pass a `BookingSnapshot` DTO, the POLICY FILTERS pass the booking row as
  an array, and both halves are deliberate):
  - Booking actions, every one `( BookingSnapshot $booking )`: `reservant/booking/held`,
    `/approved`, `/rejected`, `/confirmed`, `/cancelled`, `/rescheduled`, and the dynamic
    `reservant/booking/{outcome}` (`completed` | `no_show`, from `MarkBookingOutcome`).
  - `reservant/hold/expired` `( BookingSnapshot $booking )` - the reaped hold.
  - `reservant/approval/nag` `( BookingSnapshot $booking, int $percent )` - fired at 25/50/75%
    of the approval window (an ACTION; the P6 mailer listens here).
  - `reservant/booking/payment_due` `( BookingSnapshot $booking, string $url )` - fired by
    `ApproveBooking` after an `online` booking lands on `awaiting_payment` and its order exists;
    `$url` is the provider's pay-for-order link (the `approval/nag` two-argument shape - the URL
    is the provider's answer, not a column, so it cannot ride on the snapshot).
  - `reservant/error` `( \Throwable $e )`, at some sites plus a string context (booking uuid or
    mail key) - the diagnostics channel for swallowed failures.
  - Policy filters, both `( bool $allowed, array $booking, \DateTimeImmutable $nowUtc )` - the
    booking ROW, not a DTO: `reservant/booking/can_cancel`, `reservant/booking/can_reschedule`.
  - `reservant/availability/slots` `( list<\DateTimeImmutable> $starts,
    list<SegmentChoice> $segments, \DateTimeImmutable $fromUtc, \DateTimeImmutable $toUtc )` -
    last word on what the customer is offered.
  - `reservant/chain/candidates` `( list<int> $eligible, int $serviceId, int $segmentIndex )` -
    narrows which staff may serve a segment. Applied in `Application\SegmentEligibility`, the one
    module both the advisory read and the authoritative write draw their pool from, so a narrowing
    binds the hold and not only the offer. `$eligible` is active staff only.
  - `reservant/manage_token_days_after` `( int $days )`, default 30 - how long a guest's magic
    link outlives the last segment. Zero switches expiry off.
  - `reservant/holds/rate_limit` `( int $maxPerMinute )`, default 10.
  - `reservant/hold_ttl_minutes` `( int $minutes )` - the checkout hold TTL.
  - `reservant/reminder_lead_hours` `( int $hours )` - how long before the appointment the
    reminder goes out. The `reminder_lead_hours` setting is the default and this is the last word,
    the same shape as `hold_ttl_minutes` over `checkout_ttl_min`. Zero means no reminder.
  - `reservant/granularity_min` `( int $minutes )`, default 5.
  - `reservant/allow_direct_confirm` `( bool $allowed, array $booking )` - lets an `online`
    booking confirm without payment (the bridge's escape hatch).
  - `reservant/license_manager` `( Licensing\LicenseManager $manager )` - the one seam a real
    remote validator is dropped in through, so that no caller changes when the vendor is chosen.
    Resolved and memoized by `Licensing\Providers`, the exact shape `reservant/payment_provider`
    has in `Application\Payment\Providers`; a return value that is not a `LicenseManager` is
    ignored rather than fatal in both.
  - `reservant/booking/reminder` `( BookingSnapshot $booking )` - fired by
    `Infrastructure\Scheduler\Jobs::reminder()` once it has re-read the booking and confirmed it
    still stands. The timer is scheduled optimistically and cancelled best-effort; THIS re-read is
    what keeps a reminder off an appointment that is not happening.
  - `reservant/email/{key}/args` `( array{to,subject,body,attachments} $args, array $context )` -
    the last word on every message, per key. `attachments` is `filename => file CONTENTS`;
    `Notifications\Mailer` materializes and unlinks the temp files itself. A filter that returns
    only the original three keys leaves attachments UNCHANGED - absence means "unchanged", not
    "none" - so a site rewriting a subject cannot silently strip a guest's `.ics`. The keys are
    listed in `Notifications\EmailCatalog::KEYS`, and the owner's per-key off switch
    (`emails_off`) is honoured in `Mailer::send()` before this filter runs, because there is
    nothing to filter about a message that is not being sent.
- **Notifications:** `Notifications\Mailer` is the one seam every message passes through - it
  applies the per-key filter, honours the owner's `emails_off` switch, materializes and unlinks
  attachment temp files, and never throws (a broken transport degrades to a logged
  `reservant/error`). `Notifications\EmailCatalog` is the list of messages and their owner-facing
  labels; the admin Settings screen renders one checkbox per entry from the bootstrap rather than
  from a hard-coded list of its own. **Which holds get an acknowledgement is a rule, not an
  oversight:** a `checkout` hold is a guest still inside the widget, so mailing there would mail
  every abandoned checkout; an `approval` hold is a guest waiting on a human, and
  `approval_request` goes to the APPROVER, so without `booking_received` they hear nothing until
  someone decides; an admin-created booking has no hold at all and gets the confirmation instead.
  The same rule runs on expiry - an abandoned checkout lapsing is not news, a timed-out approval
  request is the guest's answer. Every listener runs AFTER its transition committed, so none of
  them may throw, and the post-commit re-reads they need are guarded and degrade to "skip the
  email" (see `ApprovalEmails::sendApproverEmail()` for the full pre-decision / post-commit split).
- **Capabilities:** custom caps (`reservant_manage_bookings`, `reservant_approve_bookings`,
  `reservant_manage_settings`, `reservant_view_own_calendar`) mapped on activation, plus a
  `reservant_staff` role that can approve bookings assigned to them. Never check `manage_options`.
- **Type safety:** PHPStan level 6+ on `src/` and TypeScript `strict` on `assets/src/` are CI
  gates, alongside fallow static analysis for the JS/TS surface. New code may not lower either bar.
- **i18n:** every user-facing string translatable against `reservant`; JS via `wp.i18n` +
  `wp_set_script_translations()`. No concatenation of translated fragments.
- **Scheduling:** Action Scheduler only (bundled via Composer, works without WC). Never bare
  `wp_cron` for reminders, hold expiry, or approval-nag emails - it doesn't fire on low-traffic sites.
- **Privacy:** register GDPR exporter and eraser for customer bookings.
- **Uninstall:** keep data by default; purge only if the user opted in.

---

## 8. Commands

```bash
# One-time / after a pull
composer install && npm install
npm run build                 # production build - REQUIRED before any suite that renders wp-admin
npx wp-env start              # local WP + DB - REQUIRED before the integration, concurrency and e2e suites
                              #   (it also installs WooCommerce, which the bridge suite exercises for real)
                              #   `.wp-env.json`'s afterStart also LICENSES the dev site: configuration
                              #   writes are license-gated (section 5), so without it the admin SPA - and
                              #   the e2e smoke test that drives it - cannot create a service. The tests
                              #   environment is untouched; the integration suite says so per class
                              #   (`ReservantTestCase::licenseThisSite()`).
npx playwright install chromium   # once, before the first e2e run

npm run start                 # watch build (development)

# Gates, in the order CI runs them
composer lint                 # PHPCS / WPCS over src/ and bin/
composer stan                 # PHPStan level 6+ over src/
composer test:unit            # Domain/ + pure Application/ - no WP bootstrap, fast
composer test:integration     # repositories, REST, migrations, locking (needs wp-env)
npm run build                 # the bundles every later gate measures or serves
npm run size                  # byte budgets (widget.js, style-widget.css) + the externals contract
npm run tsc                   # TypeScript strict, no emit
npm run test:js               # Jest + Testing Library over assets/src
npm run fallow                # fallow static analysis, failing on its error-level findings
./bin/run-concurrency.sh      # parallel holds, opposing-order chains, contested seats (needs wp-env)
npm run test:e2e              # Playwright: admin smoke + the public booking flow (needs wp-env + a built bundle)

# The release artifact
composer package              # reservant-<version>.zip at the repository root, ready for wp-admin
                              #   "Add Plugin -> Upload": one top-level reservant/ holding
                              #   reservant.php, uninstall.php, README.md, readme.txt,
                              #   CHANGELOG.md, composer.json/lock, src/, a freshly built build/
                              #   and a --no-dev vendor/. Nothing else - the script copies an
                              #   explicit manifest rather than filtering the tree, so AGENTS.md,
                              #   tests/, assets/, bin/, docs/, node_modules/ and every tool
                              #   config are out by construction.
```

CI runs all of the above. Concurrency tests are not allowed to be marked skipped: `./bin/run-concurrency.sh`
is the command, and it must pass, not be commented out or `|| true`-d.

`composer package` (`bin/package-plugin.php`) is not a gate and CI does not run it; it is how the
zip a customer installs gets made. It runs `npm run build` itself rather than documenting it as a
prerequisite - a zip carrying last week's bundle installs cleanly and misbehaves with nothing to
point at - and it installs the production dependencies into a STAGING copy with an explicit
`--working-dir`, because a `composer install --no-dev` in this directory would delete the phpunit,
phpstan, phpcs and wpcs that four of the gates above run out of. The version is read out of
`reservant.php`, never passed in, and the plugin header disagreeing with `RESERVANT_VERSION` is a
refusal rather than a coin toss. Nothing is taken on trust: both `require` targets in
`reservant.php`, every asset the three enqueuers name, the staged autoloader resolving a real
class, and the finished archive re-opened and walked - any one of them failing means no zip is
written at all, and the previous one stays where it was.

**The three documents, and which one owns what.** `README.md` is developer-facing and stays that
way. `readme.txt` is the CUSTOMER's, in the WordPress readme format, and it ships - it is where a
shop owner reads what the plugin does and, in particular, what a lapsed license actually costs
(section 5's freeze list, in their language and not the spec's). `CHANGELOG.md` is the canonical
version history and ships beside it, because `readme.txt`'s `== Changelog ==` deliberately carries
only the CURRENT release and points there for everything earlier: the same history maintained in
two files drifts apart inside one release, so one of them is the record and the other is a pointer.
Neither claims a license the project has not chosen. `composer.json` says `proprietary` and both
`reservant.php` and `readme.txt` now carry `License: Proprietary` to agree with it - but there is
still no LICENSE file and no `License URI`, because the terms themselves have not been written and
pointing at a document that does not exist is worse than saying nothing.

**The version lives in exactly two places, both in `reservant.php`:** the `Version:` plugin header
and `RESERVANT_VERSION`. `composer package` refuses to run when they disagree, and nothing else in
the repository - no test, no readme header, no package.json - restates the number, so that refusal
is the whole gate. Adding a third copy means extending `read_agreed_version()` to cover it.

`npm run fallow` is the enforcing form of `npx fallow --ci`: fallow writes SARIF but exits 0 even when
it has reported `level: "error"` findings, so the wrapper (`bin/fallow-gate.mjs`) reads the report and
fails the build on any of them. Running `npx fallow --ci` alone gates nothing.

---

## 9. Build order and release lines

**The schema ships whole in v1.0.** `booking_items`, `requires_approval`, `seat_claim`, the seat
tables and `resource_days.rev` all land immediately, even where no UI uses them yet - later
releases are then purely additive and need no migration. The expensive part of these features is
UI, not data.

**v1.0 - the salon core.** Appointments + chains + payments + notifications.

`[DONE]` means merged on the development branch and passing every gate in section 8.

1. **P0** `[DONE]` Scaffolding: plugin header, autoloader, container, CI, lint/stan gates.
2. **P1** `[DONE]` `Domain/` - slot generation (rules, exceptions, buffers, processing gaps,
   lead time, horizon), free/busy masks, `ChainResolver`, cancellation policy, money, seat
   grids. Unit-tested to death, including DST. No DB yet.
3. **P2** `[DONE]` Schema (complete), migrations, repositories, `LockManager`,
   `TransactionRunner`.
4. **P3** `[DONE]` The hold protocol + REST holds/confirm/cancel, with concurrency tests
   (single slot, opposing-order chains, contested seats). **The riskiest work - done before any
   UI exists.**
5. **P4** `[DONE]` Admin: services, staff, availability, calendar, manual booking.
6. **P5** `[DONE]` Booking widget (shortcode + block): chain builder, staff picker, guest flow,
   magic-link manage page.
7. **P6** `[DONE]` Notifications: `Notifications\BookingEmails` (the customer set, on
   `held`/`confirmed`/`rescheduled`/`cancelled`/`hold expired`/`reminder`),
   `Notifications\Calendar` (the `.ics`), `Notifications\Reminders` (the timer),
   `Notifications\EmailCatalog` (the switchable list), and the hold-expiry sweeper, which was
   already built and is verified rather than rebuilt - see below.
8. **P7** `[DONE]` WooCommerce bridge: the `Application\Payment\PaymentProvider` seam and the
   null provider behind it (with WooCommerce absent an `online` service degrades to `onsite` and
   `Admin\PaymentNotice` says so out loud), `Integrations\WooCommerce\WooPaymentProvider` (the
   mirrored virtual product, the one order per booking), `CartBridge` (hold -> cart -> order),
   `OrderObserver` (a paid order confirms, a dead one releases), `CheckoutGuard` (the hold
   re-validated under lock at every door into payment), and the approval -> `awaiting_payment` ->
   emailed payment link, whose window is `payment_ttl_hours` and whose expiry the existing hold
   sweeper already reclaims.
9. **P8** `[DONE]` Licensing, packaging, docs: `Licensing\LicenseManager` and the five-state
   `LicenseStatus` behind it (key activation bound to the site domain, a daily re-check, a
   14-day grace window because a validator that cannot answer means "unknown" and not
   "unlicensed"), `AdminGuard::configureSite()` freezing configuration WRITES and nothing else
   (see section 5), the Settings screen's License section, `composer package` and the shipped
   `readme.txt`/`CHANGELOG.md`.

10. **P9** Modular packaging and the type-driven admin (section 1.1). The whole of it lands in
   one phase, in this order, because each step is the seam the next one reads:
   - `Licensing\Feature`, `Licensing\Entitlements`, and `entitlements` as a required constructor
     argument on `LicenseStatus`. The `reservant_license` row gains the resolved slug list and the
     raw vendor identifier; `EntitlementResolver` goes in beside `LicenseManager` behind
     `Providers`; `activate()` and `revalidate()` are the only methods that resolve, and the one
     that writes a SMALLER set records the narrowing the floor screens then announce.
   - The REST boundary, both halves: the `self::route( Feature $owner, ... )` wrapper over all 22
     admin routes, the body check on the shared ones, `ServiceRepository::allActive()` filtered for
     the public catalog, and the new `/admin/opening-hours`.
   - The chassis: `AdminPage::navigation()` filtering `NAV` by entitlement as well as capability,
     the contextual catalog label, and `entitlements` at the top level of the SPA's boot config.
   - `Plugin::boot()`'s existing version-gated block gains BOTH one-time writes, and it is named
     once here rather than twice: the grandfathering migration granting all four features to any
     licence row that already exists, and the implicit `reservant_resources` row whose id lands in
     `reservant_implicit_resource_id`. `LocalKeyLicense` now fakes TWO things rather than one - a
     valid key AND a full entitlement set for any key it accepts - and its docblock has to say the
     second one out loud, or the development site's own `revalidate()` overwrites the grant within
     24 hours and the gate looks broken.
   - The screens: the catalog as one tabbed list with one "New service" menu button (a single
     button opening the two typed choices; it collapses to a plain typed button on a one-module
     site - the split button whose primary followed the tab was tried and overruled), the event
     detail page that IS its dates with the run composer already open while no date is filed, the
     appointment detail page as named sections, the same full-page shell for a staff member's and
     a seat map's editor (a Set up record edits on a page; the Today side's transient acts - a
     booking's detail, the manual booking, an occurrence edit - open as centred modals: the
     right-hand drawer shell was tried and overruled, every dialog sits in the middle now, wide
     where its content earns it). The seat map's page IS the grid since the zones wave: a
     paintable tile canvas (Select / Seats / zone brushes / Erase, drag to sweep), auto names
     recomputed live (rows letter over occupied rows, numbers run across gaps the way theatres
     number across aisles), a fill helper for the boring rectangle, and a zones panel whose
     modifiers show resolved against the site currency. The manual-booking wizard books EVENTS
     too: the first service select carries an Events optgroup, and choosing one swaps the when
     step for the occurrences panel with the seat grid (or a places count) below - the same picker
     shape the widget's visitors get, priced off the same seats endpoint. The calendar
     and bookings filters, Settings sectioned with Opening hours in it, and the three derived
     occurrence fields (`occurrences_total`, `occurrences_upcoming`, `next_start_utc`) computed for
     the whole catalog in one grouped query and folded in by `ServicesAdminController::present()`,
     the shape `has_active_bookings` already set. Both counts EXCLUDE cancelled occurrences, and
     the event detail page's own header uses the same rule so the row and the page cannot disagree.
     The row reads "7 upcoming of 24" with the next date beneath, "0 upcoming of 24" for a season
     that has finished or been called off, and "No dates yet" for an event with nothing filed - the
     "of 24" is what tells the last two apart, and the second line is absent in both because
     `next_start_utc` is null rather than because a rule says so.
   - Three defects found while planning, none of which is caused by packaging and two of which are
     live today. `BookingRepository::calendarRows()` returns event booking ITEMS, and an event files
     one item per seat, so a seat-mapped occurrence of eighteen draws nineteen grey blocks in one
     hour and a staff filter then hides all eighteen while the banner stays: an event draws its
     OCCURRENCE and nothing else. `BookingModal.tsx` (then a drawer) printed "Any staff" for an event item, naming a
     choice that does not exist for an event. And a mount point whose preselected service has left
     the catalog is a dead end - `initialStep()` never consults the catalog, `prevOf()` gives no
     Back, and `GET /availability` answers 404 with "That booking is no longer available." on a page
     where nobody has booked anything - fixed by falling back to the service step, with the empty
     state `ServicePicker` has never had. A fourth is owner-facing copy rather than behaviour, and it
     reaches customers: the Settings screen's reminder help text and `EmailCatalog::choices()`'s
     label for `booking_reminder` both say "appointment" where they mean "booking", which is simply
     wrong on an events-only site. Reworded once to neutral language rather than varied by
     packaging, with the same sweep run over the rest of the admin.
   - Testing is three layers and no new gate. Jest owns all nine packagings, because it already
     stubs `window.reservantAdmin` and the entitlement set rides on it. `composer test:integration`
     owns route registration and the body checks, and those assertions are PER FEATURE rather than
     per combination - four features times entitled and unentitled, plus the orphan case and the
     empty set - which is also the only place `GET /occurrences/{id}/seats` can be exercised, since
     nothing calls it. Playwright gets exactly ONE new spec, events-only without seat maps, an owner
     filing a date and a customer booking it; the two existing specs cannot be parameterised at all,
     being appointments-and-staff flows by construction. A spec flips packaging with
     `wp option patch` on the licence row and restores all four slugs deterministically, never with
     `RESERVANT_ENTITLEMENTS`, which lives in `.wp-env.json` and would need a restart. It runs
     against `wp-env`, never the development site, whose real licence row would fight its own
     `revalidate()`.

**v1.1 - approval queue.** Statuses and columns already exist. Adds the admin inbox, signed
approve/reject links with a one-click confirm page, and nag + timeout jobs. The approval ->
`awaiting_payment` -> payment-link path is NOT among them: P7 built it, because an approval-gated
`online` service that can never take money is not a shippable half.

**v1.2 - assigned seats.** Seat picker in the widget. Until it ships, a grid event is already
bookable everywhere: a hold that names no seats has them assigned by the house
(`HoldBooking::assignSeats()`, under the occurrence lock - adjacent where a single row holds a
long enough run, front-most otherwise), so the picker upgrades WHO chooses, not whether a customer
can book. The admin builder is a **text spec** ("rows A-J, 12 per row, aisle after 6"), not a
drag-and-drop canvas - identical data model, a fraction of the work. A canvas editor happens only
if customers actually ask for it.

There is no live install to sequence around. Nothing here has reached a paying customer, there
are no keys in the wild to backfill and no site to disturb, so P9 lands whole and now rather than
waiting behind a v1.0 that has not happened. Watching it run at one real salon is still the right
step before the seat picker; it just comes after P9, not before it.

---

## 10. Assumptions made without asking - correct if wrong

- Single business location; site timezone is the business timezone.
- Default TTLs: checkout 15 min, approval 48 h, payment link 24 h. Only the approval window is
  per service: `services.approval_hold_hours`, with the site-wide `approval_ttl_hours` behind it.
  Checkout is the site-wide `checkout_ttl_min` with a site-wide filter
  (`reservant/hold_ttl_minutes`); the payment link is the site-wide `payment_ttl_hours` with
  neither a filter nor a per-service column. Making either of those two per service is a product
  decision nobody has taken.
- Slot granularity defaults to 5 minutes; durations, buffers and processing times are rounded up
  to a multiple of it. Changing granularity after bookings exist is not supported.
- `on_approval_timeout` defaults to `expire`; `auto_approve` is opt-in per service.
- Chain segments are ordered and run forward in time; no user-reorderable or parallel segments.
- Processing gaps always release the staff member (no per-service opt-out in v1).
- A chain is priced as the sum of its segments; no bundle discounts.
- Seats are undifferentiated in price; no adjacency guarantee when booking several at once
  (the picker suggests adjacent seats, but nothing enforces it - and the house assignment that
  stands in for the picker until v1.2 prefers a single-row run but falls back to the first free
  seats in reading order rather than refuse).
- An event either uses a seat map or plain capacity - never both. That is a rule about the
  DATA: every claimed place on a grid occurrence is claimed by name (one item per seat,
  `seat_claim` set), and a request that names no seats does not breach it, because the house
  names them at hold time instead (`HoldBooking::assignSeats()`). The other half, that it cannot
  switch once booked, is no longer an assumption: section 5 enforces it with `seating_locked`.
- A repeat that cannot be honoured in a given period SKIPS it rather than moving to a nearby date:
  a monthly run on the 31st has no February date, and a "fifth Monday" rule produces nothing in the
  two months out of three that have four. Clamping to the 28th would put an occurrence on a date nobody
  chose.
- One run files at most 200 occurrences, held by both the client (`occurrenceRule.ts`'s `MAX_RUN`)
  and the server (`OccurrencesAdminController::MAX_BATCH`). Longer seasons are entered as a second
  run starting after the first ends.
- One `reminder_lead_hours` covers both booking types. A site running classes and haircuts may
  genuinely want twenty-four hours before one and two before the other; splitting it would want to
  be per SERVICE before it was per type, and that is a product decision nobody has taken.
- An event whose dates have all passed still appears in the public catalog while its status is
  active, so a visitor can pick it and reach an occurrence picker with nothing in it. Hiding it
  would overrule the owner's own active/inactive switch, which is the one control that exists for
  exactly this; the catalog row's "0 upcoming of 24" is the prompt to use it.
- A summary of an event's dates counts what still stands: cancelled occurrences are excluded from
  both the catalog row and the detail page header, while the detail page's own table still lists
  them. Occurrences soft-cancel and are never deleted, so the two rules have to be stated together.
- Approval decisions are made by admins or by the staff member assigned to the booking.
- Currency comes from WooCommerce when active, otherwise a plugin setting.
- Multisite is untested and unsupported; it must not fatal, but nothing more is promised.

---

## Agent skills

### Issue tracker

Issues, specs and wayfinder maps live as markdown under `.scratch/`, which is gitignored: this
repository is public and planning material for a premium product does not belong in an indexed
tracker. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its name. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and one `docs/adr/` at the repository root. Neither exists yet
and neither is created upfront. See `docs/agents/domain.md`.

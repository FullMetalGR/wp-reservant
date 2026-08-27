/**
 * Every REST DTO the admin SPA exchanges with `reservant/v1/admin/*`, typed straight off the
 * controllers/repositories that produce them (Tasks 10-12) - field names, nullability and casts
 * mirror the PHP side exactly rather than being guessed from a sample payload.
 */

export type BookingStatus =
	| 'pending'
	| 'awaiting_approval'
	| 'awaiting_payment'
	| 'confirmed'
	| 'completed'
	| 'no_show'
	| 'cancelled'
	| 'rejected'
	| 'expired';

export type HoldClass = 'checkout' | 'approval' | 'payment';

export type PaymentMode = 'free' | 'online' | 'onsite';

export type ActiveStatus = 'active' | 'inactive';

/**
 * `PresentsBookings::presentBooking()` (`src/Rest/PresentsBookings.php`) - one booking item, with
 * `booking_id` stripped (the container's own id under another name) and `service_name`/
 * `resource_name` present only when the row came from a joined query
 * (`BookingRepository::search()`/`findDetailByUuid()`); a mutation response's items come from
 * `findByUuid()` alone and carry neither.
 */
export interface BookingItem {
	id: number;
	sort: number;
	service_id: number;
	service_name?: string | null;
	resource_id: number | null;
	resource_name?: string | null;
	occurrence_id: number | null;
	start_utc: string;
	end_utc: string;
	block_start_utc: string;
	block_end_utc: string;
	processing_ends_utc: string | null;
	seats: number;
	seat_claim: number | null;
	/**
	 * The claimed seat's name and its zone, joined by `BookingRepository::itemsWithNames()` -
	 * present on list/detail rows, absent on a mutation response's `findByUuid()` items exactly
	 * like `service_name`. Null on a claimless item either way.
	 */
	seat_label?: string | null;
	zone_name?: string | null;
	price_minor: number;
}

/**
 * The admin bookings list/detail/mutation-response shape. `customer_email`/`customer_phone` are
 * optional because `BookingsAdminController::presentForCaller()` strips them for a caller who
 * only holds `reservant_approve_bookings`/`reservant_view_own_calendar` (never
 * `reservant_manage_bookings`); `approved_at`/`approved_by`/`rejection_reason`/`wc_order_id` are
 * optional because `presentBooking()` omits a null one entirely rather than sending `null`.
 */
export interface BookingSummary {
	uuid: string;
	status: BookingStatus;
	hold_class: HoldClass | null;
	hold_expires_at: string | null;
	customer_name: string;
	customer_email?: string;
	customer_phone?: string;
	total_minor: number;
	currency: string;
	payment_mode: PaymentMode;
	requires_approval: boolean;
	approved_at?: string;
	approved_by?: number;
	rejection_reason?: string;
	wc_order_id?: number;
	created_at: string;
	updated_at: string;
	items: BookingItem[];
}

/** `AuditLog::forBooking()` (`src/Infrastructure/Db/AuditLog.php`), oldest first. */
export interface AuditEntry {
	id: number;
	actor: string;
	action: string;
	payload: Record< string, unknown >;
	created_at: string;
}

/** `GET /admin/bookings/{uuid}` - the summary shape plus the full audit trail. */
export interface BookingDetail extends BookingSummary {
	audit: AuditEntry[];
}

/** `GET /admin/bookings` response envelope. */
export interface BookingListResponse {
	total: number;
	bookings: BookingSummary[];
}

/** `BookingsAdminController::index()` filter/search parameters (`AdminRoutes::searchArgs()`). */
export interface BookingFilters {
	from?: string;
	to?: string;
	status?: string;
	/** Narrows to bookings of one service type - the catalog-shaped filter the bookings and calendar screens share. */
	type?: ServiceType;
	resource_id?: number;
	service_id?: number;
	search?: string;
	page?: number;
	per_page?: number;
}

/** `CalendarAdminController::group()` - one item per booking. Appointment items only: an event booking reaches the calendar through `occurrences`, never as blocks (`BookingRepository::calendarRows()`). */
export interface CalendarBookingItem {
	service_id: number;
	service_name: string | null;
	resource_id: number | null;
	resource_name: string | null;
	start_utc: string;
	end_utc: string;
	block_start_utc: string;
	block_end_utc: string;
	processing_ends_utc: string | null;
}

/**
 * `CalendarAdminController::group()`. `customer_email`/`customer_phone` are present only for a
 * caller who manages bookings outright - a staff-only viewer sees a bare name (Task 10).
 */
export interface CalendarBooking {
	uuid: string;
	status: BookingStatus;
	customer_name: string;
	customer_email?: string;
	customer_phone?: string;
	items: CalendarBookingItem[];
}

/** `CalendarAdminController::occurrences()`. */
export interface CalendarOccurrence {
	id: number;
	service_id: number;
	service_name: string | null;
	start_utc: string;
	end_utc: string;
	capacity: number;
	remaining: number;
}

/** `GET /admin/calendar` response envelope. */
export interface CalendarResponse {
	bookings: CalendarBooking[];
	occurrences: CalendarOccurrence[];
}

export type ServiceType = 'appointment' | 'event';

export type ApprovalTimeout = 'expire' | 'auto_approve';

/**
 * `ServicesAdminController::present()` / `ServiceRepository` - the full service row, plus
 * `has_active_bookings`, which is computed by the presenter rather than stored: whether any
 * booking currently blocks the service (`ServiceRepository::hasActiveBookings()`, the section-2.1
 * predicate - cancelled and expired bookings do not count). While it is true the server refuses
 * any change of `seat_map_id` with 409 `seating_locked`, and the service editor disables the seat
 * map control instead of offering the save it knows will be refused.
 */
export interface Service {
	id: number;
	name: string;
	description: string;
	type: ServiceType;
	duration_min: number;
	processing_time_min: number;
	buffer_before_min: number;
	buffer_after_min: number;
	capacity: number;
	seat_map_id: number | null;
	price_minor: number;
	currency: string;
	payment_mode: PaymentMode;
	requires_approval: boolean;
	approval_hold_hours: number;
	on_approval_timeout: ApprovalTimeout;
	cancel_window_hours: number;
	reschedule_window_hours: number;
	lead_time_min: number;
	horizon_days: number;
	wc_product_id: number | null;
	status: ActiveStatus;
	created_at: string;
	updated_at: string;
	has_active_bookings: boolean;
	/**
	 * The three derived date-summary fields (`OccurrenceRepository::summariesByService()`, folded
	 * in by `present()` the way `has_active_bookings` is). Events only: an
	 * appointment carries none of the three keys, and an event with nothing filed reads 0 / 0 /
	 * null. Both counts exclude soft-cancelled dates, matching what the widget will sell.
	 */
	occurrences_total?: number;
	occurrences_upcoming?: number;
	next_start_utc?: string | null;
	/**
	 * The seat map's name, resolved by the presenter beside `seat_map_id`, because the seat-maps
	 * routes are withheld from a site whose addon lapsed while `/admin/services` is shared - and
	 * the event detail page must still NAME the grid a mapped event sells against.
	 * Absent when `seat_map_id` is null.
	 */
	seat_map_name?: string | null;
}

/** `GET /admin/services` response envelope. */
export interface ServicesResponse {
	services: Service[];
}

/** `AvailabilityRepository::rulesForResource()` cast shape. */
export interface AvailabilityRule {
	id: number;
	resource_id: number;
	weekday: number;
	start_time: string;
	end_time: string;
	valid_from: string | null;
	valid_to: string | null;
}

/** `AvailabilityRepository::exceptionsForResource()` cast shape; `resource_id` null = business-wide. */
export interface AvailabilityException {
	id: number;
	resource_id: number | null;
	date_local: string;
	closed: boolean;
	start_time: string | null;
	end_time: string | null;
}

/**
 * `ResourcesAdminController::present()`/`attachAssociations()` - the resource row plus its links
 * and rules, and nothing else. The server used to attach an `exceptions` association here too; it
 * no longer does, because nothing reads it: `StaffScreen`'s exceptions panels load through
 * `useExceptions()` (`GET /admin/exceptions`, Task 16b), a request scoped to exactly the resource
 * (or business-wide) list being shown, kept fresh by its own cache invalidation rather than by
 * re-reading whatever a resource happened to carry at fetch time.
 */
export interface Resource {
	id: number;
	wp_user_id: number | null;
	name: string;
	email: string | null;
	status: ActiveStatus;
	created_at: string;
	service_ids: number[];
	rules: AvailabilityRule[];
}

/** `GET /admin/resources` response envelope. */
export interface ResourcesResponse {
	resources: Resource[];
}

/**
 * `ResourcesAdminController::presentExceptionRow()` - `GET /admin/exceptions`'s listing shape
 * (Task 16b gap-filler). Distinct from `AvailabilityException` (the `POST`/`DELETE` shape:
 * `date_local`/`closed`) - this is the read-side presentation: an
 * all-day closure is `start_time`/`end_time` both null rather than a separate `closed` flag, and
 * `reason` always echoes `''` since the schema carries no such column.
 */
export interface AvailabilityExceptionListItem {
	id: number;
	resource_id: number | null;
	date: string;
	start_time: string | null;
	end_time: string | null;
	reason: string;
}

/** `GET /admin/exceptions` response envelope. */
export interface AvailabilityExceptionsResponse {
	exceptions: AvailabilityExceptionListItem[];
}

export type OccurrenceStatus = 'active' | 'cancelled';

/** `OccurrencesAdminController::present()`. */
export interface Occurrence {
	id: number;
	service_id: number;
	start_utc: string;
	end_utc: string;
	capacity: number;
	booked: number;
	status: OccurrenceStatus;
}

/** `GET /admin/occurrences` response envelope. */
export interface OccurrencesResponse {
	occurrences: Occurrence[];
}

/** A zone's one price modifier: a flat minor-unit amount, or a percent of the service's base. */
export type ZoneKind = 'flat' | 'percent';

/**
 * `SeatMapRepository::zonesForMap()` - a named seat group with its colour (a slot into the fixed
 * eight-colour house palette, cosmetic only) and modifier.
 */
export interface SeatMapZone {
	id: number;
	seat_map_id: number;
	name: string;
	palette_slot: number;
	kind: ZoneKind;
	amount: number;
}

/**
 * `SeatMapRepository::seatsForMap()` - a stored seat in grid coordinates. Only seats exist: an
 * aisle or a blocked cell is an absent (sort_row, sort_col), so the editor and the pickers draw
 * the room's shape from the map's grid dimensions plus these.
 */
export interface Seat {
	id: number;
	seat_map_id: number;
	seat_label: string;
	/** True when the label is an admin override pinned to this tile, not the auto name. */
	named: boolean;
	sort_row: number;
	sort_col: number;
	zone_id: number | null;
}

/** The editor's canvas size - tiles addressable as 0-based (row, col) inside it. */
export interface SeatMapGrid {
	rows: number;
	cols: number;
}

/**
 * `SeatMapsAdminController::present()` - the one shape every seat-map route answers with, the LIST
 * (`GET /admin/seat-maps`) included: `index()` maps every row through that same presenter, so
 * `grid`, `zones` and `seats` are genuinely always present and this type is safe to declare them
 * non-optional. It was not always so - `index()` used to return bare `reservant_seat_maps` rows,
 * and `SeatMapsScreen`'s `map.seats.length` threw on the first render.
 */
export interface SeatMap {
	id: number;
	name: string;
	grid: SeatMapGrid;
	zones: SeatMapZone[];
	seats: Seat[];
}

/**
 * `AvailabilityController::seats()` - GET /occurrences/{id}/seats, the one route both seat
 * pickers draw from. Zones arrive with their prices RESOLVED against this occurrence's service
 * (`surcharge_minor`, `price_minor`), so no client re-implements the percent maths; seats are the
 * wire shape ({row, col, label, zone_id}), and `claimed` lists the seat ids currently blocking.
 */
export interface OccurrenceSeatsZone extends Omit< SeatMapZone, 'seat_map_id' > {
	surcharge_minor: number;
	price_minor: number;
}

export interface OccurrenceSeat {
	id: number;
	row: number;
	col: number;
	label: string;
	zone_id: number | null;
}

export interface OccurrenceSeatsResponse {
	occurrence_id: number;
	seat_map_id: number;
	capacity: number;
	grid: SeatMapGrid;
	zones: OccurrenceSeatsZone[];
	seats: OccurrenceSeat[];
	claimed: number[];
}

/** `GET /admin/seat-maps` response envelope. */
export interface SeatMapsResponse {
	seat_maps: SeatMap[];
}

/** `Settings::toArray()` (`src/Settings.php`) - the single `reservant_settings` option row. */
export interface SettingsPayload {
	currency: string;
	checkout_ttl_min: number;
	approval_ttl_hours: number;
	payment_ttl_hours: number;
	purge_on_uninstall: boolean;
	/** Hours before the appointment a reminder goes out. Zero switches reminders off. */
	reminder_lead_hours: number;
	/** The email keys the owner has switched off - an OFF list, so a new message is on by default. */
	emails_off: string[];
}

/**
 * `Licensing\LicenseState` - why a license is or is not working, never merely whether. The fix is
 * different in every case (`src/Licensing/LicenseState.php`), which is why one boolean would not do.
 */
export type LicenseState = 'inactive' | 'active' | 'grace' | 'invalid' | 'domain_mismatch';

/**
 * `Rest\Admin\LicensePayload::of()` - the one shape a license takes on the wire, answered
 * identically by `GET`, `POST` and `DELETE /admin/license` and carried in the admin bootstrap
 * (`window.reservantAdmin.license`, `boot.ts`). Two hand-written shapes for one object is how the
 * two drift, so the PHP side routes both surfaces through that single DTO and this is its twin.
 *
 * `active` is COMPUTED SERVER-SIDE and must be read, never recomputed here: `grace` counts as
 * licensed (`LicenseState::isActive()`), so a client testing `'active' === state` would put a
 * warning in front of an owner whose only problem is that somebody else's DNS was down.
 *
 * `masked_key` is eight asterisks plus at most the last four characters, and empty when there is no
 * key at all - the plaintext never crosses the wire in either direction of a response.
 * `last_checked_at`/`grace_ends_at` are `Y-m-d H:i:s` UTC strings or null; `grace_ends_at` is
 * non-null only in `grace`, because a deadline shown outside the grace window reads as a threat
 * that is not real.
 */
export interface LicenseStatus {
	state: LicenseState;
	active: boolean;
	masked_key: string;
	domain: string;
	last_checked_at: string | null;
	grace_ends_at: string | null;
}

/** `BookingsAdminController::customer()` - the manual booking body's customer block. */
export interface ManualBookingCustomer {
	name: string;
	email: string;
	phone?: string;
}

/** `BookingsAdminController::appointment()` - one chain segment. */
export interface ManualBookingSegment {
	service_id: number;
	resource_id?: number;
}

/** `BookingsAdminController::appointment()` - the appointment half of a manual booking body. */
export interface ManualBookingAppointment {
	start_utc: string;
	segments: ManualBookingSegment[];
	same_staff?: boolean;
}

/** `BookingsAdminController::event()` - the event half of a manual booking body. */
export interface ManualBookingEvent {
	occurrence_id: number;
	seats?: number;
	seat_ids?: number[];
}

/**
 * `POST /admin/bookings` body (`BookingsAdminController::parse()`) - exactly one of `appointment`
 * or `event`.
 */
export interface ManualBookingRequest {
	customer: ManualBookingCustomer;
	appointment?: ManualBookingAppointment;
	event?: ManualBookingEvent;
}

/**
 * A WP core user row, `view` context (`GET /wp/v2/users?search=`, WP-core namespace, not
 * `reservant/v1` - `api/client.ts`'s `apiFetch` namespace override) - only the two fields
 * `StaffScreen`'s (Task 16) user-search link needs; `view` context never carries `email` (that
 * needs `edit` context and `list_users`), which this SPA does not need either.
 */
export interface WpUser {
	id: number;
	name: string;
}

/** `AvailabilityAdminController::index()` - one feasible chain start time, in both zones. */
export interface AvailabilityStart {
	utc: string;
	local: string;
}

/**
 * `GET /admin/availability` response envelope for the appointment branch (`AvailabilityAdminController`'s
 * `occurrences()` branch, used for event services, has no client yet - the manual booking wizard only
 * ever chains appointment services).
 */
export interface AvailabilityResponse {
	granularity_min: number;
	starts: AvailabilityStart[];
}

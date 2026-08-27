<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The first half of the entitlement boundary: a route a feature OWNS is never
 * registered on a site without it, so WordPress answers its own `rest_no_route` 404 and there is
 * nothing to guard, nothing to forget and nothing to leak.
 *
 * A hidden screen over a live route is a rumour rather than a boundary, which is why this is tested
 * through real dispatch rather than by inspecting a registration array: the array is an
 * implementation detail, and a 404 is the thing a caller actually meets.
 *
 * The second half - an unentitled TYPE arriving in a shared route's body - is a controller check
 * answering 403 `feature_required`, and it lives in its own case below because it is a different
 * mechanism with a different status code.
 */
final class AdminRouteGatingTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		$this->licenseThisSite();
	}

	private function asAdmin(): void {
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
	}

	/** @param array<string, mixed> $params */
	private function get( string $route, array $params = array() ): \WP_REST_Response {
		$request = new \WP_REST_Request( 'GET', '/reservant/v1' . $route );
		foreach ( $params as $key => $value ) {
			$request->set_param( $key, $value );
		}
		return rest_do_request( $request );
	}

	public function test_an_events_route_is_not_registered_on_an_appointments_only_site(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'appointments' ) );

		$refused = $this->get( '/admin/occurrences' );

		self::assertSame( 404, $refused->get_status() );
		self::assertSame( 'rest_no_route', $refused->as_error()?->get_error_code() );
	}

	/**
	 * The control, and the half that makes the case above mean anything: the SAME route on a site
	 * that has bought events is ordinary.
	 */
	public function test_the_same_route_is_ordinary_on_a_site_that_bought_events(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'events' ) );

		// `service_id` is required by the route's own `args`, so it is supplied here: a 400 would
		// prove the route registered just as well, but only a 200 proves it WORKS, and the point of
		// this control is that entitlement changes nothing else about the route.
		$allowed = $this->get( '/admin/occurrences', array( 'service_id' => $this->eventServiceId() ) );

		self::assertSame( 200, $allowed->get_status() );
	}

	/** A minimal event service, so the occurrences route has something real to answer about. */
	private function eventServiceId(): int {
		$services = new \Reservant\Infrastructure\Db\ServiceRepository( $GLOBALS['wpdb'] );
		return $services->insert(
			array(
				'name'     => 'Season pass',
				'type'     => 'event',
				'capacity' => 30,
				'status'   => 'active',
			)
		);
	}

	/**
	 * Appointments own NO routes at all - they live in `/admin/services` with `type=appointment`,
	 * `/admin/availability` and `/admin/bookings`, every one of them shared - so an events-only site
	 * still registers all three. This is the case that makes the two-halved boundary necessary
	 * rather than tidy.
	 */
	public function test_a_shared_route_survives_a_packaging_that_owns_none_of_it(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'events' ) );

		self::assertSame( 200, $this->get( '/admin/bookings' )->get_status() );
		self::assertSame( 200, $this->get( '/admin/services' )->get_status() );
	}

	/**
	 * The floor: an unlicensed site keeps Bookings, whatever it has lost. The staff LISTING is on
	 * that floor too - the read survives while the occurrence routes, which events owns whole,
	 * disappear.
	 */
	public function test_the_floor_survives_an_empty_entitlement_set(): void {
		$this->asAdmin();
		$this->entitledTo( array() );

		self::assertSame( 200, $this->get( '/admin/bookings' )->get_status() );
		self::assertSame( 404, $this->get( '/admin/occurrences' )->get_status() );
		self::assertSame( 200, $this->get( '/admin/resources' )->get_status() );
	}

	/**
	 * Seat maps' half of the registration matrix. The entitled control lives in `AdminCatalogTest`,
	 * whose seat-map CRUD runs at full entitlement.
	 */
	public function test_the_seat_maps_admin_routes_are_withheld_without_the_addon(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'events' ) );

		$refused = $this->get( '/admin/seat-maps' );

		self::assertSame( 404, $refused->get_status() );
		self::assertSame( 'rest_no_route', $refused->as_error()?->get_error_code() );
	}

	/**
	 * Ticket 01's orphan rule at the route table: an addon slug without its module buys nothing,
	 * because `Entitlements::fromSlugs()` drops it on construction. A garbled plan produces a
	 * smaller working site, and the routes are where "smaller" has to be true - a dropped orphan
	 * whose routes still registered would be an addon this site runs without having bought its
	 * module.
	 */
	public function test_an_addon_without_its_module_registers_none_of_its_routes(): void {
		$this->asAdmin();

		$this->entitledTo( array( 'staff' ) );
		$orphanedStaff = new \WP_REST_Request( 'POST', '/reservant/v1/admin/resources' );
		$orphanedStaff->set_param( 'name', 'Sam' );
		self::assertSame( 404, rest_do_request( $orphanedStaff )->get_status() );

		$this->entitledTo( array( 'seat-maps' ) );
		self::assertSame( 404, $this->get( '/admin/seat-maps' )->get_status() );
	}

	/**
	 * The second half of the boundary, and the reason it has to exist at all.
	 *
	 * `/admin/services` is SHARED - appointments own no route of their own - so registration cannot
	 * withhold it, and the type arrives in the body where nothing checked it. 403 rather than 404,
	 * because the route genuinely exists and the owner asking can see it: a 404 here would tell an
	 * administrator their own endpoint had vanished.
	 */
	public function test_a_shared_route_refuses_an_unentitled_type_in_its_body(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'events' ) );

		$request = new \WP_REST_Request( 'POST', '/reservant/v1/admin/services' );
		$request->set_param( 'name', 'Haircut' );
		$request->set_param( 'type', 'appointment' );
		$refused = rest_do_request( $request );

		self::assertSame( 403, $refused->get_status() );
		self::assertSame( 'feature_required', $refused->get_data()['message'] );
	}

	/**
	 * The same check from the other side, because the boundary is per FEATURE (ticket 16's matrix):
	 * the case above proves a site without `appointments` cannot buy its way in through the body,
	 * and this one proves the same for `events` - on the packaging most sites will actually run,
	 * appointments alone.
	 */
	public function test_the_body_check_runs_both_ways_an_appointments_site_cannot_create_an_event(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'appointments' ) );

		$request = new \WP_REST_Request( 'POST', '/reservant/v1/admin/services' );
		$request->set_param( 'name', 'Season pass' );
		$request->set_param( 'type', 'event' );
		$request->set_param( 'capacity', 30 );
		$refused = rest_do_request( $request );

		self::assertSame( 403, $refused->get_status() );
		self::assertSame( 'feature_required', $refused->get_data()['message'] );
	}

	/** The control: the type this site DID buy goes through the same shared route untouched. */
	public function test_the_same_shared_route_accepts_the_type_the_site_bought(): void {
		$this->asAdmin();
		$this->entitledTo( array( 'events' ) );

		$request = new \WP_REST_Request( 'POST', '/reservant/v1/admin/services' );
		$request->set_param( 'name', 'Season pass' );
		$request->set_param( 'type', 'event' );
		$request->set_param( 'capacity', 30 );

		self::assertSame( 201, rest_do_request( $request )->get_status() );
	}

	/**
	 * The half of the body check that `create()` cannot cover: an EDIT is a second way to acquire a
	 * service of a type this site never bought, and it does not go through `create()` at all.
	 */
	public function test_an_edit_that_converts_a_service_into_an_unentitled_type_is_refused(): void {
		$this->asAdmin();
		$id = $this->eventServiceId();
		$this->entitledTo( array( 'events' ) );

		$request = new \WP_REST_Request( 'PUT', '/reservant/v1/admin/services/' . $id );
		$request->set_param( 'type', 'appointment' );
		$request->set_param( 'duration_min', 30 );
		$refused = rest_do_request( $request );

		self::assertSame( 403, $refused->get_status() );
		self::assertSame( 'feature_required', $refused->get_data()['message'] );
	}

	/**
	 * And the case that decides the rule is about CHANGE rather than presence.
	 *
	 * A site that has lost `appointments` still holds the appointment rows it made while entitled,
	 * and a lapse stops new sales rather than unwinding old ones. The Services
	 * drawer re-sends the whole field set on every save, `type` included - the same reason
	 * `switchesSeating()` is change-based - so a presence check would refuse every edit to such a
	 * row: renaming it, correcting its price, even deactivating it to stop it selling. The owner
	 * would be locked out of exactly the rows they most need to tidy up.
	 */
	public function test_an_edit_that_leaves_an_unentitled_row_at_its_own_type_is_allowed(): void {
		$this->asAdmin();
		$id = $this->appointmentServiceId();
		$this->entitledTo( array( 'events' ) );

		$request = new \WP_REST_Request( 'PUT', '/reservant/v1/admin/services/' . $id );
		$request->set_param( 'name', 'Haircut, renamed' );
		$request->set_param( 'type', 'appointment' );
		$edited = rest_do_request( $request );

		self::assertSame( 200, $edited->get_status(), (string) wp_json_encode( $edited->get_data() ) );
		self::assertSame( 'Haircut, renamed', $edited->get_data()['name'] );
	}

	/** A row of a type this site is no longer entitled to, written the way a licensed past wrote it. */
	private function appointmentServiceId(): int {
		$services = new \Reservant\Infrastructure\Db\ServiceRepository( $GLOBALS['wpdb'] );
		return $services->insert(
			array(
				'name'         => 'Haircut',
				'type'         => 'appointment',
				'duration_min' => 30,
				'status'       => 'active',
			)
		);
	}

	/**
	 * The staff LISTING is floor, not staff-owned. Losing a module removes the ability to make more
	 * of that type, never the record of what was sold - and these rows were sold:
	 * forty future bookings each name one of them. A 404 here would also strand the SPA's
	 * entitlement-or-loaded-rows rule, which needs the rows precisely when the entitlement is gone.
	 */
	public function test_a_lapsed_site_still_reads_the_staff_rows_it_made(): void {
		$this->asAdmin();
		( new \Reservant\Infrastructure\Db\ResourceRepository( $GLOBALS['wpdb'] ) )->insert( array( 'name' => 'Alex' ) );
		$this->entitledTo( array() );

		$listed = $this->get( '/admin/resources' );

		self::assertSame( 200, $listed->get_status(), (string) wp_json_encode( $listed->get_data() ) );
		self::assertContains( 'Alex', wp_list_pluck( $listed->get_data()['resources'], 'name' ) );
	}

	/**
	 * What the addon still owns on that same path: making MORE staff. The listing moved to the
	 * floor; every write verb stayed behind, so the boundary splits one route by verb - the only
	 * place it does.
	 */
	public function test_the_staff_write_verbs_stay_withheld_where_the_listing_is_floor(): void {
		$this->asAdmin();
		$alex = ( new \Reservant\Infrastructure\Db\ResourceRepository( $GLOBALS['wpdb'] ) )->insert( array( 'name' => 'Alex' ) );
		$this->entitledTo( array( 'appointments' ) );

		$created = new \WP_REST_Request( 'POST', '/reservant/v1/admin/resources' );
		$created->set_param( 'name', 'Sam' );
		$renamed = new \WP_REST_Request( 'PUT', '/reservant/v1/admin/resources/' . $alex );
		$renamed->set_param( 'name', 'Alexis' );

		self::assertSame( 404, rest_do_request( $created )->get_status() );
		self::assertSame( 404, rest_do_request( $renamed )->get_status() );
		self::assertSame( 404, rest_do_request( new \WP_REST_Request( 'DELETE', '/reservant/v1/admin/resources/' . $alex ) )->get_status() );
	}

	/**
	 * Why the floor listing publishes nothing about packaging: a site that never bought the addon
	 * lists exactly the implicit business member, and every site has that row (`Migrations::run()`
	 * writes it unconditionally). An empty list would say "no addon" and a missing route would say
	 * the same thing louder; one row that exists everywhere says nothing.
	 */
	public function test_a_site_that_never_bought_staff_lists_exactly_the_implicit_member(): void {
		$this->asAdmin();
		\Reservant\Infrastructure\Db\ImplicitResource::ensure( $GLOBALS['wpdb'] );
		$this->entitledTo( array( 'appointments' ) );

		$rows = $this->get( '/admin/resources', array( 'include_inactive' => 1 ) )->get_data()['resources'];

		self::assertCount( 1, $rows );
		self::assertTrue( \Reservant\Infrastructure\Db\ImplicitResource::isImplicit( (int) $rows[0]['id'] ) );
	}
}

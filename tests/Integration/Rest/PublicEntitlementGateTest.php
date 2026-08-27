<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The public side of the entitlement boundary, which refuses the same thing as the
 * admin side and says something different about it.
 *
 * To a customer an unlicensed event and a deleted one are the same fact. What this site bought is
 * not their business, and a `feature_required` in a public payload publishes the vendor's packaging
 * to anyone who curls the endpoint - so every refusal here is 404 `not_found`, never 403.
 *
 * The gate is the CATALOG rather than a check on each route: an unentitled type is simply not
 * listed, and the steps after it have nothing to walk to. `POST /holds` still carries a check of its
 * own, because a hand-written request can name a service the catalog never offered.
 */
final class PublicEntitlementGateTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		$this->licenseThisSite();
	}

	private function appointmentId(): int {
		return ( new ServiceRepository( $GLOBALS['wpdb'] ) )->insert(
			array( 'name' => 'Haircut', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'onsite' )
		);
	}

	private function eventId(): int {
		return ( new ServiceRepository( $GLOBALS['wpdb'] ) )->insert(
			array( 'name' => 'Season pass', 'type' => 'event', 'capacity' => 30, 'payment_mode' => 'onsite' )
		);
	}

	/** @param array<string, mixed> $params */
	private function get( string $route, array $params = array() ): \WP_REST_Response {
		$request = new \WP_REST_Request( 'GET', '/reservant/v1' . $route );
		foreach ( $params as $key => $value ) {
			$request->set_param( $key, $value );
		}
		return rest_do_request( $request );
	}

	public function test_the_catalog_omits_a_type_this_site_did_not_buy(): void {
		$this->appointmentId();
		$this->eventId();
		$this->entitledTo( array( 'events' ) );

		$names = wp_list_pluck( $this->get( '/services' )->get_data(), 'name' );

		self::assertContains( 'Season pass', $names );
		self::assertNotContains( 'Haircut', $names );
	}

	/**
	 * The second public door, and the one the widget's preselected-service path uses. A catalog that
	 * hides a row while `/services/{id}` still serves it is not a boundary, it is a slower way to
	 * find the same row.
	 */
	public function test_a_single_service_of_an_unentitled_type_is_not_found(): void {
		$id = $this->appointmentId();
		$this->entitledTo( array( 'events' ) );

		$refused = $this->get( '/services/' . $id );

		self::assertSame( 404, $refused->get_status() );
		self::assertSame( 'reservant_not_found', $refused->as_error()?->get_error_code() );
	}

	/** The control: the type this site DID buy is served by the same route, unchanged. */
	public function test_the_same_route_serves_the_type_the_site_bought(): void {
		$id = $this->eventId();
		$this->entitledTo( array( 'events' ) );

		self::assertSame( 200, $this->get( '/services/' . $id )->get_status() );
	}

	/**
	 * A hand-written request never saw the catalog, so the catalog cannot be the only gate. It is
	 * refused as `not_found` like everything else out here - the customer is told the thing is not
	 * there, which is exactly as true as it needs to be.
	 */
	public function test_a_hold_on_an_unentitled_type_is_refused_as_not_found(): void {
		$id = $this->appointmentId();
		$this->entitledTo( array( 'events' ) );

		$request = new \WP_REST_Request( 'POST', '/reservant/v1/holds' );
		$request->set_body_params(
			array(
				'customer'    => array( 'name' => 'Sam', 'email' => 'sam@example.com' ),
				'appointment' => array(
					'segments' => array( array( 'service_id' => $id ) ),
					'start_utc' => '2026-09-01 10:00:00',
				),
			)
		);
		$refused = rest_do_request( $request );

		self::assertSame( 404, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'not_found', $refused->get_data()['message'] );
	}

	/**
	 * Seat maps own `GET /occurrences/{id}/seats` outright, so it is withheld at REGISTRATION rather
	 * than answered - the only public route any feature owns.
	 */
	public function test_the_seats_route_is_withheld_without_the_seat_maps_addon(): void {
		$this->entitledTo( array( 'events' ) );

		$refused = $this->get( '/occurrences/1/seats' );

		self::assertSame( 404, $refused->get_status() );
		self::assertSame( 'rest_no_route', $refused->as_error()?->get_error_code() );
	}

	/**
	 * What a site with no entitlements sells, which is nothing at all.
	 *
	 * This is the entitlement axis on its own, and it is worth stating plainly because it reverses
	 * what P8 promised. `LicenseEnforcementTest` still holds that licence STATE never closes the
	 * public surface - an unlicensed site whose features are granted takes a booking end to end -
	 * and both facts are true, because they are answers to different questions. A lapse stops NEW
	 * sales; it leaves every booking already taken honoured, visible and
	 * cancellable, which is what that other class goes on proving.
	 */
	public function test_a_site_entitled_to_nothing_sells_nothing(): void {
		$this->appointmentId();
		$this->eventId();
		$this->entitledTo( array() );

		self::assertSame( array(), $this->get( '/services' )->get_data() );
	}

	/**
	 * And the control that tells the two 404s apart. With the addon the route EXISTS, so a missing
	 * occurrence is answered by the plugin's own `not_found` rather than by WordPress's routing.
	 * Same status, different speaker.
	 */
	public function test_the_seats_route_exists_with_the_addon_and_answers_for_itself(): void {
		$this->entitledTo( array( 'events', 'seat-maps' ) );

		$missing = $this->get( '/occurrences/999999/seats' );

		self::assertSame( 404, $missing->get_status() );
		self::assertSame( 'reservant_not_found', $missing->as_error()?->get_error_code() );
	}
}

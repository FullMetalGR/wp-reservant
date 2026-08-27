<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\EventRequest;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\HoldBooking;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The seating-switch guard on `PUT /admin/services/{id}`: an event uses a
 * seat map or plain capacity - never both, and it cannot switch once booked. Before this guard the
 * route accepted the switch in both directions against live bookings, and both produced the
 * forbidden both-modes-at-once state: adding a map to a booked capacity event made
 * `GET /occurrences/{id}/seats` answer a grid whose confirmed attendees hold no seat claims, and
 * removing the map orphaned every live claim while capacity-only bookings landed beside them on
 * the same occurrence.
 *
 * The guard is CHANGE-based, not presence-based (`ServicesAdminController::switchesSeating()` says
 * why the occurrences controller's presence-based capacity guard is the right shape THERE and the
 * wrong one here): the Services drawer re-sends the full field set on every save, so a bare
 * re-save of an unchanged form must pass, bookings or none. And it reads the section-2.1 BLOCKING
 * predicate, not `isReferenced()`: a service whose only bookings are cancelled or expired switches
 * freely, because a dead booking must not freeze the setting forever.
 */
final class AdminServiceSeatingSwitchTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		// Configuration writes need an active license (`Rest\Admin\AdminGuard::configureSite()`),
		// and `ReservantTestCase::set_up()` starts every test from "no license". This class is
		// about the seating guard, not the licensing gate - `LicenseEnforcementTest` owns that.
		$this->licenseThisSite();
	}

	// ---------------------------------------------------------------- request helpers

	private function asAdmin(): int {
		$id = self::factory()->user->create( array( 'role' => 'administrator' ) );
		wp_set_current_user( $id );
		return $id;
	}

	/** @param array<string, mixed> $params */
	private function request( string $method, string $route, array $params = array() ): \WP_REST_Response {
		$request = new \WP_REST_Request( $method, $route );
		foreach ( $params as $key => $value ) {
			$request->set_param( $key, $value );
		}
		return rest_do_request( $request );
	}

	/** @param array<string, mixed> $body */
	private function jsonRequest( string $method, string $route, array $body ): \WP_REST_Response {
		$request = new \WP_REST_Request( $method, $route );
		$request->set_body_params( $body );
		return rest_do_request( $request );
	}

	// ---------------------------------------------------------------- fixture helpers

	/** @return array<string, mixed> */
	private function createEventService( string $name, int $capacity ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array(
				'name'         => $name,
				'type'         => 'event',
				'capacity'     => $capacity,
				'payment_mode' => 'onsite',
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** @return array<string, mixed> */
	private function createSeatMappedService( string $name, int $seatMapId ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array(
				'name'         => $name,
				'type'         => 'event',
				'seat_map_id'  => $seatMapId,
				'payment_mode' => 'onsite',
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** @return array<string, mixed> */
	private function createSeatMap( string $name = 'Grid hall' ): array {
		$seats = array();
		for ( $row = 0; $row < 2; $row++ ) {
			for ( $col = 0; $col < 4; $col++ ) {
				$seats[] = array(
					'row' => $row,
					'col' => $col,
				);
			}
		}
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/seat-maps',
			array(
				'name'  => $name,
				'grid'  => array(
					'rows' => 2,
					'cols' => 4,
				),
				'zones' => array(),
				'seats' => $seats,
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** @return array<string, mixed> */
	private function createOccurrence( int $serviceId, ?int $capacity = null ): array {
		$body = array(
			'service_id' => $serviceId,
			'start_utc'  => $this->sql( 1, '18:00' ),
			'end_utc'    => $this->sql( 1, '20:00' ),
		);
		if ( null !== $capacity ) {
			$body['capacity'] = $capacity;
		}
		$response = $this->jsonRequest( 'POST', '/reservant/v1/admin/occurrences', $body );
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/**
	 * Books through the application layer, exactly as `AdminEventsTest::bookEventAdmin()` does -
	 * `$admin = true` lands `confirmed` with no hold, `$admin = false` lands an ordinary `pending`
	 * checkout hold whose expiry a test can then push into the past. Returns the booking uuid so a
	 * test can move the row through the dead statuses the guard must ignore.
	 *
	 * @param list<int> $seatIds
	 */
	private function bookEvent( int $occurrenceId, int $seats, array $seatIds = array(), bool $admin = true ): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Walk-in', 'walkin@example.com' ),
				null,
				new EventRequest( $occurrenceId, $seats, $seatIds ),
				$admin
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		return (string) $booking['uuid'];
	}

	// ---------------------------------------------------------------- the guard, both directions

	public function test_adding_a_seat_map_to_a_booked_capacity_event_is_refused_and_leaves_the_row_unchanged(): void {
		$this->asAdmin();
		$service = $this->createEventService( 'Gala', 8 );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );
		$map = $this->createSeatMap();

		$refused = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$service['id']}", array( 'seat_map_id' => $map['id'] ) );
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'seating_locked', $refused->get_data()['message'] );

		$fetched = $this->request( 'GET', "/reservant/v1/admin/services/{$service['id']}" );
		self::assertNull( $fetched->get_data()['seat_map_id'] );
		// The presenter tells the drawer why its seat map control is locked.
		self::assertTrue( $fetched->get_data()['has_active_bookings'] );
	}

	public function test_removing_the_map_from_a_booked_grid_event_is_refused_too(): void {
		$this->asAdmin();
		$map        = $this->createSeatMap();
		$service    = $this->createSeatMappedService( 'Recital', (int) $map['id'] );
		$occurrence = $this->createOccurrence( (int) $service['id'] );
		$this->bookEvent( (int) $occurrence['id'], 1, array( (int) $map['seats'][0]['id'] ) );

		// The exact body the live defect accepted: map off, plain capacity on, one PUT.
		$refused = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'seat_map_id' => null, 'capacity' => 8 )
		);
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'seating_locked', $refused->get_data()['message'] );

		$fetched = $this->request( 'GET', "/reservant/v1/admin/services/{$service['id']}" );
		self::assertSame( (int) $map['id'], $fetched->get_data()['seat_map_id'] );
	}

	public function test_swapping_one_map_for_another_on_a_booked_grid_event_is_a_switch_as_well(): void {
		$this->asAdmin();
		$map     = $this->createSeatMap( 'Old hall' );
		$rival   = $this->createSeatMap( 'New hall' );
		$service = $this->createSeatMappedService( 'Opera', (int) $map['id'] );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'] )['id'], 1, array( (int) $map['seats'][0]['id'] ) );

		$refused = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$service['id']}", array( 'seat_map_id' => $rival['id'] ) );
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'seating_locked', $refused->get_data()['message'] );
	}

	// ---------------------------------------------------------------- what must still pass

	/**
	 * The drawer re-sends the FULL field set on every save (`ServicesScreen::toPatch()`), so a
	 * booked event's ordinary edits arrive with `seat_map_id` in the body every time. Same value =
	 * no switch = no refusal - this is the case that forces the guard to be change-based.
	 */
	public function test_resending_the_same_seat_map_id_on_a_booked_event_succeeds(): void {
		$this->asAdmin();
		$map     = $this->createSeatMap();
		$service = $this->createSeatMappedService( 'Recital', (int) $map['id'] );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'] )['id'], 1, array( (int) $map['seats'][0]['id'] ) );

		$saved = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'name' => 'Recital (renamed)', 'seat_map_id' => $map['id'] )
		);
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( 'Recital (renamed)', $saved->get_data()['name'] );
		self::assertSame( (int) $map['id'], $saved->get_data()['seat_map_id'] );
	}

	/** The capacity-only mirror of the test above: `null` re-sent over `null` is not a switch either. */
	public function test_resending_a_null_seat_map_id_on_a_booked_capacity_event_succeeds(): void {
		$this->asAdmin();
		$service = $this->createEventService( 'Gala', 8 );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );

		$saved = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'seat_map_id' => null, 'capacity' => 12 )
		);
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( 12, $saved->get_data()['capacity'] );
		self::assertNull( $saved->get_data()['seat_map_id'] );
	}

	public function test_switching_is_allowed_when_the_event_has_no_bookings_at_all(): void {
		$this->asAdmin();
		$service = $this->createEventService( 'Gala', 8 );
		$this->createOccurrence( (int) $service['id'], 8 );
		$map = $this->createSeatMap();

		$saved = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$service['id']}", array( 'seat_map_id' => $map['id'] ) );
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( (int) $map['id'], $saved->get_data()['seat_map_id'] );
		self::assertFalse( $saved->get_data()['has_active_bookings'] );
	}

	/**
	 * A dead booking must not freeze the setting forever: the guard reads the section-2.1 blocking
	 * predicate (`ServiceRepository::hasActiveBookings()`), not `isReferenced()` - which stays
	 * true for any booking that ever existed and would make this exact edit impossible for good.
	 */
	public function test_switching_is_allowed_again_once_the_only_booking_is_cancelled(): void {
		global $wpdb;
		$this->asAdmin();
		$service = $this->createEventService( 'Gala', 8 );
		$uuid    = $this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'status' => 'cancelled' ), array( 'uuid' => $uuid ) );
		$map = $this->createSeatMap();

		$saved = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$service['id']}", array( 'seat_map_id' => $map['id'] ) );
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( (int) $map['id'], $saved->get_data()['seat_map_id'] );
		self::assertFalse( $saved->get_data()['has_active_bookings'] );
	}

	/**
	 * The other dead shape: a hold whose TTL has lapsed frees the setting BY TIME COMPARISON, in
	 * the query - no sweeper has run here, the row still says `pending`.
	 */
	public function test_switching_is_allowed_again_once_the_only_hold_has_expired(): void {
		global $wpdb;
		$this->asAdmin();
		$service = $this->createEventService( 'Gala', 8 );
		$uuid    = $this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2, array(), false );
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'hold_expires_at' => '2000-01-01 00:00:00' ), array( 'uuid' => $uuid ) );
		$map = $this->createSeatMap();

		$saved = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$service['id']}", array( 'seat_map_id' => $map['id'] ) );
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( (int) $map['id'], $saved->get_data()['seat_map_id'] );
	}

	// ---------------------------------------------------------------- the presenter's flag

	public function test_the_listing_marks_exactly_the_services_with_blocking_bookings(): void {
		$this->asAdmin();
		$booked = $this->createEventService( 'Gala', 8 );
		$this->bookEvent( (int) $this->createOccurrence( (int) $booked['id'], 8 )['id'], 2 );
		$idle = $this->createEventService( 'Recital', 12 );

		$listing = $this->request( 'GET', '/reservant/v1/admin/services' );
		self::assertSame( 200, $listing->get_status() );
		$byId = array_column( $listing->get_data()['services'], 'has_active_bookings', 'id' );
		self::assertTrue( $byId[ (int) $booked['id'] ] );
		self::assertFalse( $byId[ (int) $idle['id'] ] );
	}
}

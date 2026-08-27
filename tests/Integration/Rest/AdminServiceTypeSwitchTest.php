<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Application\Dto\AppointmentRequest;
use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\EventRequest;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\Dto\SegmentChoice;
use Reservant\Application\HoldBooking;
use Reservant\Domain\Availability\AvailabilityRule;
use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The type-switch guard on `PUT /admin/services/{id}`, the sibling of the seating-switch guard
 * that `AdminServiceSeatingSwitchTest` covers. A service carrying live bookings may not change
 * `type`, in either direction, and is refused with 409 `type_locked`.
 *
 * Before this guard the route accepted the change outright. Turning a booked event into an
 * appointment left its occurrences, and every booking item claiming a place on them, hanging off a
 * service that no longer has dates; the reverse left items holding a resource on a service that no
 * longer generates slots. Neither is recoverable by editing the row back, because the bookings in
 * between were taken against a shape that no longer exists.
 *
 * Shares the seating guard's two deliberate choices, and for the same reasons spelled out in
 * `ServicesAdminController::switchesType()`: it is CHANGE-based, so the drawer's full-field re-save
 * of an unchanged form always passes, and it reads the section-2.1 BLOCKING predicate, so a
 * cancelled or expired booking never freezes the field.
 */
final class AdminServiceTypeSwitchTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		// Configuration writes need an active license (`Rest\Admin\AdminGuard::configureSite()`).
		// This class is about the type guard, not the licensing gate.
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

	/**
	 * @param array<string, mixed> $extra
	 * @return array<string, mixed>
	 */
	private function createService( array $extra ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array( 'payment_mode' => 'onsite' ) + $extra
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** @return array<string, mixed> */
	private function createOccurrence( int $serviceId, int $capacity ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/occurrences',
			array(
				'service_id' => $serviceId,
				'start_utc'  => $this->sql( 1, '18:00' ),
				'end_utc'    => $this->sql( 1, '20:00' ),
				'capacity'   => $capacity,
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** Staffs an appointment service well enough for the slot generator to answer, and returns the resource id. */
	private function staffFor( int $serviceId ): int {
		global $wpdb;
		$resources = new ResourceRepository( $wpdb );
		$avail     = new AvailabilityRepository( $wpdb );
		$staffId   = $resources->insert( array( 'name' => 'Alex' ) );
		$resources->linkService( $serviceId, $staffId );
		foreach ( range( 1, 7 ) as $weekday ) {
			$avail->insertRule( $staffId, new AvailabilityRule( $weekday, '09:00', '17:00' ) );
		}
		return $staffId;
	}

	/** Books one place on an occurrence as an admin - lands `confirmed`, no hold. Answers the uuid. */
	private function bookEvent( int $occurrenceId, int $seats ): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Walk-in', 'walkin@example.com' ),
				null,
				new EventRequest( $occurrenceId, $seats, array() ),
				true
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		return (string) $booking['uuid'];
	}

	/** Books one appointment as an admin. Answers the uuid. */
	private function bookAppointment( int $serviceId, int $staffId ): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Maria', 'maria@example.com' ),
				new AppointmentRequest( $this->utc( 1, '09:00' ), array( new SegmentChoice( $serviceId, $staffId ) ) ),
				null,
				true
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		return (string) $booking['uuid'];
	}

	// ---------------------------------------------------------------- the guard, both directions

	public function test_turning_a_booked_event_into_an_appointment_is_refused_and_leaves_the_row_unchanged(): void {
		$this->asAdmin();
		$service = $this->createService( array( 'name' => 'Gala', 'type' => 'event', 'capacity' => 8 ) );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );

		// `duration_min` rides along because the merged record has to survive
		// `validateBusinessRules()` first: without it the refusal would be a 400 about the missing
		// duration, and the guard under test would never run.
		$refused = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'appointment', 'duration_min' => 30 )
		);
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'type_locked', $refused->get_data()['message'] );

		$fetched = $this->request( 'GET', "/reservant/v1/admin/services/{$service['id']}" );
		self::assertSame( 'event', $fetched->get_data()['type'] );
		self::assertTrue( $fetched->get_data()['has_active_bookings'] );
	}

	public function test_turning_a_booked_appointment_into_an_event_is_refused_too(): void {
		$this->asAdmin();
		$service = $this->createService( array( 'name' => 'Consultation', 'type' => 'appointment', 'duration_min' => 30 ) );
		$this->bookAppointment( (int) $service['id'], $this->staffFor( (int) $service['id'] ) );

		$refused = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'event', 'capacity' => 10 )
		);
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'type_locked', $refused->get_data()['message'] );
		self::assertSame( 'appointment', $this->request( 'GET', "/reservant/v1/admin/services/{$service['id']}" )->get_data()['type'] );
	}

	/**
	 * The type wins the message when a patch changes both. Its sentence is the one that explains
	 * the refusal, and a caller told only about seating would re-send the same type change.
	 */
	public function test_a_patch_changing_both_type_and_seating_is_refused_as_a_type_switch(): void {
		$this->asAdmin();
		$map     = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/seat-maps',
			array(
				'name'  => 'Grid hall',
				'grid'  => array(
					'rows' => 1,
					'cols' => 8,
				),
				'zones' => array(),
				'seats' => array_map(
					static fn ( int $col ): array => array(
						'row' => 0,
						'col' => $col,
					),
					range( 0, 7 )
				),
			)
		)->get_data();
		$service = $this->createService( array( 'name' => 'Recital', 'type' => 'event', 'seat_map_id' => $map['id'] ) );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 1 );

		$refused = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'appointment', 'duration_min' => 30, 'seat_map_id' => null )
		);
		self::assertSame( 409, $refused->get_status(), (string) wp_json_encode( $refused->get_data() ) );
		self::assertSame( 'type_locked', $refused->get_data()['message'] );
	}

	// ---------------------------------------------------------------- what the guard must NOT refuse

	public function test_resending_the_same_type_on_a_booked_service_succeeds(): void {
		$this->asAdmin();
		$service = $this->createService( array( 'name' => 'Gala', 'type' => 'event', 'capacity' => 8 ) );
		$this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );

		// Exactly what the drawer sends on a bare re-save: the full field set, type included.
		$saved = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'event', 'name' => 'Gala Evening', 'capacity' => 8 )
		);
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( 'Gala Evening', $saved->get_data()['name'] );
	}

	public function test_the_type_switches_freely_when_the_service_has_no_bookings(): void {
		$this->asAdmin();
		$service = $this->createService( array( 'name' => 'Gala', 'type' => 'event', 'capacity' => 8 ) );

		$saved = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'appointment', 'duration_min' => 30 )
		);
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( 'appointment', $saved->get_data()['type'] );
		self::assertFalse( $saved->get_data()['has_active_bookings'] );
	}

	public function test_the_type_switches_again_once_the_only_booking_is_cancelled(): void {
		global $wpdb;
		$this->asAdmin();
		$service = $this->createService( array( 'name' => 'Gala', 'type' => 'event', 'capacity' => 8 ) );
		$uuid    = $this->bookEvent( (int) $this->createOccurrence( (int) $service['id'], 8 )['id'], 2 );
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'status' => 'cancelled' ), array( 'uuid' => $uuid ) );

		$saved = $this->jsonRequest(
			'PUT',
			"/reservant/v1/admin/services/{$service['id']}",
			array( 'type' => 'appointment', 'duration_min' => 30 )
		);
		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( 'appointment', $saved->get_data()['type'] );
	}
}

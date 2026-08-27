<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Domain\Availability\AvailabilityRule;
use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The `type` parameter on `GET /admin/bookings` - the server half of the bookings screen's
 * segmented type control.
 *
 * The list is paged server-side, so the type cut has to happen in the query: a client dropping
 * event rows out of one page would leave `total`, and the pager built from it, counting bookings
 * the owner can never reach. No schema supports the parameter and none is needed -
 * `booking_items.occurrence_id` is non-null exactly for event items, and `HoldRequest` permits
 * exactly one of appointment or event, so a booking has one unambiguous type.
 */
final class AdminBookingsTypeFilterTest extends ReservantTestCase {

	private int $cutId;
	private int $galaId;
	private int $staffId;
	private int $occurrenceId;

	public function set_up(): void {
		parent::set_up();
		global $wpdb;

		$services  = new ServiceRepository( $wpdb );
		$resources = new ResourceRepository( $wpdb );
		$avail     = new AvailabilityRepository( $wpdb );

		$this->cutId   = $services->insert( array( 'name' => 'Cut', 'type' => 'appointment', 'duration_min' => 30, 'price_minor' => 2000, 'payment_mode' => 'onsite' ) );
		$this->staffId = $resources->insert( array( 'name' => 'Alex' ) );
		$resources->linkService( $this->cutId, $this->staffId );
		foreach ( range( 1, 7 ) as $weekday ) {
			$avail->insertRule( $this->staffId, new AvailabilityRule( $weekday, '09:00', '17:00' ) );
		}

		$this->galaId       = $services->insert( array( 'name' => 'Gala', 'type' => 'event', 'price_minor' => 1500, 'payment_mode' => 'onsite', 'capacity' => 10 ) );
		$this->occurrenceId = ( new OccurrenceRepository( $wpdb ) )->insert(
			array( 'service_id' => $this->galaId, 'start_utc' => $this->sql( 3, '18:00' ), 'end_utc' => $this->sql( 3, '20:00' ), 'capacity' => 10 )
		);
	}

	private function asAdmin(): void {
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
	}

	/** @param array<string, mixed> $params */
	private function listBookings( array $params = array() ): \WP_REST_Response {
		$request = new \WP_REST_Request( 'GET', '/reservant/v1/admin/bookings' );
		foreach ( $params as $key => $value ) {
			$request->set_param( $key, $value );
		}
		return rest_do_request( $request );
	}

	/** One confirmed appointment booking through the manual-booking route. */
	private function appointmentBooking( string $startUtc ): string {
		$request = new \WP_REST_Request( 'POST', '/reservant/v1/admin/bookings' );
		$request->set_body_params(
			array(
				'customer'    => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
				'appointment' => array( 'start_utc' => $startUtc, 'segments' => array( array( 'service_id' => $this->cutId, 'resource_id' => $this->staffId ) ) ),
			)
		);
		$response = rest_do_request( $request );
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		return (string) $response->get_data()['uuid'];
	}

	/** One confirmed event booking against the seeded occurrence, same route. */
	private function eventBooking( string $email ): string {
		$request = new \WP_REST_Request( 'POST', '/reservant/v1/admin/bookings' );
		$request->set_body_params(
			array(
				'customer' => array( 'name' => 'Ticket holder', 'email' => $email ),
				'event'    => array( 'occurrence_id' => $this->occurrenceId, 'seats' => 1 ),
			)
		);
		$response = rest_do_request( $request );
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		return (string) $response->get_data()['uuid'];
	}

	public function test_type_narrows_the_list_and_total_stays_honest_across_pages(): void {
		$this->asAdmin();
		$appointment = $this->appointmentBooking( $this->sql( 1, '10:00' ) );
		$this->eventBooking( 'first@example.com' );
		$this->eventBooking( 'second@example.com' );

		// Two event bookings on a one-row page: `total` must count the filtered set, not the page
		// and not the whole table - that number is what the pager is built from.
		$events = $this->listBookings( array( 'type' => 'event', 'per_page' => 1 ) );
		self::assertSame( 200, $events->get_status() );
		$data = $events->get_data();
		self::assertSame( 2, $data['total'] );
		self::assertCount( 1, $data['bookings'] );
		foreach ( $data['bookings'][0]['items'] as $item ) {
			self::assertNotNull( $item['occurrence_id'], 'Every item of an event booking claims an occurrence.' );
		}

		$appointments = $this->listBookings( array( 'type' => 'appointment' ) );
		self::assertSame( 1, $appointments->get_data()['total'] );
		self::assertSame( $appointment, $appointments->get_data()['bookings'][0]['uuid'] );
		self::assertNull( $appointments->get_data()['bookings'][0]['items'][0]['occurrence_id'] );

		// No type sends nothing, and nothing filters nothing.
		self::assertSame( 3, $this->listBookings()->get_data()['total'] );
	}

	public function test_a_type_the_catalog_does_not_know_is_refused(): void {
		$this->asAdmin();
		$response = $this->listBookings( array( 'type' => 'banquet' ) );
		self::assertSame( 400, $response->get_status() );
	}
}

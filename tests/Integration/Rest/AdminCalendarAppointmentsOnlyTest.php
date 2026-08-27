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
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * `GET /admin/calendar` sends event attendance ONCE, in `occurrences` - never again as booking
 * blocks.
 *
 * The window's `occurrences` list already carries every event sitting with its capacity and its
 * remaining seats, so a `bookings` entry per attending booking repeats the same sitting as a
 * stack of blocks - one per booking - on top of the occurrence block the grid already draws.
 * `calendarRows()` therefore keeps only appointment items: `booking_items.occurrence_id` is
 * non-null exactly for event items, and `HoldRequest` enforces one type per booking, so the
 * `WHERE i.occurrence_id IS NULL` scope loses nothing that belongs on the grid.
 */
final class AdminCalendarAppointmentsOnlyTest extends ReservantTestCase {

	private int $cutId;
	private int $staffId;
	private int $occurrenceId;

	public function set_up(): void {
		parent::set_up();
		global $wpdb;

		Capabilities::sync();

		$services  = new ServiceRepository( $wpdb );
		$resources = new ResourceRepository( $wpdb );
		$avail     = new AvailabilityRepository( $wpdb );

		$this->cutId   = $services->insert( array( 'name' => 'Cut', 'type' => 'appointment', 'duration_min' => 30, 'price_minor' => 2000, 'payment_mode' => 'onsite' ) );
		$this->staffId = $resources->insert( array( 'name' => 'Alex' ) );
		$resources->linkService( $this->cutId, $this->staffId );
		foreach ( range( 1, 7 ) as $weekday ) {
			$avail->insertRule( $this->staffId, new AvailabilityRule( $weekday, '09:00', '17:00' ) );
		}

		$eventId            = $services->insert( array( 'name' => 'Seminar', 'type' => 'event', 'capacity' => 5, 'price_minor' => 3000, 'payment_mode' => 'onsite' ) );
		$this->occurrenceId = ( new OccurrenceRepository( $wpdb ) )->insert(
			array(
				'service_id' => $eventId,
				'start_utc'  => $this->sql( 1, '18:00' ),
				'end_utc'    => $this->sql( 1, '20:00' ),
				'capacity'   => 5,
			)
		);

		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
	}

	// ---------------------------------------------------------------- helpers

	private function confirmedAppointment(): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Appointment customer', 'appointment@example.com' ),
				new AppointmentRequest( $this->utc( 1, '09:00' ), array( new SegmentChoice( $this->cutId, $this->staffId ) ) )
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		$uuid    = (string) $booking['uuid'];
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'status' => 'confirmed' ), array( 'uuid' => $uuid ) );
		return $uuid;
	}

	/** Admin mode: lands `confirmed` with no hold, the `AdminEventsTest` fixture technique. */
	private function confirmedEventBooking(): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Event customer', 'event@example.com' ),
				null,
				new EventRequest( $this->occurrenceId, 2 ),
				true
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		return (string) $booking['uuid'];
	}

	/** @return array<string, mixed> */
	private function calendar(): array {
		$request = new \WP_REST_Request( 'GET', '/reservant/v1/admin/calendar' );
		$request->set_param( 'from', $this->utc( 1 )->format( 'Y-m-d' ) );
		$request->set_param( 'to', $this->utc( 2 )->format( 'Y-m-d' ) );
		$response = rest_do_request( $request );
		self::assertSame( 200, $response->get_status() );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	// ---------------------------------------------------------------- the scope

	public function test_the_calendar_lists_an_event_booking_in_occurrences_only(): void {
		$appointmentUuid = $this->confirmedAppointment();
		$eventUuid       = $this->confirmedEventBooking();

		$data  = $this->calendar();
		$uuids = array_column( $data['bookings'], 'uuid' );

		self::assertContains( $appointmentUuid, $uuids );
		self::assertNotContains(
			$eventUuid,
			$uuids,
			'An event booking must reach the calendar through its occurrence, not as booking blocks.'
		);

		// The sitting itself still reaches the grid, seats spoken for and all.
		$ids = array_column( $data['occurrences'], 'id' );
		self::assertContains( $this->occurrenceId, $ids );
		$occurrence = $data['occurrences'][ array_search( $this->occurrenceId, $ids, true ) ];
		self::assertSame( 3, $occurrence['remaining'], 'capacity 5 minus the 2 seats the event booking holds' );
	}
}

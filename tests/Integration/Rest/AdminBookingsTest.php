<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Application\Dto\AppointmentRequest;
use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\Dto\SegmentChoice;
use Reservant\Application\HoldBooking;
use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\OccurrenceRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Domain\Availability\AvailabilityRule;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * `reservant/v1/admin/bookings` and `admin/availability`: permission matrix,
 * search, the manual booking drawer, the approve/reject/cancel/outcome transitions, and the
 * differential property between `GET /admin/availability` and an admin hold.
 */
final class AdminBookingsTest extends ReservantTestCase {

	private int $cutId;
	private int $staffA;
	private int $staffB;

	public function set_up(): void {
		parent::set_up();
		global $wpdb;

		Capabilities::sync(); // The `reservant_staff` role must exist before a test assigns it.

		$services  = new ServiceRepository( $wpdb );
		$resources = new ResourceRepository( $wpdb );
		$avail     = new AvailabilityRepository( $wpdb );

		$this->cutId  = $services->insert( array( 'name' => 'Cut', 'type' => 'appointment', 'duration_min' => 30, 'price_minor' => 2000, 'payment_mode' => 'onsite' ) );
		$this->staffA = $resources->insert( array( 'name' => 'Alex' ) );
		$this->staffB = $resources->insert( array( 'name' => 'Bella' ) );
		foreach ( array( $this->staffA, $this->staffB ) as $staff ) {
			$resources->linkService( $this->cutId, $staff );
			foreach ( range( 1, 7 ) as $weekday ) {
				$avail->insertRule( $staff, new AvailabilityRule( $weekday, '09:00', '17:00' ) );
			}
		}
	}

	// ---------------------------------------------------------------- helpers

	private function asAdmin(): int {
		$id = self::factory()->user->create( array( 'role' => 'administrator' ) );
		wp_set_current_user( $id );
		return $id;
	}

	/** A `reservant_staff` user, optionally linked to a resource of their own. */
	private function asStaff( ?int $ownResourceId = null ): int {
		global $wpdb;
		$id = self::factory()->user->create( array( 'role' => 'reservant_staff' ) );
		if ( null !== $ownResourceId ) {
			$wpdb->update( "{$wpdb->prefix}reservant_resources", array( 'wp_user_id' => $id ), array( 'id' => $ownResourceId ) );
		}
		wp_set_current_user( $id );
		return $id;
	}

	private function asSubscriber(): int {
		$id = self::factory()->user->create( array( 'role' => 'subscriber' ) );
		wp_set_current_user( $id );
		return $id;
	}

	private function asAnonymous(): void {
		wp_set_current_user( 0 );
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

	/** @return array<string, mixed> the manual-booking 201 payload */
	private function manualBooking( string $startUtc, int $serviceId, ?int $resourceId = null ): array {
		$segment = array( 'service_id' => $serviceId );
		if ( null !== $resourceId ) {
			$segment['resource_id'] = $resourceId;
		}
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/bookings',
			array(
				'customer'    => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
				'appointment' => array( 'start_utc' => $startUtc, 'segments' => array( $segment ) ),
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** A held (pending) customer booking through the ordinary, non-admin path. */
	private function customerHold( \DateTimeImmutable $start, int $serviceId, int $resourceId ): string {
		global $wpdb;
		$booking = HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Customer', 'customer@example.com' ),
				new AppointmentRequest( $start, array( new SegmentChoice( $serviceId, $resourceId ) ) )
			),
			new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) )
		);
		return (string) $booking['uuid'];
	}

	private function forceExpired( string $uuid ): void {
		global $wpdb;
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'hold_expires_at' => '2000-01-01 00:00:00' ), array( 'uuid' => $uuid ) );
	}

	// ---------------------------------------------------------------- permission matrix

	/**
	 * Every admin bookings route x {no auth, subscriber, staff, manager}: 401 with no session, 403
	 * for a logged-in user lacking the capability, 200/201 for whoever holds it.
	 */
	public function test_permission_matrix_for_admin_bookings_routes(): void {
		$held = $this->customerHold( $this->utc( 1, '09:00' ), $this->cutId, $this->staffA );

		// GET /admin/bookings (reservant_manage_bookings only).
		$this->asAnonymous();
		self::assertSame( 401, $this->request( 'GET', '/reservant/v1/admin/bookings' )->get_status() );
		$this->asSubscriber();
		self::assertSame( 403, $this->request( 'GET', '/reservant/v1/admin/bookings' )->get_status() );
		$this->asStaff();
		self::assertSame( 403, $this->request( 'GET', '/reservant/v1/admin/bookings' )->get_status() );
		$this->asAdmin();
		self::assertSame( 200, $this->request( 'GET', '/reservant/v1/admin/bookings' )->get_status() );

		// GET /admin/bookings/{uuid}.
		$this->asAnonymous();
		self::assertSame( 401, $this->request( 'GET', "/reservant/v1/admin/bookings/{$held}" )->get_status() );
		$this->asSubscriber();
		self::assertSame( 403, $this->request( 'GET', "/reservant/v1/admin/bookings/{$held}" )->get_status() );
		$this->asAdmin();
		self::assertSame( 200, $this->request( 'GET', "/reservant/v1/admin/bookings/{$held}" )->get_status() );

		// POST /admin/bookings (manual booking): manager only.
		$this->asAnonymous();
		self::assertSame( 401, $this->jsonRequest( 'POST', '/reservant/v1/admin/bookings', array() )->get_status() );
		$this->asStaff();
		self::assertSame( 403, $this->jsonRequest( 'POST', '/reservant/v1/admin/bookings', array() )->get_status() );

		// POST .../cancel, /no_show, /complete: manager only, staff forbidden.
		foreach ( array( 'cancel', 'no_show', 'complete' ) as $action ) {
			$this->asAnonymous();
			self::assertSame( 401, $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$held}/{$action}", array() )->get_status(), $action );
			$this->asSubscriber();
			self::assertSame( 403, $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$held}/{$action}", array() )->get_status(), $action );
			$this->asStaff();
			self::assertSame( 403, $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$held}/{$action}", array() )->get_status(), $action );
		}

		// POST .../approve, /reject: reservant_approve_bookings suffices (staff has it), but a
		// subscriber and an anonymous caller are still refused at the capability gate itself.
		foreach ( array( 'approve', 'reject' ) as $action ) {
			$this->asAnonymous();
			self::assertSame( 401, $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$held}/{$action}", array() )->get_status(), $action );
			$this->asSubscriber();
			self::assertSame( 403, $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$held}/{$action}", array() )->get_status(), $action );
		}
	}

	/** GET /admin/availability shares the calendar's capability gate. */
	public function test_permission_matrix_for_admin_availability(): void {
		$params = array(
			'items' => wp_json_encode( array( array( 'service_id' => $this->cutId ) ) ),
			'from'  => $this->utc( 1 )->format( 'Y-m-d' ),
			'to'    => $this->utc( 2 )->format( 'Y-m-d' ),
		);

		$this->asAnonymous();
		self::assertSame( 401, $this->request( 'GET', '/reservant/v1/admin/availability', $params )->get_status() );
		$this->asSubscriber();
		self::assertSame( 403, $this->request( 'GET', '/reservant/v1/admin/availability', $params )->get_status() );
		$this->asStaff(); // reservant_view_own_calendar suffices.
		self::assertSame( 200, $this->request( 'GET', '/reservant/v1/admin/availability', $params )->get_status() );
		$this->asAdmin();
		self::assertSame( 200, $this->request( 'GET', '/reservant/v1/admin/availability', $params )->get_status() );
	}

	// ---------------------------------------------------------------- search

	public function test_search_filters_by_status_and_customer_text(): void {
		$this->asAdmin();
		$pending = $this->customerHold( $this->utc( 1, '09:00' ), $this->cutId, $this->staffA );

		global $wpdb;
		$wpdb->update( "{$wpdb->prefix}reservant_bookings", array( 'customer_name' => 'Zoe Zephyr' ), array( 'uuid' => $pending ) );

		$this->manualBooking( $this->sql( 1, '11:00' ), $this->cutId, $this->staffB ); // confirmed, "Walk-in".

		$byStatus = $this->request( 'GET', '/reservant/v1/admin/bookings', array( 'status' => 'pending' ) );
		self::assertSame( 200, $byStatus->get_status() );
		$data = $byStatus->get_data();
		self::assertSame( 1, $data['total'] );
		self::assertSame( $pending, $data['bookings'][0]['uuid'] );

		$byText = $this->request( 'GET', '/reservant/v1/admin/bookings', array( 'search' => 'zephyr' ) );
		self::assertSame( 1, $byText->get_data()['total'] );
		self::assertSame( $pending, $byText->get_data()['bookings'][0]['uuid'] );

		// Blocking-agnostic: with no filter, both the pending hold and the confirmed walk-in show.
		$all = $this->request( 'GET', '/reservant/v1/admin/bookings' );
		self::assertSame( 2, $all->get_data()['total'] );

		// The join names each item's service/resource, and the manage token never leaks.
		$item = $byStatus->get_data()['bookings'][0]['items'][0];
		self::assertSame( 'Cut', $item['service_name'] );
		self::assertSame( 'Alex', $item['resource_name'] );
		self::assertArrayNotHasKey( 'manage_token_hash', $byStatus->get_data()['bookings'][0] );
	}

	// ---------------------------------------------------------------- manual booking

	public function test_manual_booking_inside_lead_time_succeeds_and_omits_manage_token(): void {
		global $wpdb;
		// 30 days' notice - the ordinary customer path would refuse a start only 8 days out.
		$farAheadId = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'Bespoke', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'onsite', 'lead_time_min' => 43200 )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $farAheadId, $this->staffA );

		$this->asAdmin();
		$customerRefused = $this->jsonRequest(
			'POST',
			'/reservant/v1/holds',
			array(
				'customer'    => array( 'name' => 'M', 'email' => 'm@example.com' ),
				'appointment' => array( 'start_utc' => $this->sql( 1, '09:00' ), 'segments' => array( array( 'service_id' => $farAheadId, 'resource_id' => $this->staffA ) ) ),
			)
		);
		self::assertSame( 409, $customerRefused->get_status() );
		self::assertSame( 'lead_time', $customerRefused->get_data()['message'] );

		$created = $this->manualBooking( $this->sql( 1, '09:00' ), $farAheadId, $this->staffA );
		self::assertSame( 'confirmed', $created['status'] );
		self::assertArrayNotHasKey( 'manage_token', $created );
		self::assertArrayNotHasKey( 'manage_token_hash', $created );

		// The audit trail attributes the create to the real WP user via a distinctly-named row
		// (`admin_create_by`), never colliding with HoldBooking's own system-tagged
		// `admin`/`admin_create` row - two different rows, two different meanings.
		$user   = wp_get_current_user();
		$audit  = $this->request( 'GET', "/reservant/v1/admin/bookings/{$created['uuid']}" )->get_data()['audit'];
		$byAction = array_column( $audit, 'actor', 'action' );
		self::assertSame( 'admin', $byAction['admin_create'] );
		self::assertSame( $user->user_login, $byAction['admin_create_by'] );
	}

	public function test_manual_booking_rejects_a_malformed_body(): void {
		$this->asAdmin();
		$response = $this->jsonRequest( 'POST', '/reservant/v1/admin/bookings', array( 'customer' => array( 'name' => 'M', 'email' => 'm@example.com' ) ) );
		self::assertSame( 400, $response->get_status() );
	}

	public function test_manual_booking_books_a_grid_event_without_seat_ids(): void {
		global $wpdb;
		// A two-seat grid. A body naming no seats is still served: the house assigns them
		// (`HoldBooking::assignSeats()`) - the wizard has a picker now, but the API contract
		// for a nameless grid body is load-bearing for bare REST callers.
		$wpdb->insert( $wpdb->prefix . 'reservant_seat_maps', array( 'name' => 'Hall', 'grid_rows' => 1, 'grid_cols' => 2 ) );
		$mapId = (int) $wpdb->insert_id;
		foreach ( array( array( 'A1', 0 ), array( 'A2', 1 ) ) as $cell ) {
			$wpdb->insert(
				$wpdb->prefix . 'reservant_seats',
				array( 'seat_map_id' => $mapId, 'seat_label' => $cell[0], 'named' => 0, 'sort_row' => 0, 'sort_col' => $cell[1], 'zone_id' => null )
			);
		}
		$gridId = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'GridShow', 'type' => 'event', 'price_minor' => 1500, 'payment_mode' => 'onsite', 'seat_map_id' => $mapId, 'capacity' => 2 )
		);
		$occId  = ( new OccurrenceRepository( $wpdb ) )->insert(
			array( 'service_id' => $gridId, 'start_utc' => $this->sql( 3, '18:00' ), 'end_utc' => $this->sql( 3, '20:00' ), 'capacity' => 2 )
		);

		$this->asAdmin();
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/bookings',
			array(
				'customer' => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
				'event'    => array( 'occurrence_id' => $occId, 'seats' => 2 ),
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		$created = $response->get_data();
		self::assertSame( 'confirmed', $created['status'] );
		self::assertSame( 3000, $created['total_minor'] );
		self::assertCount( 2, $created['items'] );
		$claims = array_column( $created['items'], 'seat_claim' );
		self::assertCount( 2, array_unique( array_map( 'intval', $claims ) ) );
		self::assertNotContains( null, $claims, 'Every place on a grid event is claimed by name, house-assigned included.' );
	}

	// ---------------------------------------------------------------- approve / reject scoping

	public function test_staff_can_approve_only_a_booking_on_their_own_resource(): void {
		global $wpdb;
		$approvalService = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'Consult', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'free', 'requires_approval' => 1, 'approval_hold_hours' => 48 )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $approvalService, $this->staffA );
		( new ResourceRepository( $wpdb ) )->linkService( $approvalService, $this->staffB );

		$own   = $this->customerHold( $this->utc( 1, '09:00' ), $approvalService, $this->staffA );
		$other = $this->customerHold( $this->utc( 1, '11:00' ), $approvalService, $this->staffB );

		$this->asStaff( $this->staffA );
		$refused = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$other}/approve", array() );
		self::assertSame( 403, $refused->get_status() );

		$approved = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$own}/approve", array() );
		self::assertSame( 200, $approved->get_status(), (string) wp_json_encode( $approved->get_data() ) );
		self::assertSame( 'confirmed', $approved->get_data()['status'] );

		// Spec: contact details require reservant_manage_bookings. A staff-only caller (only
		// reservant_approve_bookings) sees the customer's name but never their email or phone, even
		// on the booking they were just allowed to approve.
		self::assertSame( 'Customer', $approved->get_data()['customer_name'] );
		self::assertArrayNotHasKey( 'customer_email', $approved->get_data() );
		self::assertArrayNotHasKey( 'customer_phone', $approved->get_data() );

		// A manager needs no resource of their own, and sees the full contact details.
		$this->asAdmin();
		$managerApproved = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$other}/approve", array() );
		self::assertSame( 200, $managerApproved->get_status() );
		self::assertSame( 'customer@example.com', $managerApproved->get_data()['customer_email'] );
	}

	public function test_reject_via_rest_records_the_reason(): void {
		global $wpdb;
		$approvalService = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'Consult', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'free', 'requires_approval' => 1, 'approval_hold_hours' => 48 )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $approvalService, $this->staffA );
		$uuid = $this->customerHold( $this->utc( 1, '09:00' ), $approvalService, $this->staffA );

		$this->asAdmin();
		$response = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$uuid}/reject", array( 'reason' => 'Not a fit' ) );
		self::assertSame( 200, $response->get_status() );
		self::assertSame( 'rejected', $response->get_data()['status'] );
		self::assertSame( 'Not a fit', $response->get_data()['rejection_reason'] );
	}

	// ---------------------------------------------------------------- cancel / no_show / complete

	public function test_cancel_no_show_complete_via_rest(): void {
		$this->asAdmin();
		$confirmed = $this->manualBooking( $this->sql( 1, '09:00' ), $this->cutId, $this->staffA );

		$noShow = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$confirmed['uuid']}/no_show", array() );
		self::assertSame( 200, $noShow->get_status() );
		self::assertSame( 'no_show', $noShow->get_data()['status'] );

		$confirmed2 = $this->manualBooking( $this->sql( 1, '11:00' ), $this->cutId, $this->staffA );
		$complete   = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$confirmed2['uuid']}/complete", array() );
		self::assertSame( 200, $complete->get_status() );
		self::assertSame( 'completed', $complete->get_data()['status'] );

		$confirmed3 = $this->manualBooking( $this->sql( 1, '13:00' ), $this->cutId, $this->staffA );
		$cancel     = $this->jsonRequest( 'POST', "/reservant/v1/admin/bookings/{$confirmed3['uuid']}/cancel", array() );
		self::assertSame( 200, $cancel->get_status() );
		self::assertSame( 'cancelled', $cancel->get_data()['status'] );

		// The audit trail must not misattribute a manager's force-cancel to the customer:
		// CancelBooking's own row is actor 'customer' (shared with the guest-facing cancel paths),
		// and this route adds a second, distinctly-named row with the real WP user.
		$user  = wp_get_current_user();
		$audit = $this->request( 'GET', "/reservant/v1/admin/bookings/{$confirmed3['uuid']}" )->get_data()['audit'];
		$byAction = array_column( $audit, 'actor', 'action' );
		self::assertSame( 'customer', $byAction['cancelled'] );
		self::assertSame( $user->user_login, $byAction['admin_cancel'] );
	}

	// ---------------------------------------------------------------- differential property test

	/**
	 * Fixture: a booking held then left to lapse without the sweeper running (correctness never
	 * depends on the reaper). Not blocking either endpoint's view of the slot.
	 */
	public function test_differential_expired_hold_is_offered_and_holdable(): void {
		global $wpdb;
		$service = ( new ServiceRepository( $wpdb ) )->insert( array( 'name' => 'ExpFree', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'onsite' ) );
		( new ResourceRepository( $wpdb ) )->linkService( $service, $this->staffA );

		$slot = $this->sql( 1, '10:00' );
		$this->forceExpired( $this->customerHold( $this->utc( 1, '10:00' ), $service, $this->staffA ) );

		$this->asAdmin();
		$availability = $this->request(
			'GET',
			'/reservant/v1/admin/availability',
			array(
				'items' => wp_json_encode( array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
				'from'  => $this->utc( 1 )->format( 'Y-m-d' ),
				'to'    => $this->utc( 2 )->format( 'Y-m-d' ),
			)
		);
		$starts = array_column( $availability->get_data()['starts'], 'utc' );
		self::assertContains( $slot, $starts, 'An expired hold must not withhold its slot.' );

		$held = $this->manualBooking( $slot, $service, $this->staffA );
		self::assertSame( 'confirmed', $held['status'] );
	}

	/** Fixture: a still-valid `awaiting_approval` hold. Blocking on both endpoints. */
	public function test_differential_awaiting_approval_hold_is_withheld_and_refused(): void {
		global $wpdb;
		$service = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'NeedsOk', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'free', 'requires_approval' => 1, 'approval_hold_hours' => 48 )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $service, $this->staffA );

		$slot = $this->sql( 1, '10:00' );
		$this->customerHold( $this->utc( 1, '10:00' ), $service, $this->staffA ); // Lands awaiting_approval, not expired.

		$this->asAdmin();
		$availability = $this->request(
			'GET',
			'/reservant/v1/admin/availability',
			array(
				'items' => wp_json_encode( array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
				'from'  => $this->utc( 1 )->format( 'Y-m-d' ),
				'to'    => $this->utc( 2 )->format( 'Y-m-d' ),
			)
		);
		$starts = array_column( $availability->get_data()['starts'], 'utc' );
		self::assertNotContains( $slot, $starts, 'A live awaiting_approval hold must withhold its slot.' );

		$refused = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/bookings',
			array(
				'customer'    => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
				'appointment' => array( 'start_utc' => $slot, 'segments' => array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
			)
		);
		self::assertSame( 409, $refused->get_status() );
		self::assertSame( 'overlap', $refused->get_data()['message'] );
	}

	/** Fixture: a buffered service right at the resource's opening edge. */
	public function test_differential_buffered_service_at_opening_edge(): void {
		global $wpdb;
		$service = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'EdgeBuffered', 'type' => 'appointment', 'duration_min' => 30, 'buffer_before_min' => 15, 'payment_mode' => 'onsite' )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $service, $this->staffA );

		$this->asAdmin();
		$availability = $this->request(
			'GET',
			'/reservant/v1/admin/availability',
			array(
				'items' => wp_json_encode( array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
				'from'  => $this->utc( 1 )->format( 'Y-m-d' ),
				'to'    => $this->utc( 2 )->format( 'Y-m-d' ),
			)
		);
		$starts = array_column( $availability->get_data()['starts'], 'utc' );
		self::assertContains( $this->sql( 1, '09:00' ), $starts );
		self::assertNotContains( $this->sql( 1, '08:55' ), $starts );

		$offered = $this->manualBooking( $this->sql( 1, '09:00' ), $service, $this->staffA );
		self::assertSame( 'confirmed', $offered['status'] );
		self::assertSame( $this->sql( 1, '08:45' ), $offered['items'][0]['block_start_utc'] ); // Buffer reaches before opening; blocks nobody.

		$refused = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/bookings',
			array(
				'customer'    => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
				'appointment' => array( 'start_utc' => $this->sql( 1, '08:55' ), 'segments' => array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
			)
		);
		self::assertSame( 409, $refused->get_status() );
		self::assertSame( 'outside_hours', $refused->get_data()['message'] );
	}

	/**
	 * Fixture: a start inside an ordinary customer's lead-time window (this is
	 * the divergence `AvailabilityQuery::$ignoreWindow` exists to close). The admin endpoint must
	 * offer it - and an admin hold must accept it - exactly where the public endpoint refuses.
	 *
	 * The synthetic "now" is pinned via the suite's own `utc()`/`sql()` fixture helpers, like every
	 * other test in this class, rather than computed from the real wall clock: a 20-day lead time
	 * against `$this->utc(1)` (always ~8 real-world days out - see `ReservantTestCase::utc()`) sits
	 * inside the lead window for an ordinary customer request regardless of what hour the suite
	 * happens to run at. The previous version of this test computed its target as `real now + 1
	 * hour` rounded to the grid, which crossed midnight - and so fell outside the fixture's daytime
	 * opening-hours rule - whenever the suite ran late enough in the UTC day; pinning removes that
	 * dependency entirely, and the ordinary 09:00-17:00 rule from `set_up()` is enough.
	 */
	public function test_differential_lead_time_boundary_is_admin_only(): void {
		global $wpdb;
		$service = ( new ServiceRepository( $wpdb ) )->insert(
			array( 'name' => 'LeadEdge', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'onsite', 'lead_time_min' => 28800 )
		);
		( new ResourceRepository( $wpdb ) )->linkService( $service, $this->staffA );

		$target = $this->sql( 1, '10:00' );
		$params = array(
			'items' => wp_json_encode( array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
			'from'  => $this->utc( 1 )->format( 'Y-m-d' ),
			'to'    => $this->utc( 2 )->format( 'Y-m-d' ),
		);

		$this->asAdmin();
		$adminStarts = array_column( $this->request( 'GET', '/reservant/v1/admin/availability', $params )->get_data()['starts'], 'utc' );
		self::assertContains( $target, $adminStarts, 'The admin endpoint must ignore the lead-time clamp.' );

		$publicStarts = array_column( $this->request( 'GET', '/reservant/v1/availability', $params )->get_data()['starts'], 'utc' );
		self::assertNotContains( $target, $publicStarts, 'The public endpoint must still respect the lead-time clamp.' );

		$adminHeld = $this->manualBooking( $target, $service, $this->staffA );
		self::assertSame( 'confirmed', $adminHeld['status'] );

		// A genuinely free, untaken adjacent start - not the one the admin just occupied - still
		// refuses an ordinary customer request specifically on `lead_time`, not merely `overlap`.
		$adjacent        = $this->sql( 1, '11:00' );
		$customerRefused = $this->jsonRequest(
			'POST',
			'/reservant/v1/holds',
			array(
				'customer'    => array( 'name' => 'M', 'email' => 'm@example.com' ),
				'appointment' => array( 'start_utc' => $adjacent, 'segments' => array( array( 'service_id' => $service, 'resource_id' => $this->staffA ) ) ),
			)
		);
		self::assertSame( 409, $customerRefused->get_status() );
		self::assertSame( 'lead_time', $customerRefused->get_data()['message'] );
	}

	// ------------------- POST-COMMIT: the second audit row this controller adds by itself

	/**
	 * Run `$body` with the ONE audit insert naming `$action` rewritten to a table that does not
	 * exist, and answer how many times `reservant/error` fired.
	 *
	 * The action name is in the statement text, so this hits only the controller's own post-commit
	 * row: the use case's in-transaction row (`admin_create`, `cancelled`) carries a different action
	 * and is left to succeed, which is the whole point - sabotaging every audit insert would refuse
	 * the transaction too and prove nothing about the row that comes after it.
	 *
	 * @param callable(): void $body
	 */
	private function errorsWhileAuditActionFails( string $action, callable $body ): int {
		global $wpdb;
		$errors   = 0;
		$listener = static function () use ( &$errors ): void {
			++$errors;
		};
		$sabotage = static function ( $query ) use ( $action ) {
			$q = (string) $query;
			return ( str_contains( $q, 'reservant_audit_log' ) && str_contains( $q, "'{$action}'" ) )
				? 'INSERT INTO reservant_no_such_table (id) VALUES (1)'
				: $query;
		};

		$suppressed = $wpdb->suppress_errors( true );
		add_action( 'reservant/error', $listener );
		add_filter( 'query', $sabotage );
		try {
			$body();
		} finally {
			remove_filter( 'query', $sabotage );
			remove_action( 'reservant/error', $listener );
			$wpdb->suppress_errors( $suppressed );
		}
		return $errors;
	}

	/** @return list<string> every audit action recorded against a booking, oldest first */
	private function auditActions( string $uuid ): array {
		global $wpdb;
		return $wpdb->get_col(
			$wpdb->prepare(
				"SELECT a.action FROM {$wpdb->prefix}reservant_audit_log a
				 JOIN {$wpdb->prefix}reservant_bookings b ON b.id = a.booking_id
				 WHERE b.uuid = %s ORDER BY a.id ASC", // phpcs:ignore WordPress.DB.PreparedSQL
				$uuid
			)
		);
	}

	/**
	 * A manual booking whose SECOND audit row failed is still a booking, and must answer 201.
	 *
	 * `create()` records `admin_create_by` AFTER `HoldBooking::execute()` has returned - i.e. after
	 * its transaction committed - and that call sits outside every `try` in the method. Once
	 * `AuditLog::record()` began refusing a failed insert, a lost row there escaped this REST
	 * callback as an uncaught exception: a PHP fatal or an opaque 500 for a booking that was created
	 * SUCCESSFULLY, inviting the owner to repeat a booking that already exists. The honest answer is
	 * the 201 with the row missing, announced on `reservant/error`.
	 */
	public function test_manual_booking_still_answers_201_when_its_second_audit_row_fails(): void {
		global $wpdb;
		$this->asAdmin();
		$start = $this->sql( 1, '09:00' );

		$response = null;
		$errors   = $this->errorsWhileAuditActionFails(
			'admin_create_by',
			function () use ( $start, &$response ): void {
				$response = $this->jsonRequest(
					'POST',
					'/reservant/v1/admin/bookings',
					array(
						'customer'    => array( 'name' => 'Walk-in', 'email' => 'walkin@example.com' ),
						'appointment' => array( 'start_utc' => $start, 'segments' => array( array( 'service_id' => $this->cutId, 'resource_id' => $this->staffA ) ) ),
					)
				);
			}
		);

		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		$uuid = (string) $response->get_data()['uuid'];
		self::assertSame(
			'confirmed',
			$wpdb->get_var( $wpdb->prepare( "SELECT status FROM {$wpdb->prefix}reservant_bookings WHERE uuid = %s", $uuid ) ), // phpcs:ignore WordPress.DB.PreparedSQL
			'the booking committed before the second audit row was even attempted'
		);
		self::assertSame( array( 'admin_create' ), $this->auditActions( $uuid ), 'the use case\'s own in-transaction row must survive; only the post-commit one is lost' );
		self::assertSame( 1, $errors, 'the lost audit row must be visible to an operator rather than silent' );
	}

	/**
	 * The same at `cancel()`, whose `admin_cancel` row is recorded after `CancelBooking::execute()`
	 * has committed and likewise sits outside every `try`. A 409 here would tell a manager their
	 * override failed while the booking is already cancelled, and a repeat then answers
	 * `not_cancellable`.
	 */
	public function test_admin_cancel_still_answers_200_when_its_second_audit_row_fails(): void {
		global $wpdb;
		$uuid = $this->customerHold( $this->utc( 1, '10:00' ), $this->cutId, $this->staffA );
		$this->asAdmin();

		$response = null;
		$errors   = $this->errorsWhileAuditActionFails(
			'admin_cancel',
			function () use ( $uuid, &$response ): void {
				$response = $this->request( 'POST', "/reservant/v1/admin/bookings/{$uuid}/cancel" );
			}
		);

		self::assertSame( 200, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		self::assertSame( 'cancelled', $response->get_data()['status'] );
		self::assertSame(
			'cancelled',
			$wpdb->get_var( $wpdb->prepare( "SELECT status FROM {$wpdb->prefix}reservant_bookings WHERE uuid = %s", $uuid ) ), // phpcs:ignore WordPress.DB.PreparedSQL
			'the cancellation committed before the second audit row was even attempted'
		);
		self::assertSame( array( 'held', 'cancelled' ), $this->auditActions( $uuid ), 'only the post-commit `admin_cancel` row is lost' );
		self::assertSame( 1, $errors, 'the lost audit row must be visible to an operator rather than silent' );
	}
}

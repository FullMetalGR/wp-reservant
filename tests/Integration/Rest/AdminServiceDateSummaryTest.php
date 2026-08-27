<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The three derived occurrence fields on the service payload: an event's dates
 * are summarised away from its detail page as `occurrences_total`, `occurrences_upcoming` and a
 * nullable `next_start_utc`, computed for the whole catalog in one grouped query and folded in by
 * `ServicesAdminController::present()` the way `has_active_bookings` already is.
 *
 * The catalog row renders "7 upcoming of 24" with the next date beneath, and the three empty
 * states are told apart by the payload alone: an event with nothing filed reads 0 of 0 with a null
 * next date ("No dates yet"), a finished or called-off season reads 0 of N with a null next date,
 * and the second line disappears in both because `next_start_utc` is null rather than because a
 * rule says so.
 */
final class AdminServiceDateSummaryTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		// Every configuration WRITE on this namespace needs an active license
		// (`Rest\Admin\AdminGuard::configureSite()`), and `ReservantTestCase::set_up()` starts every
		// test from "no license". This class is about the summary payload, not the licensing gate -
		// `LicenseEnforcementTest` owns that - so it says once, here, that its site is licensed.
		$this->licenseThisSite();
	}

	// ---------------------------------------------------------------- helpers

	private function asAdmin(): void {
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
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

	/** @return array<string, mixed> */
	private function createEventService( string $name = 'Seminar', int $capacity = 5 ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array( 'name' => $name, 'type' => 'event', 'capacity' => $capacity, 'payment_mode' => 'onsite' )
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/** @return array<string, mixed> */
	private function fileOccurrence( int $serviceId, \DateTimeImmutable $start ): array {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/occurrences',
			array(
				'service_id' => $serviceId,
				'start_utc'  => $start->format( 'Y-m-d H:i:s' ),
				'end_utc'    => $start->modify( '+2 hours' )->format( 'Y-m-d H:i:s' ),
				'capacity'   => 5,
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		/** @var array<string, mixed> $data */
		$data = $response->get_data();
		return $data;
	}

	/**
	 * An instant already behind the wall clock, for filing a date that has passed. The occurrence
	 * routes do not refuse past starts (an owner records history as well as plans), and the `utc()`
	 * fixture helper cannot reach one - its day 0 is a week ahead by design.
	 */
	private function pastUtc(): \DateTimeImmutable {
		return ( new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) ) )->modify( '-1 day' )->setTime( 18, 0 );
	}

	/** The catalog row for one service out of GET /admin/services. @return array<string, mixed> */
	private function listedRow( int $serviceId ): array {
		$response = $this->request( 'GET', '/reservant/v1/admin/services' );
		self::assertSame( 200, $response->get_status() );
		foreach ( $response->get_data()['services'] as $row ) {
			if ( $serviceId === (int) $row['id'] ) {
				return $row;
			}
		}
		self::fail( "Service {$serviceId} is not in the catalog list." );
	}

	// ---------------------------------------------------------------- the grouped shape

	public function test_an_event_row_summarises_its_dates_as_counts_and_the_next_start(): void {
		$this->asAdmin();
		$service = $this->createEventService();

		$this->fileOccurrence( (int) $service['id'], $this->pastUtc() );
		$next = $this->fileOccurrence( (int) $service['id'], $this->utc( 1, '18:00' ) );
		$this->fileOccurrence( (int) $service['id'], $this->utc( 3, '18:00' ) );

		$row = $this->listedRow( (int) $service['id'] );
		self::assertSame( 3, $row['occurrences_total'] ?? null, (string) wp_json_encode( $row ) );
		self::assertSame( 2, $row['occurrences_upcoming'] ?? null );
		self::assertSame( $next['start_utc'], $row['next_start_utc'] ?? null );
	}

	// ---------------------------------------------------------------- cancelled dates are not counted

	public function test_cancelled_occurrences_count_in_neither_total_nor_upcoming(): void {
		$this->asAdmin();
		$service = $this->createEventService();
		$id      = (int) $service['id'];

		$this->fileOccurrence( $id, $this->pastUtc() );
		$cancelledPast   = $this->fileOccurrence( $id, $this->pastUtc()->modify( '-1 day' ) );
		$cancelledFuture = $this->fileOccurrence( $id, $this->utc( 1, '18:00' ) );
		$next            = $this->fileOccurrence( $id, $this->utc( 2, '18:00' ) );
		$this->fileOccurrence( $id, $this->utc( 3, '18:00' ) );

		foreach ( array( $cancelledPast, $cancelledFuture ) as $occurrence ) {
			$response = $this->request( 'DELETE', "/reservant/v1/admin/occurrences/{$occurrence['id']}" );
			self::assertSame( 204, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		}

		// A summary counts what still stands: the two cancelled dates leave both counts, and the
		// next date skips past the cancelled one to the nearest date that still runs.
		$row = $this->listedRow( $id );
		self::assertSame( 3, $row['occurrences_total'] ?? null, (string) wp_json_encode( $row ) );
		self::assertSame( 2, $row['occurrences_upcoming'] ?? null );
		self::assertSame( $next['start_utc'], $row['next_start_utc'] ?? null );
	}

	// ---------------------------------------------------------------- only events have dates

	public function test_an_appointment_row_carries_none_of_the_occurrence_fields(): void {
		$this->asAdmin();
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array( 'name' => 'Cut', 'type' => 'appointment', 'duration_min' => 30, 'payment_mode' => 'onsite' )
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );

		// Absent, not zero: an appointment's times are generated, never filed, so a zero here
		// would read as an event with nothing on its books rather than a field that does not apply.
		$row = $this->listedRow( (int) $response->get_data()['id'] );
		self::assertArrayNotHasKey( 'occurrences_total', $row, (string) wp_json_encode( $row ) );
		self::assertArrayNotHasKey( 'occurrences_upcoming', $row );
		self::assertArrayNotHasKey( 'next_start_utc', $row );
	}

	// ---------------------------------------------------------------- the nothing-filed empty state

	public function test_an_event_with_nothing_filed_reads_zero_of_zero_with_no_next_date(): void {
		$this->asAdmin();
		$service = $this->createEventService();

		// The "No dates yet" row: zero of zero, and the second line is absent because
		// `next_start_utc` is null rather than because a rule says so. The create response
		// carries the same summary - a fresh event has nothing filed by construction.
		foreach ( array( $service, $this->listedRow( (int) $service['id'] ) ) as $payload ) {
			self::assertSame( 0, $payload['occurrences_total'] ?? null, (string) wp_json_encode( $payload ) );
			self::assertSame( 0, $payload['occurrences_upcoming'] ?? null );
			self::assertArrayHasKey( 'next_start_utc', $payload );
			self::assertNull( $payload['next_start_utc'] );
		}
	}

	// ---------------------------------------------------------------- the row and the page cannot disagree

	public function test_the_single_service_fetch_and_the_edit_response_carry_the_same_summary_as_the_row(): void {
		$this->asAdmin();
		$service = $this->createEventService();
		$id      = (int) $service['id'];

		$this->fileOccurrence( $id, $this->pastUtc() );
		$next = $this->fileOccurrence( $id, $this->utc( 1, '18:00' ) );

		$show = $this->request( 'GET', "/reservant/v1/admin/services/{$id}" );
		self::assertSame( 200, $show->get_status() );
		$edit = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$id}", array( 'name' => 'Seminar, renamed' ) );
		self::assertSame( 200, $edit->get_status(), (string) wp_json_encode( $edit->get_data() ) );

		// The detail page header ("2 filed, 1 upcoming") reads these off the same payload the
		// catalog row does, so the two surfaces agree by construction rather than by discipline.
		foreach ( array( $show->get_data(), $edit->get_data() ) as $payload ) {
			self::assertSame( 2, $payload['occurrences_total'] ?? null, (string) wp_json_encode( $payload ) );
			self::assertSame( 1, $payload['occurrences_upcoming'] ?? null );
			self::assertSame( $next['start_utc'], $payload['next_start_utc'] ?? null );
		}
	}
}

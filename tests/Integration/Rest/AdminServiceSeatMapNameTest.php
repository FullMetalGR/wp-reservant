<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * `seat_map_name` on the service payload: the seat-maps routes are withheld
 * from a site whose addon lapsed, while `/admin/services` is shared - and the event detail page
 * must still NAME the grid a mapped event sells against, because presenting grid capacity as a
 * plain number is a lie that breaks the first time someone edits it. So the name rides on the
 * service row itself, resolved by the presenter beside `seat_map_id` the way the date summaries
 * and `has_active_bookings` already are.
 *
 * Attached only when `seat_map_id` is set. A plain-capacity row carries no key at all rather than
 * a null, mirroring the date-summary convention: absence means "does not apply", and folding the
 * two cases together would make "no map" and "map with no name" indistinguishable on the wire.
 */
final class AdminServiceSeatMapNameTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		// Configuration writes on this namespace need an active license
		// (`Rest\Admin\AdminGuard::configureSite()`); the licensing gate itself is
		// `LicenseEnforcementTest`'s subject, not this class's.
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

	private function createSeatMap( string $name ): int {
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
		return (int) $response->get_data()['id'];
	}

	/** @param array<string, mixed> $extra */
	private function createEvent( string $name, array $extra = array() ): int {
		$response = $this->jsonRequest(
			'POST',
			'/reservant/v1/admin/services',
			array_merge(
				array( 'name' => $name, 'type' => 'event', 'capacity' => 10, 'payment_mode' => 'onsite' ),
				$extra
			)
		);
		self::assertSame( 201, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		return (int) $response->get_data()['id'];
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

	// ---------------------------------------------------------------- the shape

	public function test_the_listing_names_a_mapped_event_s_grid_beside_its_id(): void {
		$this->asAdmin();
		$mapId  = $this->createSeatMap( 'Cellar room' );
		$mapped = $this->createEvent( 'Wine tasting', array( 'seat_map_id' => $mapId ) );

		$row = $this->listedRow( $mapped );

		self::assertSame( $mapId, (int) $row['seat_map_id'] );
		self::assertSame( 'Cellar room', $row['seat_map_name'] );
	}

	public function test_a_plain_capacity_row_carries_no_name_key_at_all(): void {
		$this->asAdmin();
		$plain = $this->createEvent( 'Standing gig' );

		self::assertArrayNotHasKey( 'seat_map_name', $this->listedRow( $plain ) );
	}

	public function test_the_single_service_route_carries_the_same_name(): void {
		$this->asAdmin();
		$mapId  = $this->createSeatMap( 'Recital hall' );
		$mapped = $this->createEvent( 'Recital', array( 'seat_map_id' => $mapId ) );

		$response = $this->request( 'GET', "/reservant/v1/admin/services/{$mapped}" );

		self::assertSame( 200, $response->get_status() );
		self::assertSame( 'Recital hall', $response->get_data()['seat_map_name'] );
	}

	public function test_a_mutation_response_names_the_grid_too(): void {
		$this->asAdmin();
		$mapId  = $this->createSeatMap( 'Main hall' );
		$mapped = $this->createEvent( 'Gala', array( 'seat_map_id' => $mapId ) );

		$response = $this->jsonRequest( 'PUT', "/reservant/v1/admin/services/{$mapped}", array( 'name' => 'Gala Night' ) );

		self::assertSame( 200, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		self::assertSame( 'Main hall', $response->get_data()['seat_map_name'] );
	}
}

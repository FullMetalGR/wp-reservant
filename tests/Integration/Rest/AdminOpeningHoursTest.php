<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Rest;

use Reservant\Admin\Capabilities;
use Reservant\Infrastructure\Db\ImplicitResource;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * `/admin/opening-hours` - when the business is open, on a site that has no staff to ask.
 *
 * The route carries NO id in its path, and that shape is the whole point. "One
 * implicit staff member" becomes enforceable by the URL rather than by convention: there is no way
 * to name a resource here, so there is no way for a site without the staff addon to edit somebody
 * else's hours through it. `/admin/resources/{id}` would have let a caller name any row.
 */
final class AdminOpeningHoursTest extends ReservantTestCase {

	private const ROUTE = '/reservant/v1/admin/opening-hours';

	public function set_up(): void {
		parent::set_up();
		Capabilities::sync();
		$this->licenseThisSite();
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
	}

	/** @param array<string, mixed> $body */
	private function put( array $body ): \WP_REST_Response {
		$request = new \WP_REST_Request( 'PUT', self::ROUTE );
		$request->set_body_params( $body );
		return rest_do_request( $request );
	}

	private function get(): \WP_REST_Response {
		return rest_do_request( new \WP_REST_Request( 'GET', self::ROUTE ) );
	}

	/** @return list<array{weekday:int,start_time:string,end_time:string}> */
	private function mondayNineToFive(): array {
		return array( array( 'weekday' => 1, 'start_time' => '09:00', 'end_time' => '17:00' ) );
	}

	public function test_a_site_that_has_never_set_its_hours_reads_an_empty_week(): void {
		$response = $this->get();

		self::assertSame( 200, $response->get_status(), (string) wp_json_encode( $response->get_data() ) );
		self::assertSame( array(), $response->get_data()['rules'] );
	}

	public function test_hours_written_here_read_back_here(): void {
		$saved = $this->put( array( 'rules' => $this->mondayNineToFive() ) );

		self::assertSame( 200, $saved->get_status(), (string) wp_json_encode( $saved->get_data() ) );
		self::assertSame( $this->mondayNineToFive(), $this->get()->get_data()['rules'] );
	}

	/**
	 * The hours belong to the implicit staff member, which is what makes them ordinary availability
	 * rules rather than a second, parallel notion of "open" that the engine would have to learn.
	 */
	public function test_they_land_on_the_implicit_staff_member_and_nobody_else(): void {
		$alex = ( new ResourceRepository( $GLOBALS['wpdb'] ) )->insert( array( 'name' => 'Alex' ) );

		$this->put( array( 'rules' => $this->mondayNineToFive() ) );

		$availability = new \Reservant\Infrastructure\Db\AvailabilityRepository( $GLOBALS['wpdb'] );
		self::assertCount( 1, $availability->rulesForResource( ImplicitResource::id() ) );
		self::assertSame( array(), $availability->rulesForResource( $alex ), 'no id in the path, no way to reach Alex' );
	}

	/** Replace-all, like a resource save: the week on screen is the week that gets stored. */
	public function test_saving_replaces_the_previous_week_rather_than_adding_to_it(): void {
		$this->put( array( 'rules' => $this->mondayNineToFive() ) );

		$this->put( array( 'rules' => array( array( 'weekday' => 2, 'start_time' => '10:00', 'end_time' => '14:00' ) ) ) );

		$rules = $this->get()->get_data()['rules'];
		self::assertCount( 1, $rules );
		self::assertSame( 2, $rules[0]['weekday'] );
	}

	/**
	 * Registered on every packaging, including one that has bought nothing.
	 *
	 * The section that renders it moves and hides - it belongs to `appointments`, and relocates to
	 * the Staff screen once that addon is bought - but the ROUTE does not, because the hours are a
	 * fact about the business rather than a feature, and a site that lapses must not lose the record
	 * of when it opens.
	 */
	public function test_the_route_exists_on_a_site_entitled_to_nothing(): void {
		$this->entitledTo( array() );

		self::assertSame( 200, $this->get()->get_status() );
	}

	public function test_a_malformed_week_is_refused_rather_than_half_written(): void {
		$this->put( array( 'rules' => $this->mondayNineToFive() ) );

		$refused = $this->put( array( 'rules' => array( array( 'weekday' => 1, 'start_time' => '17:00', 'end_time' => '09:00' ) ) ) );

		self::assertSame( 400, $refused->get_status() );
		self::assertSame( $this->mondayNineToFive(), $this->get()->get_data()['rules'], 'the good week survives a bad save' );
	}
}

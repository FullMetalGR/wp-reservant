<?php
declare( strict_types=1 );

namespace Reservant\Rest\Admin;

use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\ImplicitResource;
use Reservant\Rest\Errors;

/**
 * `GET|PUT /admin/opening-hours` - when the business is open, for a site that has no staff to ask.
 *
 * **The route carries no id, and that is the enforcement**. A site on the
 * appointments module alone has one implicit staff member and no way to make another; letting it
 * edit hours through `/admin/resources/{id}` would have handed it a URL that can name any row, and
 * "it only ever sends its own id" is a convention rather than a boundary. There is no id to send
 * here, so there is nothing to enforce.
 *
 * The hours are ORDINARY availability rules on an ordinary resource, not a second notion of "open"
 * beside them. Nothing in availability, chaining or holds learns that this endpoint exists, and an
 * owner who later buys the staff addon finds the week they already set sitting on a staff member
 * they can now rename.
 *
 * The payload is deliberately narrower than a resource's `rules`: `{weekday, start_time, end_time}`
 * and no `resource_id`. Returning the id would publish the very thing the path shape is keeping out
 * of the client's hands.
 */
final class OpeningHoursAdminController {

	public function __construct( private readonly \wpdb $db ) {}

	/**
	 * GET /admin/opening-hours
	 *
	 * Reads rather than ensures, so a request nobody asked to change anything never writes a row.
	 * A site whose implicit staff member is genuinely absent reads an empty week, which is true:
	 * `Migrations::run()` writes that row on install and on every upgrade, so the only sites here
	 * are ones that have never run either.
	 */
	public function show(): \WP_REST_Response {
		return new \WP_REST_Response( array( 'rules' => $this->rules( ImplicitResource::id() ) ) );
	}

	/**
	 * PUT /admin/opening-hours - replace-all, exactly as a staff save replaces a week.
	 *
	 * A partial week would need a rule for what an omitted weekday means, and both answers are
	 * wrong: "leave it" makes closing a day impossible, "clear it" makes every save destructive.
	 * The screen holds the whole week anyway.
	 */
	public function update( \WP_REST_Request $request ): \WP_REST_Response|\WP_Error {
		if ( ! $request->has_param( 'rules' ) ) {
			return Errors::badRequest( __( '"rules" is required.', 'reservant' ) );
		}

		try {
			$rules = ResourcesAdminController::sanitizeRules( $request->get_param( 'rules' ) );
		} catch ( \InvalidArgumentException $exception ) {
			return Errors::badRequest( $exception->getMessage() );
		}

		// `ensure()` rather than `id()`: this is already a write, and a save that answered 200 while
		// storing nothing - which is what writing to resource 0 would do - is the worst shape this
		// endpoint could take.
		$resourceId = ImplicitResource::ensure( $this->db );
		ResourcesAdminController::replaceRules( $this->db, $resourceId, $rules );

		return new \WP_REST_Response( array( 'rules' => $this->rules( $resourceId ) ) );
	}

	/**
	 * @return list<array{weekday:int,start_time:string,end_time:string}>
	 */
	private function rules( int $resourceId ): array {
		if ( 0 === $resourceId ) {
			return array();
		}

		$rules = array();
		foreach ( ( new AvailabilityRepository( $this->db ) )->rulesForResource( $resourceId ) as $rule ) {
			$rules[] = array(
				'weekday'    => (int) $rule['weekday'],
				'start_time' => (string) $rule['start_time'],
				'end_time'   => (string) $rule['end_time'],
			);
		}
		return $rules;
	}
}

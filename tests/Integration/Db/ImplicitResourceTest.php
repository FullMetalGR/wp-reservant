<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Db;

use Reservant\Infrastructure\Db\ImplicitResource;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The one staff member every site has, whether or not it has bought the staff addon.
 *
 * Appointments need somebody to perform them, and a site on the appointments module alone has bought
 * no way to create one - so the business itself is a `reservant_resources` row like any other. That
 * is what keeps the ENGINE entitlement-blind: availability, chains and bookings go on asking a
 * resource what its hours are, and none of them learns that this one means "us".
 */
final class ImplicitResourceTest extends ReservantTestCase {

	public function test_a_site_has_one_and_it_is_named_after_the_business(): void {
		$id = ImplicitResource::ensure( $GLOBALS['wpdb'] );

		$row = ( new ResourceRepository( $GLOBALS['wpdb'] ) )->find( $id );

		self::assertIsArray( $row );
		self::assertSame( get_bloginfo( 'name' ), $row['name'] );
	}

	/**
	 * Idempotent, because both `Migrations::run()` and the opening-hours route call it and neither
	 * can know whether the other went first. A second row would be worse than a missing one: two
	 * implicit staff members double every appointment's availability, silently.
	 */
	public function test_asking_twice_returns_the_same_row_rather_than_making_another(): void {
		$first = ImplicitResource::ensure( $GLOBALS['wpdb'] );

		self::assertSame( $first, ImplicitResource::ensure( $GLOBALS['wpdb'] ) );
		self::assertCount( 1, ( new ResourceRepository( $GLOBALS['wpdb'] ) )->all() );
	}

	/** Anyone who needs to know can ask without creating one - the templates and the SPA both do. */
	public function test_the_id_reads_back_and_is_zero_before_there_is_one(): void {
		self::assertSame( 0, ImplicitResource::id() );

		$id = ImplicitResource::ensure( $GLOBALS['wpdb'] );

		self::assertSame( $id, ImplicitResource::id() );
	}

	/**
	 * The predicate the notification templates ask, so a template can name the staff member on a
	 * site with several and stay silent on a site whose only one is "us" - with no entitlement check
	 * at render time, which would be a licence lookup inside an email.
	 */
	public function test_it_can_be_told_apart_from_a_staff_member_somebody_created(): void {
		$implicit = ImplicitResource::ensure( $GLOBALS['wpdb'] );
		$alex     = ( new ResourceRepository( $GLOBALS['wpdb'] ) )->insert( array( 'name' => 'Alex' ) );

		self::assertTrue( ImplicitResource::isImplicit( $implicit ) );
		self::assertFalse( ImplicitResource::isImplicit( $alex ) );
	}
}

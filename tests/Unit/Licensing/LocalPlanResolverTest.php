<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Licensing;

use PHPUnit\Framework\TestCase;
use Reservant\Licensing\Feature;
use Reservant\Licensing\LocalPlanResolver;

/**
 * The shipped `EntitlementResolver`, which fakes a vendor's plan catalogue the way
 * `LocalKeyLicense` fakes a validator - and, like it, does everything else for real.
 *
 * No WordPress and no database: a plan identifier goes in and a `Feature` set comes out, which is
 * the whole interface.
 */
final class LocalPlanResolverTest extends TestCase {

	public function test_a_plan_that_names_its_units_resolves_to_them(): void {
		$resolved = ( new LocalPlanResolver() )->resolve( 'events, seat-maps' );

		$this->assertTrue( $resolved->allows( Feature::Events ) );
		$this->assertTrue( $resolved->allows( Feature::SeatMaps ) );
		$this->assertFalse( $resolved->allows( Feature::Appointments ) );
	}

	/**
	 * A plan this build has never heard of buys nothing, and that is the loud failure on purpose.
	 *
	 * The alternative - granting everything to an unrecognised identifier - is a silent one: a
	 * vendor who adds a cheaper plan would ship the whole product to every customer on it, for as
	 * long as nobody noticed. An empty set costs those customers their catalog screens on the next
	 * daily re-check, which is a support ticket within the hour, and the floor (Calendar, Bookings,
	 * Settings) keeps working throughout so nobody is locked out of the bookings they have already
	 * taken. A licensing layer should fail in the direction somebody complains about.
	 */
	public function test_a_plan_this_build_does_not_know_resolves_to_nothing(): void {
		$resolved = ( new LocalPlanResolver() )->resolve( 'enterprise-tier-4' );

		foreach ( Feature::cases() as $feature ) {
			$this->assertFalse( $resolved->allows( $feature ), $feature->value );
		}
	}

	/** An addon named without its module is dropped rather than fatal - `Entitlements` owns that. */
	public function test_an_addon_without_its_module_is_dropped(): void {
		$resolved = ( new LocalPlanResolver() )->resolve( 'staff' );

		$this->assertFalse( $resolved->allows( Feature::Staff ) );
	}
}

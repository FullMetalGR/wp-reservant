<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Licensing;

use PHPUnit\Framework\TestCase;
use Reservant\Licensing\Entitlements;
use Reservant\Licensing\Feature;

/**
 * The set of features a site's licence permits, with no WordPress and no database.
 *
 * One general predicate is tested rather than four named ones, because both `AdminPage::navigation()`
 * and route registration LOOP over data: a `hasEvents()` would force each of them into a `match`
 * mapping a screen or a route onto a method name, and a fifth unit would mean editing both loops.
 */
final class EntitlementsTest extends TestCase {

	public function test_a_set_answers_for_what_it_holds_and_for_what_it_does_not(): void {
		$entitlements = new Entitlements( Feature::Appointments );

		$this->assertTrue( $entitlements->allows( Feature::Appointments ) );
		$this->assertFalse( $entitlements->allows( Feature::Events ) );
	}

	/**
	 * The control case is half the point: without it "dropped" would also pass for an implementation
	 * that never admitted an addon at all.
	 */
	public function test_an_addon_is_dropped_when_its_module_is_absent_and_kept_when_it_is_present(): void {
		$this->assertFalse( ( new Entitlements( Feature::Staff ) )->allows( Feature::Staff ) );
		$this->assertFalse( ( new Entitlements( Feature::SeatMaps ) )->allows( Feature::SeatMaps ) );

		$paired = new Entitlements( Feature::Appointments, Feature::Staff );
		$this->assertTrue( $paired->allows( Feature::Staff ) );
		$this->assertTrue( $paired->allows( Feature::Appointments ) );
	}

	/**
	 * The input is deliberately out of order and carries a slug this build has never heard of. A
	 * canonical output order is what keeps the stored licence row from churning when a resolver
	 * happens to answer in a different sequence, and dropping the unknown follows
	 * `Settings::knownKeys()`: a key from a version that is not this one is data, not a crash.
	 */
	public function test_slugs_round_trip_in_a_canonical_order_and_an_unknown_slug_is_dropped(): void {
		$entitlements = Entitlements::fromSlugs( array( 'seat-maps', 'time-travel', 'events' ) );

		$this->assertSame( array( 'events', 'seat-maps' ), $entitlements->toSlugs() );
	}

	/**
	 * `all()` is defined against `Feature::cases()` rather than against a hand-written list, so a
	 * fifth unit added to the enum joins the full set without anybody remembering to come here.
	 */
	public function test_the_full_set_holds_every_unit_and_the_empty_set_holds_none_of_them(): void {
		$all  = Entitlements::all();
		$none = Entitlements::none();

		foreach ( Feature::cases() as $feature ) {
			$this->assertTrue( $all->allows( $feature ), $feature->value . ' should be in the full set' );
			$this->assertFalse( $none->allows( $feature ), $feature->value . ' should not be in the empty set' );
		}

		$this->assertSame( array(), $none->toSlugs() );
	}
}

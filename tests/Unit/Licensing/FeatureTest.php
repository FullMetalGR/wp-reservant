<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Licensing;

use PHPUnit\Framework\TestCase;
use Reservant\Licensing\Feature;

/**
 * The four sellable units and the parent relationship between them, with nothing
 * but the enum in play.
 *
 * The relationship lives ON the enum rather than inside the slug string because the slugs are
 * flat: no vendor payload carries them and nothing outside this plugin ever reads one, so there is
 * no `appointments.staff` whose parent could be recovered by splitting on punctuation. Putting the
 * rule here follows `LicenseState::isActive()` - it is a fact about the set of cases, not about
 * whichever guard happens to be asking.
 */
final class FeatureTest extends TestCase {

	public function test_an_addon_names_the_module_it_requires_and_a_module_names_nothing(): void {
		$this->assertSame( Feature::Appointments, Feature::Staff->requires() );
		$this->assertSame( Feature::Events, Feature::SeatMaps->requires() );
		$this->assertNull( Feature::Appointments->requires() );
		$this->assertNull( Feature::Events->requires() );
	}
}

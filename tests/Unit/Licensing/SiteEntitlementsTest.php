<?php
declare( strict_types=1 );

namespace Reservant\Tests\Unit\Licensing;

use PHPUnit\Framework\TestCase;
use Reservant\Licensing\Entitlements;
use Reservant\Licensing\SiteEntitlements;

/**
 * The `RESERVANT_ENTITLEMENTS` half of the answer, pinned without WordPress.
 *
 * The constant's value arrives as an argument rather than being read here, which is
 * `Plugin::devToolsAllowed()`'s shape and exists for the same reason: a process-wide `define()` in
 * one test leaks into every later test in the run.
 */
final class SiteEntitlementsTest extends TestCase {

	/**
	 * The constant GRANTS rather than narrows. That direction matters: it is what makes any of the
	 * nine packagings one `wp-config.php` line away on a site with no licence at all, which is the
	 * only way a developer sees the gate refuse anything.
	 */
	public function test_the_constant_grants_ahead_of_the_licence_and_its_absence_changes_nothing(): void {
		$licensed = Entitlements::fromSlugs( array( 'appointments' ) );

		self::assertSame(
			array( 'appointments' ),
			SiteEntitlements::granted( null, $licensed )->toSlugs(),
			'with no constant the licence answers for itself'
		);

		self::assertSame(
			array( 'events', 'seat-maps' ),
			SiteEntitlements::granted( 'events, seat-maps', Entitlements::none() )->toSlugs(),
			'an unlicensed site still gets what the constant names'
		);
	}

	/** A typo in a wp-config line is a smaller site, never a fatal - `Entitlements::fromSlugs()`. */
	public function test_a_constant_naming_nothing_this_build_sells_leaves_the_site_with_nothing(): void {
		self::assertSame( array(), SiteEntitlements::granted( 'appointment,,  ', Entitlements::all() )->toSlugs() );
	}
}

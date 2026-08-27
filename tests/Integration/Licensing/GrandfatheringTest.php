<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Licensing;

use Reservant\Licensing\Feature;
use Reservant\Licensing\LicenseRecord;
use Reservant\Licensing\LocalKeyLicense;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * What happens to a site that was already licensed the day packaging shipped.
 *
 * Its `reservant_license` row predates the entitlement list entirely, and the corrupt-falls-closed
 * rule reads an absent list as "entitled to nothing" - correctly, since that is the only safe
 * reading of a row somebody has tampered with. Applied to every existing customer at once it would
 * mean upgrading the plugin turned their catalog screens off.
 *
 * So the upgrade grants all four, ONCE. The grant is temporary and nothing has to remember that it
 * is: the daily re-check resolves the real plan and overwrites it, so a grandfathered site on a
 * narrower plan downgrades within 24 hours - and gets a narrowing notice naming what went, which is
 * the one thing that makes the downgrade legible rather than mysterious.
 */
final class GrandfatheringTest extends ReservantTestCase {

	private const OPTION = 'reservant_license';

	/** A licence row exactly as a pre-packaging release wrote it: no entitlement list at all. */
	private function preexistingLicense(): void {
		update_option(
			self::OPTION,
			array(
				'key'           => 'RSVT-OLD0-0000-0001',
				'domain'        => \Reservant\Licensing\SiteDomain::current(),
				'last_check'    => '2026-08-01 09:00:00',
				'grace_started' => '',
				'rejected'      => false,
			),
			false
		);
	}

	private function now(): \DateTimeImmutable {
		return new \DateTimeImmutable( '2026-08-26 09:00:00', new \DateTimeZone( 'UTC' ) );
	}

	public function test_a_site_that_was_already_licensed_keeps_working_after_the_upgrade(): void {
		$this->preexistingLicense();

		LicenseRecord::grandfatherExistingInstalls();

		$entitlements = ( new LocalKeyLicense( true ) )->status( $this->now() )->entitlements;
		foreach ( Feature::cases() as $feature ) {
			self::assertTrue( $entitlements->allows( $feature ), $feature->value );
		}
	}

	/**
	 * And it runs exactly once, ever - not once per release.
	 *
	 * Without its own marker this would re-grant on every version bump, which would quietly undo
	 * every downgrade the plugin had correctly applied in between: a site that dropped to events
	 * only in September would be back on all four the next time it updated, and stay there until
	 * its next re-check. The marker is separate from `reservant_version` because that one advances
	 * for every release and this must not.
	 */
	public function test_it_never_runs_a_second_time_and_cannot_undo_a_downgrade(): void {
		$this->preexistingLicense();
		LicenseRecord::grandfatherExistingInstalls();

		// The site's real plan turns out to be events only, as a re-check would discover.
		$narrowed = LicenseRecord::load()->withSuccessfulCheck(
			$this->now(),
			\Reservant\Licensing\Entitlements::fromSlugs( array( 'events' ) ),
			'events'
		);
		$narrowed->persist();

		LicenseRecord::grandfatherExistingInstalls();

		$entitlements = ( new LocalKeyLicense( true ) )->status( $this->now() )->entitlements;
		self::assertTrue( $entitlements->allows( Feature::Events ) );
		self::assertFalse( $entitlements->allows( Feature::Appointments ), 'the upgrade must not re-grant' );
	}

	/** A site with no licence at all is left alone: there is no row to grandfather and none is invented. */
	public function test_a_site_with_no_license_is_not_handed_one(): void {
		LicenseRecord::grandfatherExistingInstalls();

		self::assertFalse( get_option( self::OPTION ) );
	}

	/**
	 * A row that already carries a list is not touched, even on the one run.
	 *
	 * This is the case that would exist if packaging shipped, a site resolved a real plan, and only
	 * then took the upgrade that runs this - unlikely, but the difference between "restore what an
	 * absent list lost" and "grant everything to everyone" is the whole justification for doing it
	 * at all.
	 */
	public function test_a_row_that_already_names_its_units_is_left_alone(): void {
		update_option(
			self::OPTION,
			array(
				'key'           => 'RSVT-NEW0-0000-0001',
				'domain'        => \Reservant\Licensing\SiteDomain::current(),
				'last_check'    => '2026-08-01 09:00:00',
				'grace_started' => '',
				'rejected'      => false,
				'entitlements'  => array( 'events' ),
				'plan'          => 'events',
			),
			false
		);

		LicenseRecord::grandfatherExistingInstalls();

		$entitlements = ( new LocalKeyLicense( true ) )->status( $this->now() )->entitlements;
		self::assertFalse( $entitlements->allows( Feature::Appointments ) );
	}
}

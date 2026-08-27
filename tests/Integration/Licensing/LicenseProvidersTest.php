<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Licensing;

use Reservant\Infrastructure\Scheduler\Jobs;
use Reservant\Licensing\Entitlements;
use Reservant\Licensing\Feature;
use Reservant\Licensing\EntitlementResolver;
use Reservant\Licensing\LicenseManager;
use Reservant\Licensing\LicenseState;
use Reservant\Licensing\LocalKeyLicense;
use Reservant\Licensing\LocalPlanResolver;
use Reservant\Licensing\Providers;
use Reservant\Licensing\SiteEntitlements;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The seam a real validator arrives through, and the daily job that drives it.
 *
 * `LocalKeyLicense` is a placeholder for a platform that does not exist yet, so the thing worth
 * proving here is that replacing it costs one filter and nothing else - no caller, no job and no
 * scheduling changes when the vendor is finally chosen.
 */
final class LicenseProvidersTest extends ReservantTestCase {

	public function test_the_default_manager_is_the_local_stub(): void {
		self::assertInstanceOf( LocalKeyLicense::class, Providers::get() );
	}

	public function test_a_site_can_swap_in_its_own_manager(): void {
		$mine = new SpyLicenseManager();
		add_filter( 'reservant/license_manager', static fn (): LicenseManager => $mine, 10, 1 );

		self::assertSame( $mine, Providers::get() );
	}

	/** Third-party code returning junk must not fatal the site - the `Payment\Providers` guard. */
	public function test_a_filter_returning_something_else_is_ignored_rather_than_fatal(): void {
		add_filter( 'reservant/license_manager', static fn (): string => 'not a manager', 10, 1 );

		self::assertInstanceOf( LocalKeyLicense::class, Providers::get() );
	}

	public function test_resolution_is_memoized_until_it_is_reset(): void {
		$first = Providers::get();
		self::assertSame( $first, Providers::get() );

		Providers::reset();
		add_filter( 'reservant/license_manager', static fn (): LicenseManager => new SpyLicenseManager(), 10, 1 );

		self::assertInstanceOf( SpyLicenseManager::class, Providers::get() );
	}

	public function test_the_recheck_job_is_registered_and_already_scheduled(): void {
		// `Plugin::register()` runs on every `plugins_loaded`, including this process's bootstrap,
		// so the recurring re-check already exists without this test scheduling anything.
		self::assertNotFalse( has_action( Jobs::LICENSE, array( Jobs::class, 'licenseRecheck' ) ) );
		self::assertTrue( as_has_scheduled_action( Jobs::LICENSE, array(), 'reservant' ) );
	}

	public function test_the_job_asks_the_resolved_manager_to_revalidate(): void {
		$spy = new SpyLicenseManager();
		Providers::reset();
		add_filter( 'reservant/license_manager', static fn (): LicenseManager => $spy, 10, 1 );

		Jobs::licenseRecheck();

		self::assertSame( 1, $spy->revalidations );
	}

	/**
	 * A failing re-check is an expected, handled condition (it opens the grace window), so this one
	 * job swallows rather than failing its action - and a manager filtered in by a site is
	 * third-party code, so the catch is `\Throwable`. The exception still reaches
	 * `reservant/error`, the documented channel for swallowed failures.
	 */
	public function test_a_manager_that_explodes_does_not_fail_the_scheduled_action(): void {
		$seen = array();
		add_action( 'reservant/error', static function ( \Throwable $e, string $context = '' ) use ( &$seen ): void {
			$seen[] = $context;
		}, 10, 2 );

		Providers::reset();
		add_filter( 'reservant/license_manager', static fn (): LicenseManager => new ExplodingLicenseManager(), 10, 1 );

		Jobs::licenseRecheck();

		self::assertContains( 'license_recheck', $seen, 'a swallowed failure must still be visible to an operator' );
	}

	/** End to end through the seam callers actually use, with nothing faked but the key check. */
	public function test_the_job_moves_a_real_license_through_the_state_machine(): void {
		Providers::reset();
		add_filter( 'reservant/license_manager', static fn (): LicenseManager => new LocalKeyLicense( true ), 10, 1 );

		$now = new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) );
		Providers::get()->activate( 'RSVT-JOBS-0000-ABCD', $now );

		Jobs::licenseRecheck();

		self::assertSame( LicenseState::Active, Providers::get()->status( $now )->state );
	}

	/**
	 * The entitlement set every caller reads is filtered ONCE, where the status is produced, rather
	 * than at each of the places that consume it. `AdminPage::navigation()`, REST route
	 * registration and the admin guards all hold a `LicenseStatus` already; asking each of them to
	 * remember a filter is asking for the one that forgets.
	 */
	public function test_a_site_can_narrow_its_own_entitlements_through_the_filter(): void {
		$now = new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) );
		$this->licenseThisSite();
		Providers::reset();
		SiteEntitlements::reset();

		add_filter(
			'reservant/entitlements',
			static fn (): Entitlements => Entitlements::fromSlugs( array( 'events' ) ),
			10,
			2
		);

		$entitlements = SiteEntitlements::current( $now );

		self::assertTrue( $entitlements->allows( Feature::Events ) );
		self::assertFalse( $entitlements->allows( Feature::Appointments ), 'the filter runs last and wins' );
	}

	/**
	 * The plan catalogue arrives through a seam of its own, and it is a SECOND seam on purpose.
	 *
	 * A vendor's "is this key genuine" service and its "what does this plan include" table are not
	 * always the same system, and a validator that answers both still leaves this plugin needing the
	 * mapping written down somewhere it can be replaced. Folding the resolver into `LicenseManager`
	 * would make swapping the catalogue mean reimplementing the state machine.
	 */
	public function test_the_default_resolver_is_the_local_stub(): void {
		self::assertInstanceOf( LocalPlanResolver::class, Providers::resolver() );
	}

	public function test_a_site_can_swap_in_its_own_resolver(): void {
		$mine = new SpyEntitlementResolver();
		add_filter( 'reservant/entitlement_resolver', static fn (): EntitlementResolver => $mine, 10, 1 );

		self::assertSame( $mine, Providers::resolver() );
	}

	/** The same third-party guard the manager filter gets, for the same reason. */
	public function test_a_resolver_filter_returning_something_else_is_ignored_rather_than_fatal(): void {
		add_filter( 'reservant/entitlement_resolver', static fn (): string => 'not a resolver', 10, 1 );

		self::assertInstanceOf( LocalPlanResolver::class, Providers::resolver() );
	}

	/** One `reset()` clears both memos - a test that swaps a manager usually swaps the plans too. */
	public function test_resolver_resolution_is_memoized_until_it_is_reset(): void {
		$first = Providers::resolver();
		self::assertSame( $first, Providers::resolver() );

		Providers::reset();
		add_filter( 'reservant/entitlement_resolver', static fn (): EntitlementResolver => new SpyEntitlementResolver(), 10, 1 );

		self::assertInstanceOf( SpyEntitlementResolver::class, Providers::resolver() );
	}

	/** Third-party code again, and the same guard: junk is ignored, never fatal. */
	public function test_an_entitlements_filter_returning_junk_is_ignored(): void {
		$now = new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) );
		$this->licenseThisSite();
		Providers::reset();
		SiteEntitlements::reset();

		add_filter( 'reservant/entitlements', static fn (): string => 'not an entitlement set', 10, 2 );

		self::assertTrue( SiteEntitlements::current( $now )->allows( Feature::Appointments ) );
	}
}

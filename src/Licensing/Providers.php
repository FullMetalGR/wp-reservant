<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * Decides which `LicenseManager` and which `EntitlementResolver` this request gets - the licensing
 * twin of `Application\Payment\Providers`, and deliberately the same shape so that neither has a
 * surprise in it for anyone who has read the other.
 *
 * The default is `LocalKeyLicense`, the stub standing in for a validator platform that does not
 * exist yet. The filter is what makes that temporary: `reservant/license_manager` lets the real
 * remote implementation be dropped in without touching a single caller, which is what keeps
 * licensing abstracted behind an interface while the vendor stays undecided.
 *
 * Resolution is memoized per request because a licence status is asked on ordinary admin requests
 * and re-resolving would re-run the filter chain each time. `reset()` exists for the tests that swap
 * implementations between cases, and for nothing else.
 *
 * A filter returning something of the wrong type is ignored rather than fatal - third party code,
 * guarded exactly as `Payment\Providers` and `Notifications\Mailer` guard theirs.
 *
 * The RESOLVER is a second seam and not a method on the manager, because a vendor's "is this key
 * genuine" service and its "what does this plan include" table are not always the same system. A
 * site that only wants to correct the plan mapping should not have to reimplement the state machine
 * to do it.
 */
final class Providers {

	private static ?LicenseManager $resolved = null;

	private static ?EntitlementResolver $resolver = null;

	/** The license manager for this request. */
	public static function get(): LicenseManager {
		if ( null !== self::$resolved ) {
			return self::$resolved;
		}

		$default  = new LocalKeyLicense();
		$filtered = apply_filters( 'reservant/license_manager', $default );

		self::$resolved = $filtered instanceof LicenseManager ? $filtered : $default;
		return self::$resolved;
	}

	/**
	 * The entitlement resolver for this request.
	 *
	 * Only `LicenseManager::activate()` and `revalidate()` should ask - see `EntitlementResolver`
	 * for why `status()` must not.
	 */
	public static function resolver(): EntitlementResolver {
		if ( null !== self::$resolver ) {
			return self::$resolver;
		}

		$default  = new LocalPlanResolver();
		$filtered = apply_filters( 'reservant/entitlement_resolver', $default );

		self::$resolver = $filtered instanceof EntitlementResolver ? $filtered : $default;
		return self::$resolver;
	}

	/**
	 * Drop both memoized answers. For tests that install a fake between cases.
	 *
	 * One method rather than two, because the pair is nearly always swapped together: a test that
	 * installs a fake validator is usually testing what that validator's plan resolves to, and a
	 * `reset()` that cleared only half would leave the previous run's resolver answering for it.
	 */
	public static function reset(): void {
		self::$resolved = null;
		self::$resolver = null;
	}
}

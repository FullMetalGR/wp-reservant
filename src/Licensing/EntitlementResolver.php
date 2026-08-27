<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * Turns whatever a validator calls a plan into the `Feature` set it buys.
 *
 * It exists because no vendor sends module slugs. A validator answers with a plan id, a product id,
 * a price id or a tier name - whatever its own catalogue is keyed on - and something has to map that
 * onto this plugin's four sellable units. Keeping that mapping behind its own seam is what lets the
 * remote validator arrive later as a `Providers` filter rather than an edit to `LicenseStatus`,
 * `AdminGuard` or a single route.
 *
 * **Only `LicenseManager::activate()` and `revalidate()` may call this**, the two methods already
 * permitted to reach a validator. `status()` must not: it is asked on every request a user is
 * waiting on, and it promises to read no options and touch no network. That promise is exactly why
 * the RESOLVED slug list is stored on the `reservant_license` row rather than recomputed - the set
 * has to be a stored fact for `statusAt()` to build a status in all five branches without reading
 * anything.
 *
 * An implementation MUST NOT throw to mean "I do not know this plan" - the same rule
 * `LicenseManager` lives by. Not knowing is an ordinary answer with an ordinary return value, and
 * `Entitlements::none()` is it.
 */
interface EntitlementResolver {

	/**
	 * What this plan buys.
	 *
	 * @param string $plan The validator's own identifier, exactly as it sent it - never normalised
	 *                     by the caller, because only an implementation knows what its vendor's ids
	 *                     look like. The empty string is a legitimate input, meaning the validator
	 *                     named no plan at all.
	 */
	public function resolve( string $plan ): Entitlements;
}

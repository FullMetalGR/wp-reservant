<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * What this site may USE, as every gate should ask it: the licence's own answer with
 * `reservant/entitlements` run over the top.
 *
 * One home for the filter, rather than applying it at each place that consumes a status. REST route
 * registration and `Admin\AdminPage::navigation()` both ask this question and both run on ordinary
 * requests, so a second copy of the hook call is a second thing to get wrong - and the one that
 * gets forgotten is the one that leaves a screen and its routes disagreeing.
 *
 * Deliberately NOT a wrapper around `Providers::get()`. That resolver is documented as having the
 * same shape as `Application\Payment\Providers` so neither surprises anyone who has read the other,
 * and handing back a decorated manager instead of the one a site installed is exactly that surprise.
 * The licence SCREEN still asks `Providers::get()->status()` directly, because there the subject is
 * the key rather than the features.
 *
 * Memoized per request, because route registration asks on every REST call and re-running a filter
 * chain per route would be a chain per route. `reset()` exists for the tests that change the answer
 * between cases, and for nothing else.
 */
final class SiteEntitlements {

	private static ?Entitlements $resolved = null;

	/**
	 * The first call in a request decides. A licence does not change halfway through one, and a
	 * gate that answered differently at the top and the bottom of the same request would be worse
	 * than either answer.
	 */
	public static function current( \DateTimeImmutable $nowUtc ): Entitlements {
		if ( null !== self::$resolved ) {
			return self::$resolved;
		}

		$constant = defined( 'RESERVANT_ENTITLEMENTS' ) ? (string) constant( 'RESERVANT_ENTITLEMENTS' ) : null;

		/**
		 * **A manager that THROWS grants everything**, which is the same ruling
		 * `Rest\Admin\AdminGuard::licensed()` already made and for the same reason: `status()` is
		 * forbidden from touching the network, so a throw is a fault in a `reservant/license_manager`
		 * implementation rather than an outage, and somebody else's failure must not turn a paying
		 * customer's plugin off. It matters more here than there. This is the only gate that runs
		 * during `rest_api_init`, so falling closed would unregister eight routes and hide the
		 * screens that drive them - a broken third-party filter would present as a plugin that
		 * silently lost half its features, with nothing on any screen naming the cause.
		 *
		 * Note this is NOT the corrupt-row rule, which does fall closed. A garbled slug list is the
		 * site telling us what it bought, badly; an exception is the site telling us nothing at all.
		 *
		 * The filter does not run on this path. Its contract hands subscribers a `LicenseStatus`,
		 * and the call that would have produced one is exactly the call that just failed; inventing
		 * a status to satisfy the signature would tell every subscriber a fact nobody established.
		 * The constant still applies, because a developer whose manager is broken is precisely who
		 * needs `RESERVANT_ENTITLEMENTS` to keep working.
		 */
		try {
			$status = Providers::get()->status( $nowUtc );
		} catch ( \Throwable $e ) {
			do_action( 'reservant/error', $e );
			self::$resolved = self::granted( $constant, Entitlements::all() );
			return self::$resolved;
		}

		$default = self::granted( $constant, $status->entitlements );

		/**
		 * Runs LAST and wins, which is how every other filtered default in this plugin behaves.
		 * A return that is not an `Entitlements` is ignored rather than fatal - third-party code,
		 * guarded exactly as `Providers::get()` guards `reservant/license_manager`.
		 *
		 * @var mixed $filtered
		 */
		$filtered = apply_filters( 'reservant/entitlements', $default, $status );

		self::$resolved = $filtered instanceof Entitlements ? $filtered : $default;
		return self::$resolved;
	}

	/**
	 * The default the filter is handed: what `RESERVANT_ENTITLEMENTS` names, or the licence's own
	 * set when the constant is absent.
	 *
	 * The constant GRANTS rather than narrows, and ahead of licence state. That direction is what
	 * puts any of the nine packagings one `wp-config.php` line away on a site with no key at all,
	 * which is the only way a developer ever watches the gate refuse something. Precedence is
	 * constant, then filter.
	 *
	 * Its value arrives as an argument rather than being read here, following
	 * `Plugin::devToolsAllowed()`, so the branch is testable without a process-wide `define()`.
	 * A slug this build does not sell is dropped by `Entitlements::fromSlugs()`: a typo in a
	 * wp-config line should cost a feature, not the site.
	 *
	 * @param string|null $constant `RESERVANT_ENTITLEMENTS` if defined, null when it is not.
	 */
	public static function granted( ?string $constant, Entitlements $licensed ): Entitlements {
		if ( null === $constant ) {
			return $licensed;
		}

		return Entitlements::fromSlugs( array_map( 'trim', explode( ',', $constant ) ) );
	}

	/**
	 * Drop the memoized answer.
	 *
	 * Called by `LicenseRecord::persist()` and `LicenseRecord::clear()`, the only two writers of the
	 * row this answer is derived from, so activating or deactivating a key inside a request cannot
	 * leave a gate later in that same request quoting the licence the site had before the call. Also
	 * called by the integration harness, which runs many "requests" in one process.
	 */
	public static function reset(): void {
		self::$resolved = null;
	}
}

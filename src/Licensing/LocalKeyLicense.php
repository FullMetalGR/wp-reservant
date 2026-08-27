<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * **The placeholder for a remote validator that does not exist yet.**
 *
 * The shape is settled - premium only, key activation bound to a domain - and the vendor is
 * undecided. The platform that mints keys and answers "is this one genuine" has
 * not been built, so this class stands in for it, and the file is named for what it is so that
 * nobody has to read the code to find that out.
 *
 * **TWO things here are fake, and the second is easy to miss.**
 *
 * `accepts()` is the obvious one: "is this key genuine". The other is the PLAN. A real validator
 * answers with a plan or product identifier that an `EntitlementResolver` maps onto `Feature`
 * cases; no local key carries one, so this stub reports a plan naming every unit this build sells
 * and hands it to the resolver like any other. That is not a convenience. A stub that accepted the
 * key and resolved nothing would leave the development site holding an ACTIVE licence entitled to
 * nothing at all - every catalog screen gone, every feature route 404 - with the gate looking broken
 * exactly where it is working. It would not even show up at activation, because `revalidate()` runs
 * daily and would overwrite a grandfathered grant within 24 hours.
 *
 * Note what this stub does NOT do: decide the mapping. The plan goes through `Providers::resolver()`
 * exactly as a remote validator's would, so the fake is the plan STRING and nothing downstream of
 * it - and a site that installs its own resolver changes what a local key grants without touching a
 * line of the state machine.
 *
 * Everything else - the state machine, the storage, the domain binding and the grace window - is
 * real, runs against the real `reservant_license` row, and is the same code a remote implementation
 * will drive. When the platform exists, the replacement is a class that answers `accepts()` over
 * HTTP and resolves a real plan, plus a `reservant/license_manager` filter - not a rewrite of
 * anything below.
 *
 * A key is accepted when EITHER its SHA-256 matches `TEST_KEY_HASH` (one built-in key, so the dev
 * site can activate; only the hash is in the repository, never the plaintext) OR dev mode is on, in
 * which case any non-empty key activates. Dev mode is `RESERVANT_LICENSE_DEV`, and it follows the
 * `Plugin::devToolsAllowed()` precedent of taking an explicit override so the branch is testable
 * without a process-wide `define()`.
 *
 * What this stub does NOT fake, and a remote one will have to answer: seat counts, expiry dates,
 * product tiers, and the difference between "your key is not genuine" and "I could not reach the
 * server". That last one is why every failing `revalidate()` here goes to grace - see
 * `revalidate()`.
 */
final class LocalKeyLicense implements LicenseManager {

	/**
	 * SHA-256 of the one built-in key. The plaintext is deliberately NOT in this repository: a key
	 * committed next to its own check is a key every customer has.
	 *
	 * The hash this replaces was generated before its plaintext was written down anywhere, which
	 * made the built-in key unusable and left the demo site relying on a hash patched into the zip
	 * at packaging time and never committed. Every rebuild from a clean checkout silently
	 * un-licensed that site, and the symptom - settings writes answering 403 for no visible reason -
	 * names nothing that would lead anybody here. The hash is committed for that reason: the
	 * plaintext is still absent, so this gives away no more than the previous value did.
	 */
	private const TEST_KEY_HASH = 'e93b962a3a76ed61d12dc1771fb2c7cca58325a98821abf28b7cb186687c203e';

	/**
	 * @param bool|null $devMode Explicit override, or null to read `RESERVANT_LICENSE_DEV`. The
	 *                           override exists for tests, which need to drive the real state
	 *                           machine from both sides of the accept/refuse decision within one
	 *                           process - a constant can only be defined once, and defining it would
	 *                           leak into every later test in the run.
	 */
	public function __construct( private readonly ?bool $devMode = null ) {}

	/**
	 * Stores this key against this domain, accepted or refused, and reports the result.
	 *
	 * Both outcomes are written, because both are true things that just happened - see
	 * `LicenseManager::activate()` on why a refusal must not leave a stale success in place.
	 *
	 * An empty submit is the one input that writes NOTHING and reports what is already stored. It is
	 * not an activation attempt: there is no key in it to accept or to refuse, and deactivating has
	 * its own method. Treated as a refusal it would store an empty row, and an empty row reads as
	 * `Inactive` - so a stray form post with a blank field would silently unlicense a paying site.
	 * That is the single worst outcome available on this path, and it is available for free unless
	 * this returns early.
	 */
	public function activate( string $key, \DateTimeImmutable $nowUtc ): LicenseStatus {
		$key    = trim( $key );
		$domain = SiteDomain::current();

		if ( '' === $key ) {
			return LicenseRecord::load()->statusAt( $nowUtc, $domain );
		}

		// The plan is the second fake - see the class docblock. It goes through the real
		// `EntitlementResolver` seam rather than being turned into a set here, so the mapping has
		// exactly one home and a site that installs its own resolver changes what this stub grants
		// without touching the state machine.
		$plan   = self::plan();
		$record = self::accepts( $key, $this->devModeActive() )
			? LicenseRecord::activated( $key, $domain, $nowUtc, Providers::resolver()->resolve( $plan ), $plan )
			: LicenseRecord::rejected( $key, $domain );

		$record->persist();
		return $record->statusAt( $nowUtc, $domain );
	}

	/**
	 * Forgets the row entirely. A remote implementation also releases the seat at the platform, and
	 * still returns `Inactive` if that call fails (see the interface).
	 */
	public function deactivate( \DateTimeImmutable $nowUtc ): LicenseStatus {
		LicenseRecord::clear();
		return LicenseRecord::none()->statusAt( $nowUtc, SiteDomain::current() );
	}

	/**
	 * Re-asks about the stored key.
	 *
	 * Two cases short-circuit without writing anything, because in both there is nothing to ask:
	 * no key at all, and a key bound to a different domain. The second is the load-bearing one - a
	 * re-check on a clone must not touch the record, or the clone would rewrite the check history
	 * (or the grace clock) of a row that describes the real site. The domain is re-read here rather
	 * than trusted from the row for the same reason it is never rebound: the stored domain is the
	 * claim, the live one is the fact.
	 *
	 * A refusal starts the grace window rather than invalidating, and it does so unconditionally,
	 * because this seam cannot tell a genuine "that key is revoked" from "the validator was down".
	 * A real implementation that CAN tell them apart is where an immediate `Invalid` could be
	 * introduced - it must be the validator's explicit verdict, never the client's inference from a
	 * failure.
	 */
	public function revalidate( \DateTimeImmutable $nowUtc ): LicenseStatus {
		$record = LicenseRecord::load();
		$domain = SiteDomain::current();

		if ( '' === $record->key() || $record->domain() !== $domain ) {
			return $record->statusAt( $nowUtc, $domain );
		}

		// The plan is resolved AGAIN here, not carried over from activation: this is the only path a
		// plan change has into a running site, and it is what makes the grandfathering grant expire
		// on its own within a day (see `LicenseRecord::withSuccessfulCheck()`).
		$plan = self::plan();
		$next = self::accepts( $record->key(), $this->devModeActive() )
			? $record->withSuccessfulCheck( $nowUtc, Providers::resolver()->resolve( $plan ), $plan )
			: $record->withFailedCheck( $nowUtc );

		$next->persist();
		return $next->statusAt( $nowUtc, $domain );
	}

	/** One option read and a comparison. No network, no write - see the interface. */
	public function status( \DateTimeImmutable $nowUtc ): LicenseStatus {
		return LicenseRecord::load()->statusAt( $nowUtc, SiteDomain::current() );
	}

	/**
	 * THE FAKE. Everything else in this class is real.
	 *
	 * A pure function of its two inputs so the whole decision is pinned by a unit test with no
	 * WordPress and no `define()` - the `Plugin::devToolsAllowed()` shape, for the same reason.
	 *
	 * `hash_equals()` rather than `===` because the comparison is against a secret's digest, and
	 * the habit is cheaper to keep than to acquire once a real validator's token is being compared
	 * here instead.
	 *
	 * The empty-key guard is belt and braces: both callers already refuse to reach here with one
	 * (`activate()` returns early, `revalidate()` has nothing stored to ask about), but a predicate
	 * that answered "yes, in dev mode" to a key that does not exist would be a bad predicate.
	 */
	public static function accepts( string $key, bool $devMode ): bool {
		if ( '' === $key ) {
			return false;
		}
		if ( $devMode ) {
			return true;
		}
		return hash_equals( self::TEST_KEY_HASH, hash( 'sha256', $key ) );
	}

	/**
	 * The plan identifier this stub reports, which names every unit this build sells.
	 *
	 * Derived from `Feature::cases()` rather than written out, so a fifth sellable unit cannot leave
	 * the development site quietly missing it. Its comma-separated shape is what `LocalPlanResolver`
	 * reads, and is the same shape `RESERVANT_ENTITLEMENTS` takes - one syntax for a slug list, not
	 * two.
	 */
	private static function plan(): string {
		return implode( ',', array_map( static fn ( Feature $feature ): string => $feature->value, Feature::cases() ) );
	}

	/** The constructor override wins in both directions; absent, the constant decides; absent, off. */
	private function devModeActive(): bool {
		return $this->devMode ?? ( defined( 'RESERVANT_LICENSE_DEV' ) && (bool) RESERVANT_LICENSE_DEV );
	}
}

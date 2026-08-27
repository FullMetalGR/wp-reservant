<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * What the license looks like from outside: the state, plus the four facts a guard or a settings
 * screen needs in order to say something useful about it.
 *
 * Every `LicenseManager` method returns one of these rather than `void` or `bool`, so no caller has
 * to write a state change and then read it back to learn what it did - a two-step that invites the
 * two answers to disagree.
 *
 * It carries the MASKED key and never the key itself. The plaintext is stored (a remote validator
 * has to re-send it) but it is a credential, and this object is what reaches an admin screen, a REST
 * payload and any listener a site cares to attach - so the value that travels is the one that cannot
 * be used to license a second install.
 */
final class LicenseStatus {

	/**
	 * @param string                  $maskedKey     Asterisks plus at most the last 4 characters;
	 *                                               empty when there is no key at all.
	 * @param string                  $domain        The domain the key is BOUND to, which on
	 *                                               `DomainMismatch` is deliberately not this site's.
	 * @param \DateTimeImmutable|null $lastCheckedAt Last SUCCESSFUL validation, null if never.
	 * @param \DateTimeImmutable|null $graceEndsAt   Non-null only in `Grace` - outside it there is no
	 *                                               deadline to show, and a stale one on screen would
	 *                                               read as a threat that is not real.
	 * @param Entitlements            $entitlements  What this site may USE, which is a separate
	 *                                               question from whether the key is valid. No
	 *                                               default on purpose: every construction site has
	 *                                               to answer for it rather than inherit a silent
	 *                                               one, because a wrong silent answer here is
	 *                                               either a locked-out customer or an unlicensed
	 *                                               feature.
	 * @param string                  $plan          The validator's OWN identifier for this licence,
	 *                                               verbatim, or '' when none was named. Kept beside
	 *                                               the resolved set because the two answer different
	 *                                               questions: the set is what the plan granted, and
	 *                                               support conversations start from what the plan
	 *                                               WAS. Defaulted, unlike `$entitlements`, because
	 *                                               no guard reads it - a silent '' costs a support
	 *                                               agent one question, not a customer their
	 *                                               features.
	 * @param list<string>            $narrowed      The unit slugs the most recent resolve TOOK
	 *                                               AWAY, in canonical order, or empty when the last
	 *                                               one took nothing. A plain slug list rather than
	 *                                               an `Entitlements` because what was lost is often
	 *                                               an addon whose module stayed, and `Entitlements`
	 *                                               would drop a lone `staff` as an orphan - naming
	 *                                               nothing in the case an owner most needs named.
	 */
	public function __construct(
		public readonly LicenseState $state,
		public readonly string $maskedKey,
		public readonly string $domain,
		public readonly ?\DateTimeImmutable $lastCheckedAt,
		public readonly ?\DateTimeImmutable $graceEndsAt,
		public readonly Entitlements $entitlements,
		public readonly string $plan = '',
		public readonly array $narrowed = array(),
	) {}

	/**
	 * The one question callers actually ask, so they ask it once instead of assembling their own
	 * list of acceptable states.
	 *
	 * `Grace` counts as active: a site whose host had a DNS blip is not an unlicensed site. The
	 * reasoning lives on `LicenseState::isActive()`, which this delegates to so that the rule has
	 * exactly one home.
	 */
	public function isActive(): bool {
		return $this->state->isActive();
	}

	/**
	 * The same status entitled to something else. Everything a status says about the KEY - the
	 * state, the masked value, the bound domain, the check history - is untouched, because a site
	 * narrowing itself is not a site whose licence changed.
	 */
	public function withEntitlements( Entitlements $entitlements ): self {
		return new self(
			$this->state,
			$this->maskedKey,
			$this->domain,
			$this->lastCheckedAt,
			$this->graceEndsAt,
			$entitlements,
			$this->plan,
			$this->narrowed
		);
	}
}

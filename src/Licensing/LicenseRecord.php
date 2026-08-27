<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * The stored license row, and the derivation of a `LicenseStatus` from it.
 *
 * **Its own option, `reservant_license`, deliberately not a field inside `reservant_settings`.**
 * `Settings` is handed wholesale to the admin SPA and round-tripped by `Settings::update()`; a
 * license key living in there would ride out to the browser with the currency and the TTLs, and any
 * settings write would rewrite it. Different data, different lifecycle, different audience, so a
 * different row. Non-autoloaded (`update_option( ..., false )`) like `reservant_settings`, because
 * nothing on an ordinary front-end request reads it.
 *
 * **Reads never throw**, for the reason `Settings::make()` gives at length: the screen that could
 * repair a corrupt row is a screen that has to load on top of it. Here the stakes are sharper still
 * - a row this class refused to read would be an owner who has PAID and cannot get back to `Active`,
 * because activating is itself a read-modify-write of this row. So every field degrades to its empty
 * value independently, and the emptiest possible reading of a corrupt row is `Inactive`: enter your
 * key again. Nothing in this plugin can write a malformed row (only this class writes it), so this
 * is recovery from outside interference, not a path the code takes.
 *
 * **The state is DERIVED, never stored.** There is no `state` column, and that is what makes grace
 * expiry work without a job: `statusAt()` compares the stored grace START to the instant it is asked
 * about, so a license whose window ran out is `Invalid` the moment anyone looks, even on a site
 * whose Action Scheduler queue has not run in a month. Storing a deadline instead would also have to
 * be migrated the day `GRACE_DAYS` changes; storing the start never does.
 */
final class LicenseRecord {

	private const OPTION = 'reservant_license';

	/**
	 * How long a previously-good license keeps working while re-checks are failing.
	 *
	 * Deliberately NOT filterable, unlike almost every other number in this plugin: a site that
	 * could set its own grace window could set it to a century, and "how long may an unverified
	 * license run" is the one question the licensed site does not get a vote on.
	 */
	public const GRACE_DAYS = 14;

	/**
	 * Marks the one-time grandfathering as done.
	 *
	 * Its OWN option rather than a reading of `reservant_version`, which advances on every release:
	 * a grant keyed to "the version changed" would re-run forever, and each re-run would silently
	 * undo whatever downgrade the daily re-check had correctly applied since the last one.
	 */
	private const GRANDFATHERED = 'reservant_entitlements_grandfathered';

	private const STORED_FORMAT = 'Y-m-d H:i:s';

	/** @var array{key:string,domain:string,last_check:string,grace_started:string,rejected:bool,entitlements:list<string>,plan:string,narrowed:list<string>} */
	private const EMPTY = array(
		'key'           => '',
		'domain'        => '',
		'last_check'    => '',
		'grace_started' => '',
		'rejected'      => false,
		'entitlements'  => array(),
		'plan'          => '',
		'narrowed'      => array(),
	);

	/**
	 * @param array{key:string,domain:string,last_check:string,grace_started:string,rejected:bool,entitlements:list<string>,plan:string,narrowed:list<string>} $values
	 */
	private function __construct( private readonly array $values ) {}

	/** The row as stored, or the empty record when there is nothing (or nothing readable) there. */
	public static function load(): self {
		return self::fromStored( get_option( self::OPTION ) );
	}

	/**
	 * Coercion, split out from `load()` so the leniency itself is unit-testable with no WordPress
	 * bootstrap - the same reason `Plugin::devToolsAllowed()` is a pure function of its inputs.
	 *
	 * Per field, exactly like `Settings::coerce()`: one unreadable value must not discard the good
	 * ones beside it. A malformed value is REPLACED, never repaired - a timestamp that does not
	 * match the stored format becomes "no timestamp" rather than something `strtotime()` guessed at.
	 */
	public static function fromStored( mixed $stored ): self {
		if ( ! is_array( $stored ) ) {
			return self::none();
		}

		$key      = $stored['key'] ?? null;
		$domain   = $stored['domain'] ?? null;
		$rejected = $stored['rejected'] ?? null;

		return new self(
			array(
				'key'           => is_string( $key ) ? $key : '',
				'domain'        => is_string( $domain ) ? $domain : '',
				'last_check'    => self::timestampOrEmpty( $stored['last_check'] ?? null ),
				'grace_started' => self::timestampOrEmpty( $stored['grace_started'] ?? null ),
				'rejected'      => is_bool( $rejected ) ? $rejected : false,
				// Through the value object and back, so a junk row degrades to "entitled to
				// nothing" rather than throwing - the same leniency the four fields above get,
				// and the direction a corrupt row has to fall for a paid feature.
				'entitlements'  => Entitlements::fromSlugs( is_array( $stored['entitlements'] ?? null ) ? $stored['entitlements'] : array() )->toSlugs(),
				'plan'          => is_string( $stored['plan'] ?? null ) ? $stored['plan'] : '',
				// Filtered to slugs this build knows, so a junk row cannot put arbitrary strings on
				// an admin screen; unlike `entitlements` it is NOT put through `Entitlements`, which
				// would drop a lone addon and lose the very fact the notice exists to state.
				'narrowed'      => self::knownSlugs( $stored['narrowed'] ?? null ),
			)
		);
	}

	/** No license: a fresh install, or one the owner has deactivated. */
	public static function none(): self {
		return new self( self::EMPTY );
	}

	/**
	 * A key the validator has just accepted, bound to the domain it was accepted at.
	 *
	 * Built from nothing rather than from the previous record on purpose: activation REPLACES, and
	 * carrying a stale grace clock or an old domain across a fresh, successful activation would let
	 * a site inherit a failure that no longer describes it.
	 */
	public static function activated( string $key, string $domain, \DateTimeImmutable $nowUtc, Entitlements $entitlements, string $plan = '' ): self {
		return new self(
			array(
				'key'           => $key,
				'domain'        => $domain,
				'last_check'    => self::format( $nowUtc ),
				'grace_started' => '',
				'rejected'      => false,
				'entitlements'  => $entitlements->toSlugs(),
				'plan'          => $plan,
				// A fresh activation REPLACES, so it starts with nothing to announce - whatever a
				// previous plan took away is not news about the licence just installed.
				'narrowed'      => array(),
			)
		);
	}

	/**
	 * A key the validator refused at activation.
	 *
	 * The key is kept, not discarded, so the settings screen can show its last 4 characters back to
	 * the owner - "that is not the key I meant to paste" is the commonest cause and the cheapest to
	 * spot. `rejected` is the ONE flag that means Invalid outright, and only this path sets it:
	 * a refusal at activation is a human act with an immediate answer, where a failing periodic
	 * re-check is indistinguishable from an outage and gets the grace window instead.
	 */
	public static function rejected( string $key, string $domain ): self {
		return new self(
			array(
				'key'           => $key,
				'domain'        => $domain,
				'last_check'    => '',
				'grace_started' => '',
				'rejected'      => true,
				// A refused key resolved nothing, so there is nothing to store. `statusAt()` would
				// answer `none()` for an Invalid state anyway; writing the empty list keeps the row
				// from claiming a grant the state does not honour.
				'entitlements'  => array(),
				'plan'          => '',
				'narrowed'      => array(),
			)
		);
	}

	/**
	 * The validator said yes again. Clears the grace clock AND the rejection: a key that has become
	 * good (the invoice was paid, the seat was freed) should recover on its own rather than needing
	 * the owner to re-paste the same characters.
	 *
	 * It also RE-RESOLVES what the plan buys, which is how a plan change reaches a site at all and
	 * how the temporary grandfathering grant expires without anything having to remember that it
	 * was temporary.
	 *
	 * @param Entitlements $entitlements What the plan resolves to NOW.
	 * @param string       $plan         The identifier it resolved from, stored verbatim.
	 */
	public function withSuccessfulCheck( \DateTimeImmutable $nowUtc, Entitlements $entitlements, string $plan ): self {
		return new self(
			array(
				'key'           => $this->values['key'],
				'domain'        => $this->values['domain'],
				'last_check'    => self::format( $nowUtc ),
				'grace_started' => '',
				'rejected'      => false,
				'entitlements'  => $entitlements->toSlugs(),
				'plan'          => $plan,
				'narrowed'      => $this->narrowingAgainst( $entitlements ),
			)
		);
	}

	/**
	 * What to remember about a resolve that has just landed: what it TOOK AWAY, or what was already
	 * remembered, or nothing.
	 *
	 * Three cases, and the middle one is the one worth stating. A re-check that resolves the SAME
	 * set keeps whatever is already recorded, because the daily job would otherwise erase the notice
	 * within 24 hours - long before an owner who logs in on Monday could see what changed on
	 * Saturday. A resolve that takes something away replaces the record with what it took. And a
	 * resolve that gives something back clears it, because a notice naming features the site has
	 * again is worse than no notice at all.
	 *
	 * There is no fourth case for dismissal. The record describes the licence, not the reader, and
	 * a screen that wants to stop showing it is describing a preference - which is a thing the
	 * screen owns, exactly as `Admin\PaymentNotice` does.
	 *
	 * @return list<string>
	 */
	private function narrowingAgainst( Entitlements $entitlements ): array {
		$before = $this->values['entitlements'];
		$after  = $entitlements->toSlugs();

		$lost = array_values( array_diff( $before, $after ) );
		if ( array() !== $lost ) {
			return $lost;
		}

		return $before === $after ? $this->values['narrowed'] : array();
	}

	/**
	 * The validator did not say yes. Starts the grace clock if it is not already running, and
	 * otherwise changes NOTHING - the deadline is measured from the first failure, so a job that
	 * fires daily must not push it forward every day.
	 *
	 * A license already `rejected` is left alone: it never earned a grace window, and starting one
	 * here would silently promote an Invalid license to `isActive()` for a fortnight.
	 */
	public function withFailedCheck( \DateTimeImmutable $nowUtc ): self {
		if ( $this->values['rejected'] || '' !== $this->values['grace_started'] ) {
			return $this;
		}

		return new self(
			array(
				'key'           => $this->values['key'],
				'domain'        => $this->values['domain'],
				'last_check'    => $this->values['last_check'],
				'grace_started' => self::format( $nowUtc ),
				'rejected'      => false,
				'entitlements'  => $this->values['entitlements'],
				'plan'          => $this->values['plan'],
				'narrowed'      => $this->values['narrowed'],
			)
		);
	}

	/**
	 * Grant all four units to a licence row that predates entitlements - ONCE, on upgrade.
	 *
	 * A pre-packaging row carries no unit list, and `fromStored()` reads an absent list as "entitled
	 * to nothing" - which is the only safe reading of a row somebody has tampered with, and exactly
	 * the wrong one applied to every existing customer at once. Without this, installing the update
	 * turns a paying site's catalog screens off.
	 *
	 * **The grant is temporary and nothing has to remember that it is.** The daily re-check resolves
	 * the real plan and overwrites this, so a grandfathered site on a narrower plan downgrades within
	 * 24 hours and gets a narrowing notice naming what went. That is why this can be a blunt "grant
	 * everything" rather than a guess at what each site bought: it is a floor under the 24 hours, not
	 * a decision about anybody's licence.
	 *
	 * A row that ALREADY names its units is left alone, and a site with no row is not handed one -
	 * there is nothing to restore in either case. The marker advances regardless, so the question is
	 * asked exactly once in a site's lifetime.
	 */
	public static function grandfatherExistingInstalls(): void {
		if ( '' !== (string) get_option( self::GRANDFATHERED, '' ) ) {
			return;
		}
		update_option( self::GRANDFATHERED, '1', false );

		$stored = get_option( self::OPTION );
		if ( ! is_array( $stored ) || array() === $stored ) {
			return;
		}
		if ( array() !== ( is_array( $stored['entitlements'] ?? null ) ? $stored['entitlements'] : array() ) ) {
			return;
		}

		// Through `fromStored()` so the rest of the row gets the same coercion any read gives it -
		// this is the one write in the class that starts from bytes somebody else's version wrote.
		$values                 = self::fromStored( $stored )->values;
		$values['entitlements'] = Entitlements::all()->toSlugs();
		( new self( $values ) )->persist();
	}

	public function persist(): void {
		update_option( self::OPTION, $this->values, false );
		// The stored slug list has just changed, so the answer derived from it is stale.
		SiteEntitlements::reset();
	}

	/**
	 * Removes the row entirely - what deactivation does.
	 *
	 * A delete rather than a write of `EMPTY`, because `fromStored()` reads the two identically and
	 * of the two only the delete is honest about there being nothing left to remember.
	 */
	public static function clear(): void {
		delete_option( self::OPTION );
		// Same reason as `persist()`: this site's features changed with the row.
		SiteEntitlements::reset();
	}

	/**
	 * The slugs of this build's own units, in canonical order, from whatever was stored.
	 *
	 * Deliberately not `Entitlements::fromSlugs()->toSlugs()`: that would drop an addon whose module
	 * is absent, and a narrowing record is very often exactly that - `staff` gone while
	 * `appointments` stayed. Filtering to KNOWN slugs still keeps a corrupt row from putting
	 * arbitrary strings on an admin screen, which is the part that matters.
	 *
	 * @return list<string>
	 */
	private static function knownSlugs( mixed $stored ): array {
		if ( ! is_array( $stored ) ) {
			return array();
		}

		$known = array();
		foreach ( Feature::cases() as $feature ) {
			if ( in_array( $feature->value, $stored, true ) ) {
				$known[] = $feature->value;
			}
		}
		return $known;
	}

	/** The stored plaintext key, or '' when there is none. Only a validator should ever want this. */
	public function key(): string {
		return $this->values['key'];
	}

	/** The domain this key is bound to, which is not necessarily this site's. */
	public function domain(): string {
		return $this->values['domain'];
	}

	/**
	 * The state this row implies at a given instant, on a given site.
	 *
	 * Pure: both the clock and the site are arguments, so every branch below is reachable from a
	 * unit test and nothing here reads an option or a global.
	 *
	 * The order of the tests is the point:
	 *
	 * 1. No key at all is `Inactive` - the fresh install, and the reading a corrupt row degrades to.
	 * 2. The DOMAIN is checked before anything the validator ever said, because a mismatch means the
	 *    check history in this row was written about a DIFFERENT installation. A staging clone
	 *    carrying a copy of production's option row must be told "this license belongs to another
	 *    site", not handed production's verdict about itself. Nothing rebinds: auto-rebinding would
	 *    let one production license silently cover every clone, which is the entire point of binding
	 *    to a domain in the first place.
	 * 3. A rejection at activation is `Invalid` outright - see `rejected()`.
	 * 4. A running grace clock is `Grace` until its deadline and `Invalid` from the deadline on. The
	 *    comparison is strict, so the deadline instant itself has already run out.
	 */
	public function statusAt( \DateTimeImmutable $nowUtc, string $currentDomain ): LicenseStatus {
		if ( '' === $this->values['key'] ) {
			return $this->statusOf( LicenseState::Inactive, '', '', null, null );
		}

		$masked    = self::mask( $this->values['key'] );
		$domain    = $this->values['domain'];
		$lastCheck = self::parse( $this->values['last_check'] );

		if ( $domain !== $currentDomain ) {
			return $this->statusOf( LicenseState::DomainMismatch, $masked, $domain, $lastCheck, null );
		}

		if ( $this->values['rejected'] ) {
			return $this->statusOf( LicenseState::Invalid, $masked, $domain, $lastCheck, null );
		}

		$graceStarted = self::parse( $this->values['grace_started'] );
		if ( null !== $graceStarted ) {
			$deadline = $graceStarted->add( new \DateInterval( 'P' . self::GRACE_DAYS . 'D' ) );
			return $nowUtc < $deadline
				? $this->statusOf( LicenseState::Grace, $masked, $domain, $lastCheck, $deadline )
				: $this->statusOf( LicenseState::Invalid, $masked, $domain, $lastCheck, null );
		}

		return $this->statusOf( LicenseState::Active, $masked, $domain, $lastCheck, null );
	}

	/**
	 * The one place licence STATE turns into an entitlement set:
	 *
	 *     $entitlements = $state->isActive() ? $stored : Entitlements::none();
	 *
	 * `LicenseState::isActive()` already means "the site may use what it paid for" and is already
	 * true for exactly `Active` and `Grace`, so `Invalid`, `Inactive` and `DomainMismatch` lock
	 * without anybody maintaining a list - and a sixth state cannot silently break a list that does
	 * not exist. `Grace` deliberately does not lock: the window exists because a failing re-check
	 * cannot be told apart from somebody else's DNS outage, and stripping a paying customer's menus
	 * over that is the exact failure it was built to prevent.
	 *
	 * The two axes stay separate. This decides what a site may USE; `AdminGuard::configureSite()`
	 * decides whether it may WRITE, and an expired site is refused on both for two different
	 * reasons.
	 */
	private function statusOf( LicenseState $state, string $masked, string $domain, ?\DateTimeImmutable $lastCheck, ?\DateTimeImmutable $graceEnds ): LicenseStatus {
		return new LicenseStatus(
			$state,
			$masked,
			$domain,
			$lastCheck,
			$graceEnds,
			$state->isActive() ? Entitlements::fromSlugs( $this->values['entitlements'] ) : Entitlements::none(),
			$this->values['plan'],
			$this->values['narrowed']
		);
	}

	/**
	 * Last 4 characters behind a fixed run of asterisks.
	 *
	 * The run is fixed rather than proportional so the masked form does not leak the key's length,
	 * and a key of 4 characters or fewer is masked ENTIRELY - "the last four" of a four-character
	 * key is the whole key, and this method's promise is that its output can never license anything.
	 */
	private static function mask( string $key ): string {
		return str_repeat( '*', 8 ) . ( strlen( $key ) > 4 ? substr( $key, -4 ) : '' );
	}

	private static function format( \DateTimeImmutable $instant ): string {
		return $instant->setTimezone( new \DateTimeZone( 'UTC' ) )->format( self::STORED_FORMAT );
	}

	/**
	 * The leading `!` resets every field the format does not name, so a stored instant carries no
	 * microseconds off the wall clock - two timestamps a fortnight apart must compare on the
	 * calendar, not on whatever fraction of a second the parse happened at.
	 */
	private static function parse( string $stored ): ?\DateTimeImmutable {
		if ( '' === $stored ) {
			return null;
		}
		$parsed = \DateTimeImmutable::createFromFormat( '!' . self::STORED_FORMAT, $stored, new \DateTimeZone( 'UTC' ) );
		return false === $parsed ? null : $parsed;
	}

	/**
	 * A stored timestamp, or '' for anything that is not exactly one.
	 *
	 * Both halves are doing real work. The regex rejects anything of the wrong SHAPE, and the
	 * round-trip rejects anything of the right shape that is not a real instant: `createFromFormat()`
	 * does not fail on `2026-13-45 99:99:99`, it rolls the overflow forward into a real (and wrong)
	 * date, and a grace deadline invented out of a corrupt row is worse than no deadline at all.
	 */
	private static function timestampOrEmpty( mixed $value ): string {
		if ( ! is_string( $value ) || 1 !== preg_match( '/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/', $value ) ) {
			return '';
		}
		$parsed = \DateTimeImmutable::createFromFormat( '!' . self::STORED_FORMAT, $value, new \DateTimeZone( 'UTC' ) );
		return false !== $parsed && $parsed->format( self::STORED_FORMAT ) === $value ? $value : '';
	}
}

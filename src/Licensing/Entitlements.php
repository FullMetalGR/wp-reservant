<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * The set of modules and addons a site's licence permits.
 *
 * Distinct from licence STATE, which is whether the key is valid at all: a valid key still entitles
 * a site to only what was bought, and the two stay separate checks because they gate different
 * things. Licence state gates configuration writes; entitlements gate whether a feature exists.
 *
 * One general predicate and no named ones (`hasEvents()`), because the two callers that matter -
 * `Admin\AdminPage::navigation()` and REST route registration - both loop over data. A named
 * predicate would force each loop into a `match` mapping a screen or a route onto a method, so a
 * fifth unit would mean editing both.
 */
final class Entitlements {

	/** @var list<Feature> */
	private readonly array $features;

	/**
	 * Normalises on the way in: an addon whose module is absent is DROPPED, never a fatal.
	 *
	 * This is `LicenseRecord::fromStored()`'s leniency one level up. A type that refused to
	 * construct would be an owner who has paid and cannot get back in, and an adapter handed a
	 * garbled plan identifier should produce a smaller working site rather than a white screen.
	 */
	public function __construct( Feature ...$features ) {
		$unique = array_values( array_unique( $features, SORT_REGULAR ) );

		$this->features = array_values(
			array_filter(
				$unique,
				static function ( Feature $feature ) use ( $unique ): bool {
					$module = $feature->requires();
					return null === $module || in_array( $module, $unique, true );
				}
			)
		);
	}

	/**
	 * Every unit this build sells, derived from `Feature::cases()` rather than listed by hand so a
	 * fifth one joins without an edit here.
	 */
	public static function all(): self {
		return new self( ...Feature::cases() );
	}

	/**
	 * Entitled to nothing. What an unlicensed, invalid, inactive or domain-mismatched site gets -
	 * and note the FLOOR is not expressed here: Calendar, Bookings, Settings and the licence screen
	 * are not features, have no case in `Feature`, and keep working against this set.
	 */
	public static function none(): self {
		return new self();
	}

	/**
	 * The stored and wire form: a slug this build does not know is DROPPED rather than fatal.
	 *
	 * `Settings::knownKeys()` already reads an option this way, and for the same reason - an
	 * unrecognised entry is either a typo or a value from a version that is not this one, and
	 * neither is worth taking a site down for. The orphan rule applies as usual, because this
	 * goes through the constructor.
	 *
	 * @param array<array-key, mixed> $slugs
	 */
	public static function fromSlugs( array $slugs ): self {
		$features = array();
		foreach ( $slugs as $slug ) {
			$feature = is_string( $slug ) ? Feature::tryFrom( $slug ) : null;
			if ( null !== $feature ) {
				$features[] = $feature;
			}
		}
		return new self( ...$features );
	}

	/**
	 * In CANONICAL order - `Feature`'s own declaration order - never the order they arrived in.
	 * A set has no order of its own, so letting the caller's sequence through would rewrite the
	 * licence row every time a resolver answered differently while entitling exactly the same
	 * things.
	 *
	 * @return list<string>
	 */
	public function toSlugs(): array {
		$slugs = array();
		foreach ( Feature::cases() as $feature ) {
			if ( $this->allows( $feature ) ) {
				$slugs[] = $feature->value;
			}
		}
		return $slugs;
	}

	public function allows( Feature $feature ): bool {
		return in_array( $feature, $this->features, true );
	}
}

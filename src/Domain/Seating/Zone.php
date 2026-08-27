<?php
declare( strict_types=1 );

namespace Reservant\Domain\Seating;

/**
 * A named group of seats on one map, carrying exactly one price modifier. `paletteSlot` indexes
 * the fixed eight-colour house palette both bundles define; colour is cosmetic identity only,
 * nothing prices or validates off it.
 */
final class Zone {

	/**
	 * @param string $kind 'flat' | 'percent'
	 */
	public function __construct(
		public readonly string $name,
		public readonly int $paletteSlot,
		public readonly string $kind,
		public readonly int $amount,
	) {}

	/**
	 * What this zone adds to a service's base price, in integer minor units, no floats.
	 *
	 * A percent modifier rounds half up on the SURCHARGE, never on the whole price, so the base
	 * stays exact: 15% of 10.10 charges 1.52, and the seat sells at 11.62. Percent resolves
	 * against each service's own base, which is what makes one map's "VIP +20%" price
	 * differently on services that share it - decided explicitly, it is the reason percent
	 * exists next to flat.
	 */
	public function surchargeFor( int $baseMinor ): int {
		return self::surcharge( $this->kind, $this->amount, $baseMinor );
	}

	/**
	 * The same maths off raw column values - for callers holding a seat row's joined
	 * `zone_kind`/`zone_amount` rather than a constructed zone (`HoldBooking`'s under-lock
	 * pricing, the seats endpoint).
	 */
	public static function surcharge( string $kind, int $amount, int $baseMinor ): int {
		if ( 'percent' === $kind ) {
			return intdiv( $baseMinor * $amount + 50, 100 );
		}
		return $amount;
	}
}

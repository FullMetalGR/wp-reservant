<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

/**
 * **The placeholder for a plan catalogue that does not exist yet** - `LocalKeyLicense`'s twin, and
 * built on the same principle: fake exactly one thing, and make the fake obvious.
 *
 * The one thing faked here is the LOOKUP. A real vendor holds a table somewhere saying that plan
 * `pro-annual` includes events and seat maps; there is no such table, and inventing a catalogue of
 * plan names nobody sells would be guessing dressed up as configuration. So this stub skips the
 * lookup by making the identifier self-describing: a plan is READ AS its own slug list.
 * `'events,seat-maps'` buys events and seat maps, and `Entitlements::fromSlugs()` does the rest.
 *
 * That is the same trick `SiteEntitlements::granted()` plays on `RESERVANT_ENTITLEMENTS`, and
 * deliberately so - two places that turn a comma-separated slug list into a set should not disagree
 * about how.
 *
 * **A plan this build does not recognise buys NOTHING**, and the loudness is the point. Granting
 * everything to an unknown identifier fails silently in the vendor's favour-losing direction: add a
 * cheaper plan, forget to ship a plugin update, and every customer on it quietly receives the whole
 * product until somebody notices. An empty set costs those customers their catalog screens by the
 * next daily re-check, which is a support ticket within the hour and a `narrowed` notice on their
 * own settings screen naming what went. The floor - Calendar, Bookings, Settings, the licence
 * screen - keeps working the entire time, so nobody is shut out of bookings already taken. A
 * licensing layer should fail in the direction somebody complains about.
 *
 * When a real platform exists the replacement is a class that asks it, plus a
 * `reservant/entitlement_resolver` filter. Nothing else moves.
 */
final class LocalPlanResolver implements EntitlementResolver {

	public function resolve( string $plan ): Entitlements {
		if ( '' === trim( $plan ) ) {
			return Entitlements::none();
		}

		return Entitlements::fromSlugs( array_map( 'trim', explode( ',', $plan ) ) );
	}
}

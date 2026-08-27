<?php
declare( strict_types=1 );

namespace Reservant\Licensing;

use Reservant\Domain\Enum\ServiceType;

/**
 * One licensable unit: a MODULE that owns a booking type, or an ADDON that only means anything
 * inside one module.
 *
 * The word "feature" exists because most code does not care which of the two it is holding: a menu
 * entry, a REST route and a filter all ask the same question of all four. A WordPress capability is
 * what a USER may do; a feature is what a SITE bought.
 *
 * The slugs are kebab and PLURAL, matching every screen name, menu slug and REST path already in
 * the plugin - and the plural is load bearing. A case backed by `event` would sit one character
 * from `Domain\Enum\ServiceType::Event->value` while meaning something entirely different, and
 * `$type->value . 's'` would silently work.
 */
enum Feature: string {

	case Appointments = 'appointments';
	case Events       = 'events';
	case Staff        = 'staff';
	case SeatMaps     = 'seat-maps';

	/**
	 * The module this feature needs in order to mean anything, or null when it IS a module.
	 *
	 * The relationship lives here rather than inside the slug because the slugs are flat: no vendor
	 * payload carries them (nothing outside this plugin ever reads one), so there is no
	 * `appointments.staff` whose parent could be recovered by splitting on punctuation. Stating it
	 * on the enum follows `LicenseState::isActive()` - the rule is a fact about the set of cases,
	 * not about whichever guard happens to be asking.
	 */
	/**
	 * The module that owns a booking type.
	 *
	 * Licensing knows about the domain here, never the reverse: `Domain\Enum\ServiceType` is what
	 * the engine runs on and must not learn what a site paid for. Stating the mapping once stops the
	 * three callers that need it - service create, service update and the public catalog - from
	 * each writing their own `match` and drifting.
	 */
	public static function forType( ServiceType $type ): self {
		return match ( $type ) {
			ServiceType::Appointment => self::Appointments,
			ServiceType::Event       => self::Events,
		};
	}

	public function requires(): ?self {
		return match ( $this ) {
			self::Staff    => self::Appointments,
			self::SeatMaps => self::Events,
			default        => null,
		};
	}
}

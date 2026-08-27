import type { BootConfig } from '../boot';
import { ALL_FEATURES } from '../entitlements';

/**
 * Stub `window.reservantAdmin` for a rendered-screen test, at a chosen packaging.
 *
 * The default is a fully licensed site that bought all four units, with an active bootstrapped
 * licence (so no screen falls back to `GET /admin/license`) and every admin capability. A test
 * renders one of the other eight packagings by overriding the one field that decides it:
 *
 *     stubAdminBoot( { entitlements: [ 'events' ] } );
 *
 * Jest owns all nine packagings precisely because the set rides on this
 * global - this helper is where that ownership is exercised, so gated screens should stub through
 * it rather than hand-rolling the object and drifting from `BootConfig`.
 *
 * It lives beside the code rather than under `__tests__/` because the Jest preset collects every
 * file in a `__tests__` directory as a suite, and a helper with no tests fails the run.
 */
export function stubAdminBoot( overrides: Partial< BootConfig > = {} ): BootConfig {
	const config: BootConfig = {
		restRoot: 'https://example.test/wp-json/',
		nonce: 'nonce',
		caps: [ 'reservant_manage_settings', 'reservant_manage_bookings', 'reservant_approve_bookings' ],
		currency: 'EUR',
		timezone: 'UTC',
		granularityMin: 5,
		startOfWeek: 1,
		dateFormat: 'F j, Y',
		timeFormat: 'H:i',
		emailChoices: [
			{ key: 'booking_confirmed', label: 'Customer: your booking is confirmed' },
			{ key: 'booking_reminder', label: 'Customer: reminder before the booking' },
		],
		license: {
			state: 'active',
			active: true,
			masked_key: '********2222',
			domain: 'example.test',
			last_checked_at: '2026-08-20 09:00:00',
			grace_ends_at: null,
		},
		entitlements: [ ...ALL_FEATURES ],
		screens: [],
		adminUrl: 'https://example.test/wp-admin/admin.php',
		...overrides,
	};
	window.reservantAdmin = config;
	return config;
}

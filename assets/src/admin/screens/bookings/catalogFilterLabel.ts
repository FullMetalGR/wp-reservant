import { __, sprintf } from '@wordpress/i18n';
import type { ActiveStatus } from '../../api/types';

/**
 * A catalog row's name as a FILTER option, with inactive rows marked as such - and deliberately
 * present: these filters narrow booking HISTORY, and a booking taken by a since-departed staff
 * member, or for a retired service, is exactly the booking an admin needs to be able to isolate.
 * That is the opposite call from `ManualBookingModal` and the calendar's staff picker, which
 * offer active rows only because they feed NEW bookings.
 */
export function catalogFilterLabel( name: string, status: ActiveStatus ): string {
	return 'inactive' === status
		? sprintf(
				/* translators: %s: service or staff member name. */
				__( '%s (inactive)', 'reservant' ),
				name
		  )
		: name;
}

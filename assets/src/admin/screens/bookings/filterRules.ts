import { entitled } from '../../entitlements';
import type { BookingItem } from '../../api/types';
import type { BookingTypeChoice } from './TypeFilterControl';

/**
 * Whether the type filter renders at all (a control whose choices collapse to one
 * value hides itself, and the rule reads the ENTITLEMENT or the rows actually loaded, never the
 * loaded rows alone). The entitlement half keeps the control visible on a brand new two-module
 * site with no events filed; the rows half brings it back on a site that has LOST a module while
 * still holding rows of that type, where the control is the owner's only way to filter them away.
 *
 * A control that is currently HOLDING a value never hides: the rows half is computed from the
 * already-filtered page, so filtering down to one type and then hiding on the evidence of the
 * result would strand the owner on that tab with no way back to All.
 */
export function typeFilterShown( value: BookingTypeChoice, hasAppointmentRows: boolean, hasEventRows: boolean ): boolean {
	if ( 'all' !== value ) {
		return true;
	}
	const appointmentPossible = entitled( 'appointments' ) || hasAppointmentRows;
	const eventPossible = entitled( 'events' ) || hasEventRows;
	return appointmentPossible && eventPossible;
}

/**
 * Whether a staff control renders at all, by the same rule as `typeFilterShown`: the addon is
 * what sells a second staff member, so without it the choice collapses to the one
 * implicit member, who is never rendered while the addon is off. The rows half keeps the control
 * on a site that lost the addon while its catalog still names several people, where booking
 * history by a specific member is exactly what the control is for.
 */
export function staffFilterShown( resourceCount: number ): boolean {
	return entitled( 'staff' ) || resourceCount > 1;
}

/**
 * Whether every row the list can currently show is an appointment - the condition for a staff
 * COLUMN to exist at all. A staff cell on an event row could only ever be empty (an event names
 * nobody), and a column that is empty for a whole class of rows is the permanently-half-empty
 * column the catalog's list already refused. On the type control it is the Appointments tab; with
 * the control hidden it is a site whose only possible type is appointments.
 */
export function appointmentsOnlyView( typeShown: boolean, value: BookingTypeChoice, hasEventRows: boolean ): boolean {
	if ( typeShown ) {
		return 'appointment' === value;
	}
	return entitled( 'appointments' ) && ! entitled( 'events' ) && ! hasEventRows;
}

/**
 * An item claims an occurrence exactly when it is an event claim (`booking_items.occurrence_id`
 * is non-null only for those), and a booking has one unambiguous type, so any one item answers
 * for its whole container.
 */
export function isEventItems( items: BookingItem[] ): boolean {
	return items.some( ( item ) => null !== item.occurrence_id );
}

export type { BookingTypeChoice };

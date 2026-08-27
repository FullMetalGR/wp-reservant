import { __ } from '@wordpress/i18n';

/**
 * The status filter's choices, shared by the Bookings bar and the Calendar toolbar so the two
 * screens can never offer different spellings of the same lifecycle. First entry is the empty
 * "no filter" value.
 */
export function statusOptions(): { value: string; label: string }[] {
	return [
		{ value: '', label: __( 'Any status', 'reservant' ) },
		{ value: 'pending', label: __( 'Pending', 'reservant' ) },
		{ value: 'awaiting_approval', label: __( 'Awaiting approval', 'reservant' ) },
		{ value: 'awaiting_payment', label: __( 'Awaiting payment', 'reservant' ) },
		{ value: 'confirmed', label: __( 'Confirmed', 'reservant' ) },
		{ value: 'completed', label: __( 'Completed', 'reservant' ) },
		{ value: 'no_show', label: __( 'No-show', 'reservant' ) },
		{ value: 'cancelled', label: __( 'Cancelled', 'reservant' ) },
		{ value: 'rejected', label: __( 'Rejected', 'reservant' ) },
		{ value: 'expired', label: __( 'Expired', 'reservant' ) },
	];
}

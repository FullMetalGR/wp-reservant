import { __ } from '@wordpress/i18n';
import { SegmentedControl } from '../../components/ui';

/**
 * What the type filter can sit on. The two typed values are `ServiceType`'s own spellings, so the
 * choice can ride the wire as the `type` search parameter without a mapping table beside it.
 */
export type BookingTypeChoice = 'all' | 'appointment' | 'event';

// Labels are thunks, not strings: this is module scope, and `__()` called here would run before
// the locale is loaded and cache the English forever (the `CalendarNav` VIEW_OPTIONS rule).
const TYPE_OPTIONS: readonly { value: BookingTypeChoice; label: () => string }[] = [
	{ value: 'all', label: () => __( 'All', 'reservant' ) },
	{ value: 'appointment', label: () => __( 'Appointments', 'reservant' ) },
	{ value: 'event', label: () => __( 'Events', 'reservant' ) },
];

/**
 * The booking-type filter both the Bookings list and the Calendar carry: one segmented control,
 * so the type choice looks the same on adjacent screens as it does on the catalog's tab strip
 * rather than becoming a fourth select on one of them.
 */
export function TypeFilterControl( { value, onChange }: { value: BookingTypeChoice; onChange: ( value: BookingTypeChoice ) => void } ) {
	return (
		<SegmentedControl< BookingTypeChoice >
			label={ __( 'Type', 'reservant' ) }
			value={ value }
			options={ TYPE_OPTIONS.map( ( option ) => ( { value: option.value, label: option.label() } ) ) }
			onChange={ onChange }
		/>
	);
}

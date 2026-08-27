import { __, sprintf } from '@wordpress/i18n';
import { CheckboxControl, SelectControl, TextControl, TextareaControl } from '../../components/ui';
import { entitled } from '../../entitlements';
import type { ApprovalTimeout, PaymentMode, SeatMap, Service } from '../../api/types';
import type { ServiceFormState } from './serviceForm';

/**
 * The shared field groups both detail pages compose. The event page folds them
 * into its settings strip; the appointment page stacks them as named sections. Sharing stops at
 * the groups - the two pages deliberately do not share a shell.
 */

export interface FieldGroupProps {
	form: ServiceFormState;
	onPatch: ( patch: Partial< ServiceFormState > ) => void;
}

const PAYMENT_MODE_OPTIONS: { value: PaymentMode; label: string }[] = [
	{ value: 'free', label: __( 'Free', 'reservant' ) },
	{ value: 'online', label: __( 'Online', 'reservant' ) },
	{ value: 'onsite', label: __( 'On-site', 'reservant' ) },
];

const APPROVAL_TIMEOUT_OPTIONS: { value: ApprovalTimeout; label: string }[] = [
	{ value: 'expire', label: __( 'Expire the booking', 'reservant' ) },
	{ value: 'auto_approve', label: __( 'Auto-approve', 'reservant' ) },
];


/** The map's name off the row when the addon's routes are gone, off the catalog when they are not. */
export function seatMapName( service: Service, seatMaps: SeatMap[] ): string {
	return (
		service.seat_map_name ??
		seatMaps.find( ( map ) => map.id === service.seat_map_id )?.name ??
		__( 'Seat map', 'reservant' )
	);
}

interface SeatingFieldsProps extends FieldGroupProps {
	seatMaps: SeatMap[];
	/** The stored row, or null while the event is being created and nothing can be locked or lapsed yet. */
	service: Service | null;
}

/**
 * Seating is one field among the event's other fields - a select and a number, never a panel of
 * its own (a dedicated section reads as though seating is half of what an event is,
 * and on a no-addon site it would shrink to one number alone under a heading).
 *
 * Three packagings, three shapes. With the addon: the pair, and once the event carries live
 * bookings the select disables and its help says what the server would answer (409
 * `seating_locked`) and when the lock lifts - a disabled control with no explanation is worse
 * than an enabled one that refuses. Without the addon over a PLAIN event: the number alone, with
 * no hint of a feature the site has not bought. Without the addon over a MAPPED event - the
 * lapse case - the grid is NAMED read-only, because those 48 seats are what was sold and showing
 * them as plain capacity 48 breaks the first time someone edits the number.
 */
export function SeatingFields( { service, form, onPatch, seatMaps }: SeatingFieldsProps ) {
	const locked = null !== service && service.has_active_bookings;

	if ( ! entitled( 'seat-maps' ) ) {
		if ( null !== service && null !== service.seat_map_id ) {
			return (
				<p>
					<span className="rv-faint">{ __( 'Seating', 'reservant' ) }</span>{ ' ' }
					<strong>{ seatMapName( service, seatMaps ) }</strong>{ ' ' }
					<span className="rv-faint">{ __( 'Capacity is derived from this seat map.', 'reservant' ) }</span>
				</p>
			);
		}
		return (
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Capacity per date', 'reservant' ) }
				help={ __( 'How many people can book each date.', 'reservant' ) }
				value={ form.capacity }
				onChange={ ( value ) => onPatch( { capacity: value } ) }
			/>
		);
	}

	return (
		<div className="rv-grid--pair">
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Capacity per date', 'reservant' ) }
				help={ __( 'Ignored once a seat map is chosen - capacity is then derived from the grid.', 'reservant' ) }
				value={ form.capacity }
				onChange={ ( value ) => onPatch( { capacity: value } ) }
			/>
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Seat map', 'reservant' ) }
				value={ form.seatMapId }
				disabled={ locked }
				help={
					locked
						? __(
							'This event already has bookings, so its seating cannot be switched. The lock lifts once every booking on it is cancelled, completed or expired.',
							'reservant'
						)
						: undefined
				}
				options={ [
					{ label: __( 'None (plain capacity)', 'reservant' ), value: '' },
					...seatMaps.map( ( map ) => ( { label: map.name, value: String( map.id ) } ) ),
				] }
				onChange={ ( value ) => onPatch( { seatMapId: value } ) }
			/>
		</div>
	);
}

interface BasicsFieldsProps extends FieldGroupProps {
	/** A record being created has no stored status to flip, so the Status select waits for the first save. */
	isNew: boolean;
}

export function BasicsFields( { form, onPatch, isNew }: BasicsFieldsProps ) {
	return (
		<>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Name', 'reservant' ) }
				value={ form.name }
				onChange={ ( value ) => onPatch( { name: value } ) }
			/>
			<TextareaControl
				__nextHasNoMarginBottom
				label={ __( 'Description', 'reservant' ) }
				help={ __( 'Shown to customers choosing this service in the booking widget.', 'reservant' ) }
				value={ form.description }
				onChange={ ( value ) => onPatch( { description: value } ) }
			/>
			{ ! isNew && (
				<SelectControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Status', 'reservant' ) }
					value={ form.status }
					options={ [
						{ label: __( 'Active', 'reservant' ), value: 'active' },
						{ label: __( 'Inactive', 'reservant' ), value: 'inactive' },
					] }
					onChange={ ( value ) => onPatch( { status: value as Service[ 'status' ] } ) }
				/>
			) }
		</>
	);
}

interface PaymentFieldsProps extends FieldGroupProps {
	/** The currency the price is read and written in - on the label, since the text box for it is gone. */
	currency: string;
}

export function PaymentFields( { form, onPatch, currency }: PaymentFieldsProps ) {
	return (
		<div className="rv-grid--pair">
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ sprintf(
					/* translators: %s: the currency the price is entered in. */
					__( 'Price (%s)', 'reservant' ),
					currency
				) }
				help={ __( 'As a person writes it - 25.00 for twenty-five.', 'reservant' ) }
				value={ form.price }
				onChange={ ( value ) => onPatch( { price: value } ) }
			/>
			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Payment mode', 'reservant' ) }
				value={ form.paymentMode }
				options={ PAYMENT_MODE_OPTIONS }
				onChange={ ( value ) => onPatch( { paymentMode: value as PaymentMode } ) }
			/>
		</div>
	);
}

interface TimingFieldsProps extends FieldGroupProps {
	granularityMin: number;
}

/**
 * The whole of what an appointment has that an event does not: the duration, the processing gap
 * and the two buffers. "Processing gap", not "processing time" - that name read as
 * how long the service takes, which is what Duration already means, so the control now says what
 * the gap actually is.
 *
 * The group carries its own two-column grid, as the pair groups below do: the pairs
 * (duration beside gap, the two buffers) are part of what was agreed, so a caller
 * should not be able to compose the group without them.
 */
export function TimingFields( { form, onPatch, granularityMin }: TimingFieldsProps ) {
	return (
		<div className="rv-grid--pair">
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				label={ __( 'Duration (minutes)', 'reservant' ) }
				help={ __( 'Must be a multiple of the slot granularity.', 'reservant' ) }
				step={ granularityMin }
				min={ granularityMin }
				value={ form.durationMin }
				onChange={ ( value ) => onPatch( { durationMin: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Processing gap (minutes)', 'reservant' ) }
				help={ __( 'The stretch where the customer is present but the staff member is free, so someone else can be booked into it - colour developing between the halves of a cut and colour.', 'reservant' ) }
				value={ form.processingGapMin }
				onChange={ ( value ) => onPatch( { processingGapMin: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Buffer before (minutes)', 'reservant' ) }
				value={ form.bufferBeforeMin }
				onChange={ ( value ) => onPatch( { bufferBeforeMin: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Buffer after (minutes)', 'reservant' ) }
				value={ form.bufferAfterMin }
				onChange={ ( value ) => onPatch( { bufferAfterMin: value } ) }
			/>
		</div>
	);
}

/**
 * Shared by both types: how far out a customer can reach and how late they can change their
 * mind. The four windows lead in pairs; the approval checkbox spans the grid below them, and
 * ticking it grows the pair of controls that only mean something once approval is on.
 */
export function BookingRulesFields( { form, onPatch }: FieldGroupProps ) {
	return (
		<div className="rv-grid--pair">
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Lead time (minutes)', 'reservant' ) }
				help={ __( 'How far ahead of a slot a customer must book it.', 'reservant' ) }
				value={ form.leadTimeMin }
				onChange={ ( value ) => onPatch( { leadTimeMin: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Booking horizon (days)', 'reservant' ) }
				value={ form.horizonDays }
				onChange={ ( value ) => onPatch( { horizonDays: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Cancellation window (hours)', 'reservant' ) }
				value={ form.cancelWindowHours }
				onChange={ ( value ) => onPatch( { cancelWindowHours: value } ) }
			/>
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				type="number"
				min={ 0 }
				label={ __( 'Reschedule window (hours)', 'reservant' ) }
				value={ form.rescheduleWindowHours }
				onChange={ ( value ) => onPatch( { rescheduleWindowHours: value } ) }
			/>
			<div className="rv-grid__wide">
				<CheckboxControl
					__nextHasNoMarginBottom
					label={ __( 'Requires approval', 'reservant' ) }
					checked={ form.requiresApproval }
					onChange={ ( value ) => onPatch( { requiresApproval: value } ) }
				/>
			</div>
			{ form.requiresApproval && (
				<>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Approval hold (hours)', 'reservant' ) }
						value={ form.approvalHoldHours }
						onChange={ ( value ) => onPatch( { approvalHoldHours: value } ) }
					/>
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'When the approval hold expires', 'reservant' ) }
						value={ form.onApprovalTimeout }
						options={ APPROVAL_TIMEOUT_OPTIONS }
						onChange={ ( value ) => onPatch( { onApprovalTimeout: value as ApprovalTimeout } ) }
					/>
				</>
			) }
		</div>
	);
}

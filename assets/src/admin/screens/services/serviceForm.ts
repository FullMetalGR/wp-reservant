import { __ } from '@wordpress/i18n';
import type { PaymentMode, Service, ServiceType } from '../../api/types';

/**
 * The one editable form shape both detail pages compose (shared field GROUPS, not a shared
 * shell). Strings and booleans at the input layer, parsed to the wire's numeric types only
 * in `serviceFormPatch`.
 *
 * Two deliberate absences. There is no `type`: the type is a chip in the header, never a control -
 * the choice is made before any form opens, and a booked service refuses a change with 409
 * `type_locked` anyway. And there is no `currency`: the price is entered as a person writes it
 * (`85.00`) under a label naming the currency, minor units stay on the wire, and the per-service
 * three-character text box is gone - the column stays and the API keeps accepting it.
 */
export interface ServiceFormState {
	name: string;
	description: string;
	durationMin: string;
	processingGapMin: string;
	bufferBeforeMin: string;
	bufferAfterMin: string;
	capacity: string;
	seatMapId: string;
	/** Decimal, as a person writes it. `priceToMinor` puts it back on the wire. */
	price: string;
	paymentMode: PaymentMode;
	requiresApproval: boolean;
	approvalHoldHours: string;
	onApprovalTimeout: Service[ 'on_approval_timeout' ];
	cancelWindowHours: string;
	rescheduleWindowHours: string;
	leadTimeMin: string;
	horizonDays: string;
	status: Service[ 'status' ];
}

/**
 * How many minor units make one major unit, per currency - EUR hundredths, JPY ones. The same
 * `Intl` derivation `formatMoney` documents; a hardcoded 100 renders JPY off by two orders of
 * magnitude.
 */
function fractionDigits( currency: string ): number {
	try {
		const formatter = new Intl.NumberFormat( undefined, { style: 'currency', currency } );
		return formatter.resolvedOptions().maximumFractionDigits ?? 2;
	} catch {
		return 2;
	}
}

/**
 * A wire minor-unit integer as the decimal a person would type: 2500 EUR -> "25.00", 500 JPY ->
 * "500". Exported for the seat-map editor's flat zone modifiers, which are money in the same
 * denomination - the `CAL_CLASSNAMES` precedent: the owning module exports, nobody copies.
 */
export function minorToPrice( minor: number, currency: string ): string {
	const digits = fractionDigits( currency );
	return ( minor / 10 ** digits ).toFixed( digits );
}

/**
 * The typed decimal back into wire minor units. A comma decimal separator is read as a dot, and
 * anything unreadable folds to 0 rather than `NaN` leaking into a request body - the same rule
 * `toInt` applies to every other numeric field.
 */
export function priceToMinor( price: string, currency: string ): number {
	const parsed = Number.parseFloat( price.replace( ',', '.' ) );
	if ( Number.isNaN( parsed ) ) {
		return 0;
	}
	return Math.round( parsed * 10 ** fractionDigits( currency ) );
}

/** `int(value)` for digit-only inputs; `''`/garbage folds to 0. */
function toInt( value: string ): number {
	const parsed = parseInt( value, 10 );
	return Number.isNaN( parsed ) ? 0 : parsed;
}

export function paymentModeLabel( mode: PaymentMode ): string {
	switch ( mode ) {
		case 'free':
			return __( 'Free', 'reservant' );
		case 'online':
			return __( 'Online', 'reservant' );
		default:
			return __( 'On-site', 'reservant' );
	}
}

/** A fresh service of the given type, mirroring the old drawer's defaults. */
export function blankServiceForm(): ServiceFormState {
	return {
		name: '',
		description: '',
		durationMin: '30',
		processingGapMin: '0',
		bufferBeforeMin: '0',
		bufferAfterMin: '0',
		capacity: '1',
		seatMapId: '',
		price: '0',
		paymentMode: 'onsite',
		requiresApproval: false,
		approvalHoldHours: '48',
		onApprovalTimeout: 'expire',
		cancelWindowHours: '24',
		rescheduleWindowHours: '24',
		leadTimeMin: '0',
		horizonDays: '60',
		status: 'active',
	};
}

export function serviceForm( service: Service ): ServiceFormState {
	return {
		name: service.name,
		description: service.description,
		durationMin: String( service.duration_min ),
		processingGapMin: String( service.processing_time_min ),
		bufferBeforeMin: String( service.buffer_before_min ),
		bufferAfterMin: String( service.buffer_after_min ),
		capacity: String( service.capacity ),
		seatMapId: null === service.seat_map_id ? '' : String( service.seat_map_id ),
		price: minorToPrice( service.price_minor, service.currency ),
		paymentMode: service.payment_mode,
		requiresApproval: service.requires_approval,
		approvalHoldHours: String( service.approval_hold_hours ),
		onApprovalTimeout: service.on_approval_timeout,
		cancelWindowHours: String( service.cancel_window_hours ),
		rescheduleWindowHours: String( service.reschedule_window_hours ),
		leadTimeMin: String( service.lead_time_min ),
		horizonDays: String( service.horizon_days ),
		status: service.status,
	};
}

/**
 * Everything `ServicesAdminController::FIELDS` accepts, minus `currency`, built from the form.
 *
 * `currency` rides along ONLY when the caller passes one - a create names the site's currency
 * because the price label promised it, while an edit omits the key so the row keeps whatever it
 * is denominated in. `priceCurrency` is the scale the typed decimal is read in and must be the
 * same currency the form displayed, or the integer written would not be the number typed.
 */
export function serviceFormPatch(
	form: ServiceFormState,
	type: ServiceType,
	priceCurrency: string,
	currency: string | null = null
): Record< string, unknown > {
	return {
		name: form.name,
		description: form.description,
		type,
		duration_min: toInt( form.durationMin ),
		processing_time_min: toInt( form.processingGapMin ),
		buffer_before_min: toInt( form.bufferBeforeMin ),
		buffer_after_min: toInt( form.bufferAfterMin ),
		capacity: toInt( form.capacity ),
		seat_map_id: '' === form.seatMapId ? null : toInt( form.seatMapId ),
		price_minor: priceToMinor( form.price, priceCurrency ),
		...( null === currency ? {} : { currency } ),
		payment_mode: form.paymentMode,
		requires_approval: form.requiresApproval,
		approval_hold_hours: toInt( form.approvalHoldHours ),
		on_approval_timeout: form.onApprovalTimeout,
		cancel_window_hours: toInt( form.cancelWindowHours ),
		reschedule_window_hours: toInt( form.rescheduleWindowHours ),
		lead_time_min: toInt( form.leadTimeMin ),
		horizon_days: toInt( form.horizonDays ),
		status: form.status,
	};
}

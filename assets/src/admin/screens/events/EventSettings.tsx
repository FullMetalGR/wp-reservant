import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button } from '../../components/ui';
import { entitled } from '../../entitlements';
import { formatMoney, errorMessage } from '../../../shared';
import { useSaveService } from '../../api/queries';
import type { SeatMap, Service } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { DangerZone } from '../services/DangerZone';
import { BasicsFields, BookingRulesFields, PaymentFields, SeatingFields, seatMapName } from '../services/fieldGroups';
import { paymentModeLabel, serviceForm, serviceFormPatch } from '../services/serviceForm';
import type { ServiceFormState } from '../services/serviceForm';

/** One scannable fact on the strip: a faint label and its value. */
function Fact( { label, children }: { label: string; children: React.ReactNode } ) {
	return (
		<span className="rv-fact">
			<span className="rv-faint">{ label }</span> <strong>{ children }</strong>
		</span>
	);
}

interface EventSettingsFormProps {
	service: Service;
	seatMaps: SeatMap[];
	onClose: () => void;
}

/**
 * The expanded strip: the shared groups plus the event's seating pair, and a Save that folds the
 * strip back so the facts row - which reads the saved record - is what the owner lands on.
 * Mounted only while expanded, so expanding is what reseeds the form from the row.
 */
function EventSettingsForm( { service, seatMaps, onClose }: EventSettingsFormProps ) {
	const { addToast } = useToasts();
	const saveService = useSaveService();
	const [ form, setForm ] = useState( () => serviceForm( service ) );

	function patch( fields: Partial< ServiceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...fields } ) );
	}

	function handleSave(): void {
		saveService.mutate(
			{ id: service.id, ...serviceFormPatch( form, service.type, service.currency ) },
			{
				onSuccess: () => {
					addToast( __( 'Service saved.', 'reservant' ) );
					onClose();
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	return (
		<div className="rv-stack">
			<BasicsFields form={ form } onPatch={ patch } isNew={ false } />
			<SeatingFields service={ service } form={ form } onPatch={ patch } seatMaps={ seatMaps } />
			<PaymentFields form={ form } onPatch={ patch } currency={ service.currency } />
			<BookingRulesFields form={ form } onPatch={ patch } />
			<DangerZone service={ service } />
			<div className="rv-row">
				<Button variant="primary" disabled={ '' === form.name.trim() } isBusy={ saveService.isPending } onClick={ handleSave }>
					{ __( 'Save settings', 'reservant' ) }
				</Button>
			</div>
		</div>
	);
}

interface EventSettingsProps {
	service: Service;
	seatMaps: SeatMap[];
	/** True while the event has no dates: filing a season should be the obvious next act, not hidden behind a control. */
	startOpen: boolean;
}

/**
 * Everything about an event that is not a date, folded into a panel above the list: the facts
 * an owner scans - price, payment, capacity or seat map, cancellation window - and an Edit
 * settings control that expands the full form in place. A proper `.rv-panel` with head and
 * body, because the head/body split is what gives the facts their padding and keeps this card
 * reading as the same kind of card the dates below it live in.
 */
export function EventSettings( { service, seatMaps, startOpen }: EventSettingsProps ) {
	const [ open, setOpen ] = useState( startOpen );

	const seatFact =
		null === service.seat_map_id ? (
			<Fact label={ __( 'Capacity', 'reservant' ) }>{ service.capacity }</Fact>
		) : (
			<Fact label={ __( 'Seating', 'reservant' ) }>{ seatMapName( service, seatMaps ) }</Fact>
		);

	// The lock exists only where the control exists: no seat-maps entitlement means no way to
	// change `seat_map_id`, so nothing is locked and nothing says so.
	const seatingLocked = entitled( 'seat-maps' ) && service.has_active_bookings;

	return (
		<section className="rv-panel">
			<div className="rv-panel__head">
				<h3 className="rv-panel__title">{ __( 'Settings', 'reservant' ) }</h3>
				{ /* The head never holds a bare control; the spacer puts the toggle where the
				     head's meta would sit, per the pattern's own note. */ }
				<Button variant="secondary" className="rv-spacer" onClick={ () => setOpen( ( current ) => ! current ) }>
					{ open ? __( 'Hide settings', 'reservant' ) : __( 'Edit settings', 'reservant' ) }
				</Button>
			</div>
			<div className="rv-panel__body rv-stack">
				<div className="rv-row">
					<Fact label={ __( 'Price', 'reservant' ) }>{ formatMoney( service.price_minor, service.currency ) }</Fact>
					<Fact label={ __( 'Payment', 'reservant' ) }>{ paymentModeLabel( service.payment_mode ) }</Fact>
					{ seatFact }
					<Fact label={ __( 'Cancel window', 'reservant' ) }>
						{ sprintf(
							/* translators: %d: hours before the start a customer may still cancel. */
							__( '%dh', 'reservant' ),
							service.cancel_window_hours
						) }
					</Fact>
					{ seatingLocked && <span className="rv-chip rv-chip--attention">{ __( 'Seating locked', 'reservant' ) }</span> }
				</div>
				{ open && <EventSettingsForm service={ service } seatMaps={ seatMaps } onClose={ () => setOpen( false ) } /> }
			</div>
		</section>
	);
}

import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { entitled } from '../../entitlements';
import { Button } from '../../components/ui';
import { errorMessage } from '../../../shared';
import { useSaveService, useSeatMaps } from '../../api/queries';
import type { ServiceType } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { BasicsFields, BookingRulesFields, PaymentFields, SeatingFields, TimingFields } from './fieldGroups';
import { PanelSection, ServiceCrumbs } from './pageChrome';
import { blankServiceForm, serviceFormPatch } from './serviceForm';
import type { ServiceFormState } from './serviceForm';

interface NewServicePageProps {
	type: ServiceType;
}

/**
 * A service being created, at `#/new-appointment` or `#/new-event`. The type arrived decided -
 * it is which button got pressed - so the page is the blank form for that type and
 * nothing else: no Status select (there is no stored status to flip), no danger zone (nothing to
 * delete), no staff checklist and no dates (both edit links of a row that does not exist yet).
 *
 * The first save POSTs with the SITE currency - the price label promised it - and then moves to
 * the saved row's real hash, where the page becomes the ordinary detail page. For a new event
 * that lands with the settings already saved and the dates panel's composer ALREADY OPEN
 * (`DatesPanel` opens it for a dateless event), so "Create event and add dates" - the button's
 * own words - is one motion: the day slot wizard is the next thing on screen, not a further
 * click away.
 */
export function NewServicePage( { type }: NewServicePageProps ) {
	const { currency } = bootConfig();
	const { addToast } = useToasts();
	const saveService = useSaveService();
	const seatMapsQuery = useSeatMaps( 'event' === type && entitled( 'seat-maps' ) );
	const [ form, setForm ] = useState< ServiceFormState >( blankServiceForm );

	function patch( fields: Partial< ServiceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...fields } ) );
	}

	function handleCreate(): void {
		saveService.mutate( serviceFormPatch( form, type, currency, currency ), {
			onSuccess: ( saved ) => {
				addToast( __( 'Service saved.', 'reservant' ) );
				window.location.hash = `#/${ saved.id }`;
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	const title = 'event' === type ? __( 'New event', 'reservant' ) : __( 'New appointment', 'reservant' );

	// The same named sections the saved page will show, minus the ones a record that does not
	// exist yet cannot have - so the first save changes the page's address and its chips, not
	// its shape.
	return (
		<div className="rv-form rv-stack">
			<ServiceCrumbs type={ type } name={ title } />

			<header className="rv-titlerow">
				<h2 className="rv-titlerow__name">{ title }</h2>
			</header>

			<PanelSection title={ __( 'Basics', 'reservant' ) }>
				<BasicsFields form={ form } onPatch={ patch } isNew />
			</PanelSection>

			{ 'event' === type ? (
				<PanelSection title={ __( 'Seating', 'reservant' ) }>
					<SeatingFields service={ null } form={ form } onPatch={ patch } seatMaps={ seatMapsQuery.data ?? [] } />
				</PanelSection>
			) : (
				<PanelSection title={ __( 'Timing', 'reservant' ) } meta={ __( 'Appointment only', 'reservant' ) }>
					<TimingFields form={ form } onPatch={ patch } granularityMin={ bootConfig().granularityMin } />
				</PanelSection>
			) }

			<PanelSection title={ __( 'Booking rules', 'reservant' ) }>
				<BookingRulesFields form={ form } onPatch={ patch } />
			</PanelSection>

			<PanelSection title={ __( 'Payment', 'reservant' ) }>
				<PaymentFields form={ form } onPatch={ patch } currency={ currency } />
			</PanelSection>

			<div className="rv-savebar">
				<Button variant="primary" disabled={ '' === form.name.trim() } isBusy={ saveService.isPending } onClick={ handleCreate }>
					{ 'event' === type ? __( 'Create event and add dates', 'reservant' ) : __( 'Create appointment', 'reservant' ) }
				</Button>
			</div>
		</div>
	);
}

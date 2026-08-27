import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { entitled } from '../../entitlements';
import { Button } from '../../components/ui';
import { errorMessage } from '../../../shared';
import { useResources, useSaveResource, useSaveService } from '../../api/queries';
import type { Resource, Service } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { BasicsFields, BookingRulesFields, PaymentFields, TimingFields } from './fieldGroups';
import { DangerZone } from './DangerZone';
import { PanelSection, ServiceCrumbs, StatusChip, TypeChip } from './pageChrome';
import { StaffSection } from './StaffSection';
import { serviceForm, serviceFormPatch } from './serviceForm';
import type { ServiceFormState } from './serviceForm';

interface AppointmentDetailPageProps {
	service: Service;
}

/**
 * One appointment, on its own page of named sections with a sticky save bar. The drawer's
 * nineteen controls in one flat scroll were the problem; grouping is the fix, and a drawer
 * was the wrong container for it.
 *
 * The sections compose the same field GROUPS the event page folds into its strip - shared
 * groups, deliberately not a shared shell. Timing is the only section an event has no use for,
 * and the only one tagged "Appointment only". Lead time and horizon are NOT here: they mean the
 * same thing for an event, so they sit in Booking rules with the shared fields.
 *
 * The type is a chip in the header, never a control, with a "Type locked" companion while the
 * service carries live bookings - the server's 409 `type_locked` refusal, read before anything
 * is touched.
 */
export function AppointmentDetailPage( { service }: AppointmentDetailPageProps ) {
	const { granularityMin } = bootConfig();
	const { addToast } = useToasts();
	const saveService = useSaveService();
	const saveResource = useSaveResource();
	const [ form, setForm ] = useState( () => serviceForm( service ) );

	// The staff checklist's staged answers, keyed by resource id. Only rows an owner actually
	// toggled are here, so an untouched checklist saves nothing through the staff route and the
	// diff against the stored links is exact.
	const staffOn = entitled( 'staff' );
	const resourcesQuery = useResources( staffOn );
	const resources = resourcesQuery.data ?? [];
	const [ staffOverrides, setStaffOverrides ] = useState< Record< number, boolean > >( {} );

	function performs( resource: Resource ): boolean {
		return staffOverrides[ resource.id ] ?? resource.service_ids.includes( service.id );
	}

	/** The rows whose staged tick differs from the stored link, with the whole `service_ids` list each PUT must carry (replace-all per save). */
	function staffChanges(): { id: number; service_ids: number[] }[] {
		return resources
			.filter( ( resource ) => performs( resource ) !== resource.service_ids.includes( service.id ) )
			.map( ( resource ) => ( {
				id: resource.id,
				service_ids: performs( resource )
					? [ ...resource.service_ids, service.id ]
					: resource.service_ids.filter( ( id ) => id !== service.id ),
			} ) );
	}

	function patch( fields: Partial< ServiceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...fields } ) );
	}

	async function handleSave(): Promise< void > {
		try {
			await saveService.mutateAsync( { id: service.id, ...serviceFormPatch( form, service.type, service.currency ) } );
			// The staff links ride the same Save: both editors of this link write the same column,
			// and one button answering for the whole page is what makes that survivable.
			for ( const change of staffChanges() ) {
				await saveResource.mutateAsync( change );
			}
			setStaffOverrides( {} );
			addToast( __( 'Service saved.', 'reservant' ) );
		} catch ( error ) {
			addToast( errorMessage( error ), 'error' );
		}
	}

	// The head's "2 of 4 selected", counting the STAGED ticks so it answers for what Save would
	// write. Left off entirely until the roster loads - "0 of 0 selected" reads as an empty
	// roster, which a still-loading one is not.
	const selectedCount = resources.filter( performs ).length;
	const staffMeta =
		0 < resources.length
			? sprintf(
				/* translators: 1: staff ticked for this service, 2: how many staff exist. */
				__( '%1$d of %2$d selected', 'reservant' ),
				selectedCount,
				resources.length
			)
			: undefined;

	// `.rv-form` narrows the page to one readable column: these are single fields,
	// not a dashboard, and stranding them in the full admin width read as a page that failed to
	// load the rest of itself.
	return (
		<div className="rv-form rv-stack">
			<ServiceCrumbs type="appointment" name={ service.name } />

			<header className="rv-titlerow">
				<h2 className="rv-titlerow__name">{ service.name }</h2>
				<TypeChip type="appointment" />
				{ service.has_active_bookings && (
					<span className="rv-chip rv-chip--attention">{ __( 'Type locked', 'reservant' ) }</span>
				) }
				<StatusChip status={ service.status } />
			</header>

			<PanelSection title={ __( 'Basics', 'reservant' ) }>
				<BasicsFields form={ form } onPatch={ patch } isNew={ false } />
			</PanelSection>

			<PanelSection title={ __( 'Timing', 'reservant' ) } meta={ __( 'Appointment only', 'reservant' ) }>
				<TimingFields form={ form } onPatch={ patch } granularityMin={ granularityMin } />
			</PanelSection>

			{ staffOn && (
				<PanelSection title={ __( 'Staff who perform this', 'reservant' ) } meta={ staffMeta }>
					<StaffSection
						resources={ resources }
						performs={ performs }
						onToggle={ ( resourceId, checked ) =>
							setStaffOverrides( ( current ) => ( { ...current, [ resourceId ]: checked } ) )
						}
					/>
				</PanelSection>
			) }

			<PanelSection title={ __( 'Booking rules', 'reservant' ) }>
				<BookingRulesFields form={ form } onPatch={ patch } />
			</PanelSection>

			<PanelSection title={ __( 'Payment', 'reservant' ) }>
				<PaymentFields form={ form } onPatch={ patch } currency={ service.currency } />
			</PanelSection>

			<PanelSection title={ __( 'Danger zone', 'reservant' ) } danger>
				<DangerZone service={ service } />
			</PanelSection>

			<div className="rv-savebar">
				<Button
					variant="primary"
					disabled={ '' === form.name.trim() }
					isBusy={ saveService.isPending || saveResource.isPending }
					onClick={ () => void handleSave() }
				>
					{ __( 'Save service', 'reservant' ) }
				</Button>
			</div>
		</div>
	);
}

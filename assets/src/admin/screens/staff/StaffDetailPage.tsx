import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, ComboboxControl, Notice, SelectControl, TextControl } from '../../components/ui';
import { useSaveResource, useServices, useWpUser, useWpUsers } from '../../api/queries';
import type { Resource, Service } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { errorMessage } from '../../../shared';
import { PanelSection, StatusChip } from '../services/pageChrome';
import { BlackoutPanel, useBlackouts } from './blackouts';
import { DeleteStaffConfirm, useStaffDeleteFlow } from './deleteFlow';
import { useStaffForm } from './useStaffForm';
import { WeeklyRulesEditor } from './WeeklyRulesEditor';

interface ServicesChecklistProps {
	services: Service[];
	selectedIds: number[];
	onToggle: ( serviceId: number, checked: boolean ) => void;
}

/**
 * Inactive services are listed here too, marked as such, rather than hidden: `service_ids` is
 * replace-all-per-save, so a link to a service that happens to be deactivated is still a link the
 * admin must be able to SEE before deciding whether to keep or drop it.
 */
function serviceChecklistLabel( service: Service ): string {
	return 'inactive' === service.status
		? sprintf(
				/* translators: %s: service name. */
				__( '%s (inactive)', 'reservant' ),
				service.name
		  )
		: service.name;
}

function ServicesChecklist( { services, selectedIds, onToggle }: ServicesChecklistProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			{ services.map( ( service ) => (
				<CheckboxControl
					__nextHasNoMarginBottom
					key={ service.id }
					label={ serviceChecklistLabel( service ) }
					checked={ selectedIds.includes( service.id ) }
					onChange={ ( checked ) => onToggle( service.id, checked ) }
				/>
			) ) }
		</div>
	);
}

/**
 * The core `/wp/v2/users?search=` combobox linking a resource to a real WP account (Task 16
 * brief). `ComboboxControl` pins its suggestion list with viewport coordinates so a scrolling
 * ancestor can never clip it (see `Combobox.tsx`).
 */
function WpUserLinkControl( { wpUserId, onChange }: { wpUserId: number | null; onChange: ( id: number | null ) => void } ) {
	const [ search, setSearch ] = useState( '' );
	const searchResults = useWpUsers( search );
	const linkedUser = useWpUser( wpUserId );

	const options = new Map< string, string >();
	if ( null !== wpUserId && undefined !== linkedUser.data ) {
		options.set( String( wpUserId ), linkedUser.data.name );
	}
	for ( const user of searchResults.data ?? [] ) {
		options.set( String( user.id ), user.name );
	}

	return (
		<ComboboxControl
			__next40pxDefaultSize
			__nextHasNoMarginBottom
			label={ __( 'Linked WP user', 'reservant' ) }
			value={ null === wpUserId ? null : String( wpUserId ) }
			options={ Array.from( options.entries() ).map( ( [ value, label ] ) => ( { value, label } ) ) }
			onFilterValueChange={ setSearch }
			onChange={ ( value ) => onChange( null === value || '' === value ? null : Number( value ) ) }
		/>
	);
}

/** "Staff / Alex" - the trail ends where the operator stands, and the first crumb is the way back. */
function StaffCrumbs( { name }: { name: string } ) {
	return (
		<nav className="rv-crumbs" aria-label={ __( 'Breadcrumb', 'reservant' ) }>
			<a
				href="#/"
				onClick={ ( event ) => {
					event.preventDefault();
					window.location.hash = '';
				} }
			>
				{ __( 'Staff', 'reservant' ) }
			</a>
			<span aria-hidden="true">/</span>
			<span>{ name }</span>
		</nav>
	);
}

export interface StaffDetailPageProps {
	/** The persisted row this page edits, or null for `#/new` - the blank onboarding form. */
	resource: Resource | null;
}

/**
 * One staff member, on their own page: `admin.php?page=reservant-staff#/{id}`, or `#/new` while
 * creating. The right-hand drawer this replaces held the longest form in the admin; the page
 * gives it the same shell every service detail page has - named sections, a sticky save bar, a
 * breadcrumb back - because an owner walking from a service's page to a staff member's page is
 * walking between the same KIND of place, and the settled ruling is one style for the whole Set
 * up column: a record's editor is a page, a modal is for the Today side's transient acts.
 *
 * The per-member exceptions panel and the danger zone exist only for a PERSISTED row - the first
 * save of a new member is what creates the record they need, so creating routes to `#/{id}`
 * where both appear (the create-then-detail motion `NewServicePage` established). A save of an
 * existing member stays put and re-seeds the form from the server's answer, so what is on screen
 * is what is stored.
 */
export function StaffDetailPage( { resource }: StaffDetailPageProps ) {
	const { addToast } = useToasts();
	const servicesQuery = useServices();
	const saveResource = useSaveResource();
	const editor = useStaffForm( resource );

	const persistedId = resource?.id ?? null;
	const blackouts = useBlackouts( persistedId );
	const deleteFlow = useStaffDeleteFlow( {
		selectedId: persistedId,
		saveResource,
		onDeleted: () => {
			window.location.hash = '';
		},
		// Deactivation ends the errand the delete began - the admin is leaving this record, and
		// the outcome reads in the list, where "Show inactive staff" now holds the row.
		onDeactivated: () => {
			window.location.hash = '';
		},
	} );

	function handleSave(): void {
		saveResource.mutate( editor.savePayload( persistedId ), {
			onSuccess: ( saved ) => {
				addToast( __( 'Staff member saved.', 'reservant' ) );
				if ( null === persistedId ) {
					// The first save creates the record; its page is where the exceptions panel
					// and the danger zone live, so the route moves to it (`useSaveResource` has
					// already seeded the list cache with the row in hand).
					window.location.hash = `#/${ saved.id }`;
					return;
				}
				editor.seedFrom( saved );
				deleteFlow.clearConflict();
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	const title = null === resource ? __( 'New staff member', 'reservant' ) : resource.name;
	const canSave = '' !== editor.form.name.trim();
	const services = servicesQuery.data ?? [];

	return (
		<div className="rv-form rv-stack">
			<StaffCrumbs name={ title } />

			<header className="rv-titlerow">
				<h2 className="rv-titlerow__name">{ title }</h2>
				{ null !== resource && <StatusChip status={ editor.form.status } /> }
			</header>

			<PanelSection title={ __( 'Basics', 'reservant' ) }>
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Name', 'reservant' ) }
					value={ editor.form.name }
					onChange={ ( value ) => editor.patchForm( { name: value } ) }
				/>
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					type="email"
					label={ __( 'Email', 'reservant' ) }
					value={ editor.form.email }
					onChange={ ( value ) => editor.patchForm( { email: value } ) }
				/>
				<WpUserLinkControl wpUserId={ editor.wpUserId } onChange={ editor.setWpUserId } />
				{ null !== persistedId && (
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Status', 'reservant' ) }
						value={ editor.form.status }
						options={ [
							{ label: __( 'Active', 'reservant' ), value: 'active' },
							{ label: __( 'Inactive', 'reservant' ), value: 'inactive' },
						] }
						onChange={ ( value ) => editor.patchForm( { status: value as Resource[ 'status' ] } ) }
					/>
				) }
			</PanelSection>

			<PanelSection
				title={ __( 'Services performed', 'reservant' ) }
				meta={ sprintf(
					/* translators: 1: services ticked for this staff member, 2: services in the catalog. */
					__( '%1$d of %2$d selected', 'reservant' ),
					editor.serviceIds.length,
					services.length
				) }
			>
				<ServicesChecklist services={ services } selectedIds={ editor.serviceIds } onToggle={ editor.toggleService } />
			</PanelSection>

			<PanelSection title={ __( 'Weekly availability', 'reservant' ) }>
				<WeeklyRulesEditor rules={ editor.rules } onAdd={ editor.addRule } onRemove={ editor.removeRule } onChange={ editor.changeRule } />
			</PanelSection>

			{ null !== resource && (
				<PanelSection title={ __( 'Exceptions (this staff member)', 'reservant' ) }>
					<BlackoutPanel
						errorText={ __( 'Could not load this staff member\'s blackout dates.', 'reservant' ) }
						query={ blackouts.resourceQuery }
						form={ blackouts.resourceForm }
						onChangeForm={ blackouts.patchResourceForm }
						onSubmit={ blackouts.addResourceException }
						onDelete={ blackouts.removeResourceException }
						addBusy={ blackouts.addPending }
						removeBusy={ blackouts.removePending }
					/>
				</PanelSection>
			) }

			{ null !== persistedId && (
				<PanelSection title={ __( 'Danger zone', 'reservant' ) } danger>
					<div>
						<Button variant="secondary" isDestructive isBusy={ deleteFlow.isDeleting } onClick={ deleteFlow.openConfirm }>
							{ __( 'Delete staff member', 'reservant' ) }
						</Button>
					</div>
					{ deleteFlow.conflictId === persistedId && (
						<Notice status="warning" isDismissible={ false }>
							{ __( 'This staff member is still named by existing bookings and cannot be deleted.', 'reservant' ) }
							{ ' ' }
							<Button variant="link" onClick={ deleteFlow.deactivateInstead }>
								{ __( 'Deactivate them instead.', 'reservant' ) }
							</Button>
						</Notice>
					) }
				</PanelSection>
			) }

			<div className="rv-savebar">
				<Button variant="primary" disabled={ ! canSave } isBusy={ saveResource.isPending } onClick={ handleSave }>
					{ __( 'Save staff member', 'reservant' ) }
				</Button>
			</div>

			{ deleteFlow.confirmOpen && (
				<DeleteStaffConfirm onConfirm={ deleteFlow.deleteNow } onCancel={ deleteFlow.closeConfirm } />
			) }
		</div>
	);
}

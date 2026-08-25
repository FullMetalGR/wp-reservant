import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, ComboboxControl, Modal, Notice, SelectControl, TextControl } from '../../components/ui';
import { useWpUser, useWpUsers } from '../../api/queries';
import type { Resource, Service } from '../../api/types';
import { BlackoutPanel, type BlackoutsController } from './blackouts';
import { type StaffDeleteFlow } from './deleteFlow';
import { type StaffFormEditor } from './useStaffForm';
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
 * brief). `ComboboxControl` pins its suggestion list with viewport coordinates precisely because
 * this field now lives in a drawer whose body scrolls - an absolutely-positioned list would be
 * clipped at the scroll edge (see `Combobox.tsx`).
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

interface StaffEditorDrawerProps {
	selectedId: number | null;
	/** The selected row as the fetched list knows it - the gate for the per-resource blackout panel, which only exists for a PERSISTED row. */
	selected: Resource | null;
	services: Service[] | undefined;
	editor: StaffFormEditor;
	blackouts: BlackoutsController;
	deleteFlow: StaffDeleteFlow;
	isSaving: boolean;
	onSave: () => void;
	onRequestClose: () => void;
}

/**
 * The staff editor's drawer body: identity fields, the linked WP user, the services checklist, the
 * weekly rules editor, the per-resource blackout panel, and the delete flow's two inline halves
 * (the Delete button and the 409 deactivation offer). All state lives with the screen and its
 * hooks - this component only lays it out, so the screen's `requestCloseEditor` keeps reading the
 * same `deleteFlow.confirmOpen` flag the confirm modal sets.
 */
export function StaffEditorDrawer( {
	selectedId,
	selected,
	services,
	editor,
	blackouts,
	deleteFlow,
	isSaving,
	onSave,
	onRequestClose,
}: StaffEditorDrawerProps ) {
	const canSave = '' !== editor.form.name.trim();

	return (
		<Modal
			title={ null === selectedId ? __( 'New staff member', 'reservant' ) : __( 'Edit staff member', 'reservant' ) }
			onRequestClose={ onRequestClose }
			variant="drawer"
			// Save alone is pinned - no paired "Cancel", because this drawer outlives its
			// saves (the SeatMaps rule): after the first one lands that word would promise
			// an undo it cannot deliver. The header's X and Escape are the honest ways out.
			// Delete is deliberately not pinned here either (the ServicesScreen ruling): a
			// destructive control permanently seated next to the primary invites the worst
			// misclick this screen has, and its 409-conflict answer renders inline in the
			// body where Delete itself lives, so the two halves of that flow stay adjacent.
			footer={
				<Button variant="primary" disabled={ ! canSave } isBusy={ isSaving } onClick={ onSave }>
					{ __( 'Save staff member', 'reservant' ) }
				</Button>
			}
		>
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

			{ null !== selectedId && (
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

			<h3>{ __( 'Services performed', 'reservant' ) }</h3>
			<ServicesChecklist services={ services ?? [] } selectedIds={ editor.serviceIds } onToggle={ editor.toggleService } />

			<h3>{ __( 'Weekly availability', 'reservant' ) }</h3>
			<WeeklyRulesEditor rules={ editor.rules } onAdd={ editor.addRule } onRemove={ editor.removeRule } onChange={ editor.changeRule } />

			{ null !== selected && (
				<>
					<h3>{ __( 'Exceptions (this staff member)', 'reservant' ) }</h3>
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
				</>
			) }

			{ null !== selectedId && (
				<Button variant="secondary" isDestructive isBusy={ deleteFlow.isDeleting } onClick={ deleteFlow.openConfirm }>
					{ __( 'Delete staff member', 'reservant' ) }
				</Button>
			) }

			{ deleteFlow.conflictId === selectedId && null !== selectedId && (
				<Notice status="warning" isDismissible={ false }>
					{ __( 'This staff member is still named by existing bookings and cannot be deleted.', 'reservant' ) }
					{ ' ' }
					<Button variant="link" onClick={ deleteFlow.deactivateInstead }>
						{ __( 'Deactivate them instead.', 'reservant' ) }
					</Button>
				</Notice>
			) }
		</Modal>
	);
}

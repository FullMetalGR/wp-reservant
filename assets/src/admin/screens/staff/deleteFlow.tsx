import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import type { UseMutationResult } from '@tanstack/react-query';
import { Button, Modal } from '../../components/ui';
import { isReferencedConflict } from '../../api/client';
import { useDeleteResource, type ResourceSaveInput } from '../../api/queries';
import type { Resource } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { errorMessage } from '../../../shared';

interface StaffDeleteFlowArgs {
	selectedId: number | null;
	/**
	 * The screen's own save mutation, shared rather than a second `useSaveResource()` instance: the
	 * drawer's pinned Save button reads `saveResource.isPending`, and a deactivation running on a
	 * private instance would leave that button looking idle mid-request.
	 */
	saveResource: UseMutationResult< Resource, Error, ResourceSaveInput >;
	onDeleted: () => void;
	onDeactivated: () => void;
}

export interface StaffDeleteFlow {
	confirmOpen: boolean;
	conflictId: number | null;
	openConfirm: () => void;
	closeConfirm: () => void;
	clearConflict: () => void;
	deleteNow: () => void;
	deactivateInstead: () => void;
	isDeleting: boolean;
}

/**
 * The two-step delete flow `ServicesScreen` established: a styled confirm, then the DELETE, and -
 * when the booking history still names this staff member - the 409 `referenced` answer
 * (`ResourcesAdminController::destroy()`) surfaced as an inline offer to deactivate instead.
 */
export function useStaffDeleteFlow( { selectedId, saveResource, onDeleted, onDeactivated }: StaffDeleteFlowArgs ): StaffDeleteFlow {
	const { addToast } = useToasts();
	const deleteResource = useDeleteResource();
	// The flow's own state (the `ServicesScreen` pair): which row a delete was refused for (409
	// `referenced`, rendered as the inline deactivation offer), and whether the styled confirm is
	// stacked over the drawer right now - the flag the screen's `requestCloseEditor` reads.
	const [ conflictId, setConflictId ] = useState< number | null >( null );
	const [ confirmOpen, setConfirmOpen ] = useState( false );

	function deleteNow(): void {
		if ( null === selectedId ) {
			return;
		}
		setConfirmOpen( false );
		const id = selectedId;
		deleteResource.mutate( id, {
			onSuccess: () => {
				addToast( __( 'Staff member deleted.', 'reservant' ) );
				onDeleted();
			},
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					setConflictId( id );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	/**
	 * The 409 way forward: `PUT { status: 'inactive' }`, which the referenced-delete guard never
	 * blocks. Unlike a plain save this CLOSES the drawer via `onDeactivated` (the `ServicesScreen`
	 * rule rather than the staff drawer's stay-open one): deactivation ends the errand the delete
	 * began - the admin is leaving this record, not onboarding it - and the outcome reads in the
	 * list, where the kept selection (the view filter's `id === selectedId` clause) holds the
	 * now-inactive row visible instead of letting it vanish like the deletion that was just refused.
	 */
	function deactivateInstead(): void {
		if ( null === selectedId ) {
			return;
		}
		saveResource.mutate(
			{ id: selectedId, status: 'inactive' },
			{
				onSuccess: () => {
					addToast( __( 'Staff member deactivated. They stay listed under "Show inactive staff".', 'reservant' ) );
					setConflictId( null );
					onDeactivated();
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	return {
		confirmOpen,
		conflictId,
		openConfirm: () => setConfirmOpen( true ),
		closeConfirm: () => setConfirmOpen( false ),
		clearConflict: () => setConflictId( null ),
		deleteNow,
		deactivateInstead,
		isDeleting: deleteResource.isPending,
	};
}

/** The styled confirm the Delete button opens - `deleteNow` on confirm, `closeConfirm` on either way out. */
export function DeleteStaffConfirm( { onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void } ) {
	return (
		<Modal title={ __( 'Delete staff member?', 'reservant' ) } onRequestClose={ onCancel }>
			<p>{ __( 'This cannot be undone. Their weekly hours and blackout dates are removed with them.', 'reservant' ) }</p>
			<Button variant="primary" isDestructive onClick={ onConfirm }>
				{ __( 'Delete', 'reservant' ) }
			</Button>
			<Button variant="tertiary" onClick={ onCancel }>
				{ __( 'Cancel', 'reservant' ) }
			</Button>
		</Modal>
	);
}

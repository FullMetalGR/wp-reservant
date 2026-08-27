import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Modal, Notice } from '../../components/ui';
import { errorMessage } from '../../../shared';
import { isReferencedConflict } from '../../api/client';
import { useDeleteService, useSaveService } from '../../api/queries';
import type { Service } from '../../api/types';
import { useToasts } from '../../components/Toasts';

interface DangerZoneProps {
	service: Service;
}

/**
 * The delete flow both detail pages share, ported off the old drawer: Delete asks first through
 * a styled confirm, a landed delete leaves the page for the catalog (the record it described is
 * gone), and the 409 `referenced` refusal renders inline beside the button that earned it, with
 * deactivation offered as the way out - `PUT { status: 'inactive' }`, which the guard never
 * blocks. Deactivation keeps the page: the row still exists, now resting, and "Show inactive
 * services" is where the catalog lists it.
 */
export function DangerZone( { service }: DangerZoneProps ) {
	const { addToast } = useToasts();
	const deleteService = useDeleteService();
	const saveService = useSaveService();
	const [ confirmOpen, setConfirmOpen ] = useState( false );
	const [ conflict, setConflict ] = useState( false );

	function handleDelete(): void {
		setConfirmOpen( false );
		deleteService.mutate( service.id, {
			onSuccess: () => {
				addToast( __( 'Service deleted.', 'reservant' ) );
				window.location.hash = '';
			},
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					setConflict( true );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	function handleDeactivateInstead(): void {
		saveService.mutate(
			{ id: service.id, status: 'inactive' },
			{
				onSuccess: () => {
					addToast( __( 'Service deactivated. It stays listed under "Show inactive services".', 'reservant' ) );
					setConflict( false );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	return (
		<>
			<Button variant="secondary" isDestructive isBusy={ deleteService.isPending } onClick={ () => setConfirmOpen( true ) }>
				{ __( 'Delete service', 'reservant' ) }
			</Button>

			{ conflict && (
				<Notice status="warning" isDismissible={ false }>
					{ __( 'This service is still used by existing bookings and cannot be deleted.', 'reservant' ) }
					{ ' ' }
					<Button variant="link" onClick={ handleDeactivateInstead }>
						{ __( 'Deactivate it instead.', 'reservant' ) }
					</Button>
				</Notice>
			) }

			{ confirmOpen && (
				<Modal title={ __( 'Delete service?', 'reservant' ) } onRequestClose={ () => setConfirmOpen( false ) }>
					<p>{ __( 'This cannot be undone.', 'reservant' ) }</p>
					<Button variant="primary" isDestructive onClick={ handleDelete }>
						{ __( 'Delete', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setConfirmOpen( false ) }>
						{ __( 'Cancel', 'reservant' ) }
					</Button>
				</Modal>
			) }
		</>
	);
}

import type { UseMutationResult } from '@tanstack/react-query';
import { __ } from '@wordpress/i18n';
import { Button, Modal } from '../../components/ui';
import { isReferencedConflict } from '../../api/client';
import type { Occurrence } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { errorMessage } from '../../../shared';

interface CancelOccurrenceModalProps {
	occurrence: Occurrence;
	/** Owned by `EventDetailPage`, not here - its comment there says why the callbacks must outlive this modal. */
	cancelOccurrence: UseMutationResult< void, Error, number >;
	onClose: () => void;
	/** The 409 `referenced` refusal, handed up so `EventDetailPage` can show its table-level notice. */
	onConflict: ( occurrenceId: number ) => void;
}

/**
 * The guarded cancel: a styled confirm `Modal`, never `window.confirm` - the refusal path needs
 * somewhere visible to land. Confirming closes the modal immediately and fires the soft cancel
 * (`useCancelOccurrence`'s DELETE - existing bookings remain, new ones are refused), so the
 * answer always arrives after this modal is gone: a landed cancel toasts, and the 409
 * `referenced` a still-actively-booked occurrence is refused with goes up through `onConflict`
 * to the table-level notice `EventDetailPage` keeps - there is no editor backdrop in the way here,
 * so table level is exactly where the admin is looking.
 */
export function CancelOccurrenceModal( { occurrence, cancelOccurrence, onClose, onConflict }: CancelOccurrenceModalProps ) {
	const { addToast } = useToasts();

	function handleConfirm(): void {
		onClose();
		cancelOccurrence.mutate( occurrence.id, {
			onSuccess: () => addToast( __( 'Occurrence cancelled.', 'reservant' ) ),
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					onConflict( occurrence.id );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	return (
		<Modal title={ __( 'Cancel this occurrence?', 'reservant' ) } onRequestClose={ onClose }>
			<p>{ __( 'Any existing bookings will remain, but no new ones can be made against it.', 'reservant' ) }</p>
			<Button variant="primary" isDestructive isBusy={ cancelOccurrence.isPending } onClick={ handleConfirm }>
				{ __( 'Cancel occurrence', 'reservant' ) }
			</Button>
			<Button variant="tertiary" onClick={ onClose }>
				{ __( 'Keep it', 'reservant' ) }
			</Button>
		</Modal>
	);
}

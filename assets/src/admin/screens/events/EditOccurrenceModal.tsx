import type { UseMutationResult } from '@tanstack/react-query';
import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Modal, Notice } from '../../components/ui';
import { isReferencedConflict } from '../../api/client';
import type { OccurrenceSaveInput } from '../../api/queries';
import type { Occurrence } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { ApiError, errorMessage, siteToUtc } from '../../../shared';
import { OccurrenceFormFields, formFromOccurrence, isFormDirty } from './OccurrenceFormFields';
import type { OccurrenceFormState } from './OccurrenceFormFields';

/**
 * True for the `capacity` 409 `OccurrencesAdminController::checkGuards()` refuses a PUT with when
 * the new capacity would fall below the seats already blocked - a DISTINCT refusal from
 * `referenced` (`isReferencedConflict` never matches it), read the same way that helper reads its
 * own: the machine reason rides in `ApiError.message`
 * (`Rest\Errors::failure( new RuntimeException( 'capacity' ) )`). Local to this dialog because
 * the occurrence PUT it sends is the only route that answers it.
 */
function isCapacityConflict( error: unknown ): boolean {
	return error instanceof ApiError && 'capacity' === error.message;
}

/**
 * Only what the admin actually touched goes on the wire - a correctness rule, not thrift:
 * the server counts a PRESENT `start_utc`/`end_utc` as touching the schedule even when the
 * value is identical (`sanitizePatch` keeps any param sent; `checkGuards` keys on the
 * key's presence), so always sending both would turn a bare capacity bump on a booked
 * occurrence into a 409 `referenced` - refusing exactly the edit the schedule-only guard
 * was shaped to allow. The date feeds both instants, so changing it touches both. A touched
 * instant goes through `siteToUtc` like the composer's POST - the server parses it as an
 * unambiguous UTC wall-clock.
 */
function touchedFieldsPatch(
	occurrence: Occurrence,
	form: OccurrenceFormState,
	baseline: OccurrenceFormState,
	needsCapacity: boolean,
	timezone: string
): OccurrenceSaveInput {
	const startTouched = form.date !== baseline.date || form.startTime !== baseline.startTime;
	const endTouched = form.date !== baseline.date || form.endTime !== baseline.endTime;
	const capacityTouched = needsCapacity && form.capacity !== baseline.capacity;

	return {
		id: occurrence.id,
		start_utc: startTouched ? siteToUtc( form.date, form.startTime, timezone ) : undefined,
		end_utc: endTouched ? siteToUtc( form.date, form.endTime, timezone ) : undefined,
		capacity: capacityTouched ? parseInt( form.capacity, 10 ) || 0 : undefined,
	};
}

interface EditOccurrenceModalProps {
	occurrence: Occurrence;
	needsCapacity: boolean;
	showSeatMapNote: boolean;
	timezone: string;
	/** The page's one save pipe, shared with the composer's single mode - `EventDetailPage` says why it owns it. */
	saveOccurrence: UseMutationResult< Occurrence, Error, OccurrenceSaveInput >;
	onClose: () => void;
}

/**
 * The edit dialog: an editor over ONE selected row, rescheduling or re-sizing the occurrence
 * through `useSaveOccurrence`'s PUT arm - the route `OccurrencesAdminController::update()` had
 * served all along with nothing sending an `id`. It takes the opposite side of every lifecycle
 * call the composer's single-mode hopper (`DatesPanel`) makes, because it is the thing that
 * hopper deliberately is not, so the one-shot rule applies: a property sheet that
 * CLOSES on a landed save (the result reads in the table underneath) and carries a paired Cancel
 * in its footer, where the word promises exactly the undo it delivers since nothing lands before
 * Save.
 *
 * Its patch carries ONLY the fields whose values differ from the prefill (`touchedFieldsPatch`
 * says why presence alone trips the server's schedule guard), and the two 409 reasons the PUT
 * can answer each get their own inline `Notice` INSIDE the dialog, where the admin is looking -
 * the backdrop covers the spot a table-level notice like `cancelConflict`'s would land on:
 * `referenced` means the date and time are locked while bookings actively hold the occurrence;
 * `capacity` means the new number is below the seats already blocked, a distinct refusal
 * `isReferencedConflict` never matches (`isCapacityConflict` does).
 *
 * `EventDetailPage` mounts the dialog per open, keyed on the row, so the prefill
 * (`formFromOccurrence`) is computed once at mount and stands for the dialog's whole life.
 */
export function EditOccurrenceModal( {
	occurrence,
	needsCapacity,
	showSeatMapNote,
	timezone,
	saveOccurrence,
	onClose,
}: EditOccurrenceModalProps ) {
	const { addToast } = useToasts();
	// The prefill is the baseline: the dirty check's reference AND the diff `touchedFieldsPatch`
	// works against. Computed once at mount (see the dialog docblock).
	const [ baseline ] = useState( () => formFromOccurrence( occurrence, timezone ) );
	const [ form, setForm ] = useState( baseline );
	// Which 409 reason the last save attempt was refused with - the inline Notice INSIDE the
	// dialog (the dialog docblock says why not a table-level notice like `cancelConflict`).
	const [ refusal, setRefusal ] = useState< 'referenced' | 'capacity' | null >( null );

	function patchForm( patch: Partial< OccurrenceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...patch } ) );
	}

	/**
	 * The edit dialog's every user-initiated way out - Escape, backdrop, the X, the footer Cancel.
	 * A dialog dismisses on accidents, so typed work is guarded by a prompt rather than discarded
	 * silently; `window.confirm` because it is synchronous and stacks no Escape listener of its own.
	 */
	function requestClose(): void {
		if ( isFormDirty( form, baseline ) && ! window.confirm( __( 'Discard unsaved changes to this occurrence?', 'reservant' ) ) ) {
			return;
		}
		onClose();
	}

	function handleSave(): void {
		saveOccurrence.mutate( touchedFieldsPatch( occurrence, form, baseline, needsCapacity, timezone ), {
			onSuccess: () => {
				addToast( __( 'Occurrence updated.', 'reservant' ) );
				// Close on success - the `ServicesScreen` rule for a one-shot property sheet:
				// the saved result reads in the table this dialog covers.
				onClose();
			},
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					setRefusal( 'referenced' );
					return;
				}
				if ( isCapacityConflict( error ) ) {
					setRefusal( 'capacity' );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	const canSave = '' !== form.date.trim() && ( ! needsCapacity || '' !== form.capacity.trim() );

	return (
		<Modal
			title={ __( 'Edit occurrence', 'reservant' ) }
			onRequestClose={ requestClose }
			// Save AND a paired Cancel - not the hopper's lone submit: nothing lands
			// here before Save, so Cancel promises exactly the undo it delivers.
			footer={
				<>
					<Button variant="primary" disabled={ ! canSave } isBusy={ saveOccurrence.isPending } onClick={ handleSave }>
						{ __( 'Save changes', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ requestClose }>
						{ __( 'Cancel', 'reservant' ) }
					</Button>
				</>
			}
		>
			{ null !== refusal && (
				<Notice status="warning" isDismissible={ false }>
					{ 'referenced' === refusal
						? __( 'The date and time cannot be changed while this occurrence has active bookings.', 'reservant' )
						: __( 'Capacity cannot drop below what is already booked.', 'reservant' ) }
				</Notice>
			) }
			<OccurrenceFormFields
				form={ form }
				onPatch={ patchForm }
				needsCapacity={ needsCapacity }
				showSeatMapNote={ showSeatMapNote }
				timezone={ timezone }
			/>
		</Modal>
	);
}

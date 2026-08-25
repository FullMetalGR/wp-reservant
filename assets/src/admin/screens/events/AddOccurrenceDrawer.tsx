import type { UseMutationResult } from '@tanstack/react-query';
import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Modal } from '../../components/ui';
import type { OccurrenceSaveInput } from '../../api/queries';
import type { Occurrence } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { errorMessage, siteToUtc } from '../../../shared';
import { OccurrenceFormFields, blankAddForm, isFormDirty } from './OccurrenceFormFields';
import type { OccurrenceFormState } from './OccurrenceFormFields';

interface AddOccurrenceDrawerProps {
	serviceId: number;
	needsCapacity: boolean;
	showSeatMapNote: boolean;
	timezone: string;
	/** The screen's one save pipe, lent to whichever drawer is up - `EventsScreen` says why it owns it. */
	saveOccurrence: UseMutationResult< Occurrence, Error, OccurrenceSaveInput >;
	onClose: () => void;
}

/**
 * The add form in a right-hand drawer (the `ServicesScreen`/`SeatMapsScreen` pattern) opened by
 * "Add occurrence", with the submit pinned in the footer. Its site-tz date+time inputs are
 * converted to the wire's UTC strings via `siteToUtc` - never sent as raw local strings, because
 * the server's `utcDateTime()` parser expects an unambiguous UTC wall-clock, per
 * `OccurrencesAdminController`'s own docblock.
 *
 * Unlike the services drawer it STAYS OPEN after a save, and unlike every other drawer it is a
 * CREATE hopper, not an editor over a selected row: an event's schedule is entered in runs (a
 * weekly seminar is its whole season in one sitting), so each successful add files a row,
 * announces itself in a toast, clears the DATE and keeps the times and capacity standing for the
 * next date in the run. Clearing only the date is also the double-add guard - an empty date
 * disables the footer button, so a second press cannot file the same occurrence twice.
 * Close-on-save would buy nothing here (there is no selected-row highlight to land back on) and
 * would cost an open-pick-save cycle per date of the season.
 *
 * `EventsScreen` mounts this drawer only while it is open, so mounting IS the reset: a fresh
 * open always starts from `blankAddForm`.
 */
export function AddOccurrenceDrawer( {
	serviceId,
	needsCapacity,
	showSeatMapNote,
	timezone,
	saveOccurrence,
	onClose,
}: AddOccurrenceDrawerProps ) {
	const { addToast } = useToasts();
	const [ form, setForm ] = useState< OccurrenceFormState >( blankAddForm() );
	// What the drawer opened with, or the state a successful add left behind - the reference the
	// discard prompt compares against before letting a dismissal throw typed input away.
	const [ baseline, setBaseline ] = useState< OccurrenceFormState >( blankAddForm() );

	function patchForm( patch: Partial< OccurrenceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...patch } ) );
	}

	/**
	 * Every user-initiated way out of the drawer - Escape, backdrop, the X - funnels through here.
	 * A drawer dismisses on accidents the old always-on-screen form could not have, so a picked
	 * date is guarded by a prompt rather than discarded silently. `window.confirm` deliberately
	 * (the `ServicesScreen` rationale): synchronous, and no Escape listener of its own to re-enter
	 * the overlay stacking problem with.
	 */
	function requestClose(): void {
		if ( isFormDirty( form, baseline ) && ! window.confirm( __( 'Discard this unsaved occurrence?', 'reservant' ) ) ) {
			return;
		}
		onClose();
	}

	function handleAdd(): void {
		if ( 0 === serviceId ) {
			return;
		}
		const startUtc = siteToUtc( form.date, form.startTime, timezone );
		const endUtc = siteToUtc( form.date, form.endTime, timezone );

		saveOccurrence.mutate(
			{
				service_id: serviceId,
				start_utc: startUtc,
				end_utc: endUtc,
				capacity: needsCapacity ? parseInt( form.capacity, 10 ) || 0 : undefined,
			},
			{
				onSuccess: () => {
					addToast( __( 'Occurrence added.', 'reservant' ) );
					// The drawer stays open for the next date of the run (see the drawer docblock):
					// only the date is cleared, and the baseline moves with the form so closing
					// right after a landed add never prompts about work that is already filed.
					const next = { ...form, date: '' };
					setForm( next );
					setBaseline( next );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	const canAdd = 0 !== serviceId && '' !== form.date.trim() && ( ! needsCapacity || '' !== form.capacity.trim() );

	return (
		<Modal
			title={ __( 'Add an occurrence', 'reservant' ) }
			onRequestClose={ requestClose }
			variant="drawer"
			// The submit alone is pinned - no paired "Cancel", because this drawer
			// outlives its saves (the SeatMaps rule): after the first add lands that
			// word would promise an undo it cannot deliver. X and Escape are the
			// honest ways out.
			footer={
				<Button variant="primary" disabled={ ! canAdd } isBusy={ saveOccurrence.isPending } onClick={ handleAdd }>
					{ __( 'Add occurrence', 'reservant' ) }
				</Button>
			}
		>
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

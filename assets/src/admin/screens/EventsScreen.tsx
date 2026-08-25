import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { format } from 'date-fns';
import { Button, DateField, Modal, Notice, SelectControl, Spinner, TextControl, TimeField } from '../components/ui';
import { bootConfig } from '../boot';
import { formatWhen } from '../format';
import { isReferencedConflict } from '../api/client';
import { useCancelOccurrence, useOccurrences, useSaveOccurrence, useServices } from '../api/queries';
import type { Occurrence, Service } from '../api/types';
import { useToasts } from '../components/Toasts';
import { ApiError, errorMessage, siteToUtc, utcToSite } from '../../shared';

/**
 * Event services only - an occurrence has no meaning for an appointment service. Inactive event
 * services are offered too, marked as such: their existing occurrences still exist and may still
 * need cancelling, which this screen is the only place to do.
 */
function eventServiceOptions( services: Service[] ): { label: string; value: string }[] {
	return [
		{ label: __( 'Select an event', 'reservant' ), value: '0' },
		...services
			.filter( ( service ) => 'event' === service.type )
			.map( ( service ) => ( {
				label:
					'inactive' === service.status
						? sprintf(
								/* translators: %s: service name. */
								__( '%s (inactive)', 'reservant' ),
								service.name
						  )
						: service.name,
				value: String( service.id ),
			} ) ),
	];
}

interface OccurrencesTableProps {
	occurrences: Occurrence[];
	timezone: string;
	onEdit: ( occurrence: Occurrence ) => void;
	onCancel: ( occurrence: Occurrence ) => void;
}

function OccurrencesTable( { occurrences, timezone, onEdit, onCancel }: OccurrencesTableProps ) {
	if ( 0 === occurrences.length ) {
		return (
			<div className="rv-panel rv-empty">
				<p className="rv-empty__title">{ __( 'No dates scheduled yet', 'reservant' ) }</p>
				<p>{ __( 'Add one with "Add occurrence" and it becomes bookable straight away.', 'reservant' ) }</p>
			</div>
		);
	}

	return (
		<div className="rv-tablewrap">
			<table className="rv-table">
				<thead>
					<tr>
						<th>{ __( 'Start', 'reservant' ) }</th>
						<th>{ __( 'End', 'reservant' ) }</th>
						<th className="rv-table__num">{ __( 'Booked / Capacity', 'reservant' ) }</th>
						<th>{ __( 'Status', 'reservant' ) }</th>
						<th />
					</tr>
				</thead>
				<tbody>
					{ occurrences.map( ( occurrence ) => {
						const cancelled = 'active' !== occurrence.status;
						return (
							<tr key={ occurrence.id } className={ cancelled ? 'rv-table__row--void' : undefined }>
								<td className="rv-table__strong rv-num">{ formatWhen( occurrence.start_utc, timezone ) }</td>
								<td className="rv-num">{ formatWhen( occurrence.end_utc, timezone ) }</td>
								<td className="rv-table__num">{ `${ occurrence.booked } / ${ occurrence.capacity }` }</td>
								<td>
									<span className={ cancelled ? 'rv-chip rv-chip--void' : 'rv-chip rv-chip--live' }>
										{ cancelled ? __( 'Cancelled', 'reservant' ) : __( 'Active', 'reservant' ) }
									</span>
								</td>
								<td>
									{ ! cancelled && (
										<>
											<Button variant="tertiary" onClick={ () => onEdit( occurrence ) }>
												{ __( 'Edit', 'reservant' ) }
											</Button>
											<Button variant="tertiary" isDestructive onClick={ () => onCancel( occurrence ) }>
												{ __( 'Cancel', 'reservant' ) }
											</Button>
										</>
									) }
								</td>
							</tr>
						);
					} ) }
				</tbody>
			</table>
		</div>
	);
}

/** One shape for both drawers' forms - they differ in lifecycle (see the class docblock), never in fields. */
interface OccurrenceFormState {
	date: string;
	startTime: string;
	endTime: string;
	capacity: string;
}

function blankAddForm(): OccurrenceFormState {
	return { date: '', startTime: '09:00', endTime: '10:00', capacity: '10' };
}

/** Field-by-field like `ServicesScreen`'s `isDirty` - every field is a string, so `!==` is exact. */
function isFormDirty( form: OccurrenceFormState, baseline: OccurrenceFormState ): boolean {
	return ( Object.keys( baseline ) as ( keyof OccurrenceFormState )[] ).some( ( key ) => form[ key ] !== baseline[ key ] );
}

/**
 * Prefill for the edit drawer: the wire's `*_utc` instants converted into the SITE's wall clock
 * (`utcToSite` - the same conversion `formatWhen` renders through) and spelled as the machine
 * `yyyy-MM-dd`/`HH:mm` that `DateField`/`TimeField` store. Deliberately NOT
 * `formatDay`/`formatClock`: those spell the site's DISPLAY formats (Settings > General), which
 * the fields only wear on their faces - storing one would break the round trip on any site whose
 * display formats differ from the machine shapes. One date field means one site day, same as the
 * add form; an occurrence whose end crosses site midnight keeps its true end for as long as the
 * end fields stay untouched, because an untouched field never goes on the wire
 * (`handleEditSave`).
 */
function formFromOccurrence( occurrence: Occurrence, timezone: string ): OccurrenceFormState {
	const start = utcToSite( occurrence.start_utc, timezone );
	const end = utcToSite( occurrence.end_utc, timezone );
	return {
		date: format( start, 'yyyy-MM-dd' ),
		startTime: format( start, 'HH:mm' ),
		endTime: format( end, 'HH:mm' ),
		capacity: String( occurrence.capacity ),
	};
}

/**
 * True for the `capacity` 409 `OccurrencesAdminController::checkGuards()` refuses a PUT with when
 * the new capacity would fall below the seats already blocked - a DISTINCT refusal from
 * `referenced` (`isReferencedConflict` never matches it), read the same way that helper reads its
 * own: the machine reason rides in `ApiError.message`
 * (`Rest\Errors::failure( new RuntimeException( 'capacity' ) )`). Local to this screen because the
 * occurrence PUT is the only route that answers it.
 */
function isCapacityConflict( error: unknown ): boolean {
	return error instanceof ApiError && 'capacity' === error.message;
}

/**
 * The events (occurrences) screen (Task 16 brief): an event-service select, the occurrence table
 * (booked/capacity, status), an add form whose site-tz date+time inputs are converted to the wire's
 * UTC strings via `siteToUtc` (never sent as raw local strings - the server's `utcDateTime()`
 * parser expects an unambiguous UTC wall-clock, per `OccurrencesAdminController`'s own docblock),
 * a guarded cancel behind a confirm `Modal` (never `window.confirm` - a soft cancel that answers
 * 409 `referenced` while any booking still actively holds the occurrence), and per active row an
 * Edit that reschedules or re-sizes the occurrence through `useSaveOccurrence`'s PUT arm - the
 * route `OccurrencesAdminController::update()` had served all along with nothing sending an `id`.
 *
 * The add form lives in a right-hand drawer (the `ServicesScreen`/`SeatMapsScreen` pattern) opened
 * by "Add occurrence", with the submit pinned in the footer. Unlike the services drawer it STAYS
 * OPEN after a save, and unlike every other drawer it is a CREATE hopper, not an editor over a
 * selected row: an event's schedule is entered in runs (a weekly seminar is its whole season in one
 * sitting), so each successful add files a row, announces itself in a toast, clears the DATE and
 * keeps the times and capacity standing for the next date in the run. Clearing only the date is
 * also the double-add guard - an empty date disables the footer button, so a second press cannot
 * file the same occurrence twice. Close-on-save would buy nothing here (there is no selected-row
 * highlight to land back on) and would cost an open-pick-save cycle per date of the season.
 *
 * The edit drawer takes the opposite side of every one of those lifecycle calls, because it is
 * the thing the add drawer deliberately is not: an editor over one selected row, so the
 * `ServicesScreen` rule applies - a one-shot property sheet that CLOSES on a landed save (the
 * result reads in the table underneath) and carries a paired Cancel in its footer, where the word
 * promises exactly the undo it delivers since nothing lands before Save. Its patch carries ONLY
 * the fields whose values differ from the prefill (`handleEditSave` says why presence alone trips
 * the server's schedule guard), and the two 409 reasons the PUT can answer each get their own
 * inline `Notice` INSIDE the drawer, where the admin is looking - the backdrop covers the spot a
 * table-level notice like `cancelConflict`'s would land on: `referenced` means the date and time
 * are locked while bookings actively hold the occurrence; `capacity` means the new number is
 * below the seats already blocked, a distinct refusal `isReferencedConflict` never matches
 * (`isCapacityConflict` does).
 *
 * No two of this screen's overlays can ever stack: the add drawer, the edit drawer, and the
 * cancel confirm are each reached only from ground level - the table's row buttons and the button
 * below it - and whichever one is up covers that ground with its backdrop. The rule matters
 * because every `Modal` registers its Escape listener on the document with no stack awareness
 * (one keypress would close both members of any pair), so reach-only-from-the-table is what
 * stands in for `ServicesScreen`'s ignore-close-while-confirm-is-up guard here; keep it when
 * adding the next overlay, or import that guard along with the stacking.
 */
export function EventsScreen() {
	const { timezone } = bootConfig();
	const { addToast } = useToasts();
	const servicesQuery = useServices();

	const [ serviceId, setServiceId ] = useState( 0 );
	const [ addOpen, setAddOpen ] = useState( false );
	const [ addForm, setAddForm ] = useState< OccurrenceFormState >( blankAddForm() );
	// What the drawer opened with, or the state a successful add left behind - the reference the
	// discard prompt compares against before letting a dismissal throw typed input away.
	const [ addBaseline, setAddBaseline ] = useState< OccurrenceFormState >( blankAddForm() );
	const [ cancelTarget, setCancelTarget ] = useState< Occurrence | null >( null );
	const [ cancelConflict, setCancelConflict ] = useState< number | null >( null );
	// The edit drawer's target row doubles as its open flag, like `cancelTarget` does for the
	// confirm; the baseline is `formFromOccurrence`'s prefill - the dirty check's reference AND
	// the diff `handleEditSave` patches against.
	const [ editTarget, setEditTarget ] = useState< Occurrence | null >( null );
	const [ editForm, setEditForm ] = useState< OccurrenceFormState >( blankAddForm() );
	const [ editBaseline, setEditBaseline ] = useState< OccurrenceFormState >( blankAddForm() );
	// Which 409 reason the last save attempt was refused with - the inline Notice INSIDE the
	// drawer (see the class docblock for why not a table-level notice like `cancelConflict`).
	const [ editRefusal, setEditRefusal ] = useState< 'referenced' | 'capacity' | null >( null );

	const occurrencesQuery = useOccurrences( serviceId );
	const saveOccurrence = useSaveOccurrence();
	const cancelOccurrence = useCancelOccurrence();

	const selectedService = ( servicesQuery.data ?? [] ).find( ( service ) => service.id === serviceId ) ?? null;
	const needsCapacity = null !== selectedService && null === selectedService.seat_map_id;
	const hasEventService = ( servicesQuery.data ?? [] ).some( ( service ) => 'event' === service.type );

	function patchAddForm( patch: Partial< OccurrenceFormState > ): void {
		setAddForm( ( current ) => ( { ...current, ...patch } ) );
	}

	function openAdd(): void {
		setAddForm( blankAddForm() );
		setAddBaseline( blankAddForm() );
		setAddOpen( true );
	}

	/**
	 * Every user-initiated way out of the drawer - Escape, backdrop, the X - funnels through here.
	 * A drawer dismisses on accidents the old always-on-screen form could not have, so a picked
	 * date is guarded by a prompt rather than discarded silently. `window.confirm` deliberately
	 * (the `ServicesScreen` rationale): synchronous, and no Escape listener of its own to re-enter
	 * the overlay stacking problem with.
	 */
	function requestCloseAdd(): void {
		if ( isFormDirty( addForm, addBaseline ) && ! window.confirm( __( 'Discard this unsaved occurrence?', 'reservant' ) ) ) {
			return;
		}
		setAddOpen( false );
	}

	function handleAdd(): void {
		if ( 0 === serviceId ) {
			return;
		}
		const startUtc = siteToUtc( addForm.date, addForm.startTime, timezone );
		const endUtc = siteToUtc( addForm.date, addForm.endTime, timezone );

		saveOccurrence.mutate(
			{
				service_id: serviceId,
				start_utc: startUtc,
				end_utc: endUtc,
				capacity: needsCapacity ? parseInt( addForm.capacity, 10 ) || 0 : undefined,
			},
			{
				onSuccess: () => {
					addToast( __( 'Occurrence added.', 'reservant' ) );
					// The drawer stays open for the next date of the run (see the class docblock):
					// only the date is cleared, and the baseline moves with the form so closing
					// right after a landed add never prompts about work that is already filed.
					const next = { ...addForm, date: '' };
					setAddForm( next );
					setAddBaseline( next );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function patchEditForm( patch: Partial< OccurrenceFormState > ): void {
		setEditForm( ( current ) => ( { ...current, ...patch } ) );
	}

	function openEdit( occurrence: Occurrence ): void {
		const prefill = formFromOccurrence( occurrence, timezone );
		setEditForm( prefill );
		setEditBaseline( prefill );
		setEditRefusal( null );
		setEditTarget( occurrence );
	}

	/**
	 * The edit drawer's every user-initiated way out - Escape, backdrop, the X, the footer Cancel.
	 * Same prompt-before-discard as `requestCloseAdd`, same `window.confirm` rationale.
	 */
	function requestCloseEdit(): void {
		if ( isFormDirty( editForm, editBaseline ) && ! window.confirm( __( 'Discard unsaved changes to this occurrence?', 'reservant' ) ) ) {
			return;
		}
		setEditTarget( null );
	}

	function handleEditSave(): void {
		if ( null === editTarget ) {
			return;
		}
		// Only what the admin actually touched goes on the wire - a correctness rule, not thrift:
		// the server counts a PRESENT `start_utc`/`end_utc` as touching the schedule even when the
		// value is identical (`sanitizePatch` keeps any param sent; `checkGuards` keys on the
		// key's presence), so always sending both would turn a bare capacity bump on a booked
		// occurrence into a 409 `referenced` - refusing exactly the edit the schedule-only guard
		// was shaped to allow. The date feeds both instants, so changing it touches both.
		const startTouched = editForm.date !== editBaseline.date || editForm.startTime !== editBaseline.startTime;
		const endTouched = editForm.date !== editBaseline.date || editForm.endTime !== editBaseline.endTime;
		const capacityTouched = needsCapacity && editForm.capacity !== editBaseline.capacity;

		saveOccurrence.mutate(
			{
				id: editTarget.id,
				start_utc: startTouched ? siteToUtc( editForm.date, editForm.startTime, timezone ) : undefined,
				end_utc: endTouched ? siteToUtc( editForm.date, editForm.endTime, timezone ) : undefined,
				capacity: capacityTouched ? parseInt( editForm.capacity, 10 ) || 0 : undefined,
			},
			{
				onSuccess: () => {
					addToast( __( 'Occurrence updated.', 'reservant' ) );
					// Close on success - the `ServicesScreen` rule for a one-shot property sheet:
					// the saved result reads in the table this drawer covers.
					setEditTarget( null );
				},
				onError: ( error ) => {
					if ( isReferencedConflict( error ) ) {
						setEditRefusal( 'referenced' );
						return;
					}
					if ( isCapacityConflict( error ) ) {
						setEditRefusal( 'capacity' );
						return;
					}
					addToast( errorMessage( error ), 'error' );
				},
			}
		);
	}

	function handleConfirmCancel(): void {
		if ( null === cancelTarget ) {
			return;
		}
		const target = cancelTarget;
		setCancelTarget( null );
		cancelOccurrence.mutate( target.id, {
			onSuccess: () => addToast( __( 'Occurrence cancelled.', 'reservant' ) ),
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					setCancelConflict( target.id );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	const canAdd = 0 !== serviceId && '' !== addForm.date.trim() && ( ! needsCapacity || '' !== addForm.capacity.trim() );
	const canSaveEdit = '' !== editForm.date.trim() && ( ! needsCapacity || '' !== editForm.capacity.trim() );

	return (
		<div className="rv-stack">
			{ servicesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load services.', 'reservant' ) }
				</Notice>
			) }

			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Event', 'reservant' ) }
				value={ String( serviceId ) }
				options={ eventServiceOptions( servicesQuery.data ?? [] ) }
				onChange={ ( value ) => setServiceId( Number( value ) ) }
			/>

			{ 0 === serviceId && ! servicesQuery.isLoading && (
				<div className="rv-panel rv-empty">
					<p className="rv-empty__title">{ __( 'Pick an event', 'reservant' ) }</p>
					<p>
						{ hasEventService
							? __( 'Its scheduled dates, and how full each one is, appear here.', 'reservant' )
							: __( 'There are no event services yet. Create one under Services first.', 'reservant' ) }
					</p>
				</div>
			) }

			{ 0 !== serviceId && (
				<>
					{ occurrencesQuery.isError && (
						<Notice status="error" isDismissible={ false }>
							{ __( 'Could not load occurrences.', 'reservant' ) }
						</Notice>
					) }
					{ occurrencesQuery.isLoading && <Spinner /> }

					{ cancelConflict !== null && (
						<Notice status="warning" isDismissible={ false } onRemove={ () => setCancelConflict( null ) }>
							{ __( 'This occurrence still has active bookings and cannot be cancelled.', 'reservant' ) }
						</Notice>
					) }

					<OccurrencesTable
						occurrences={ occurrencesQuery.data ?? [] }
						timezone={ timezone }
						onEdit={ openEdit }
						onCancel={ ( occurrence ) => setCancelTarget( occurrence ) }
					/>

					<Button variant="primary" onClick={ openAdd }>
						{ __( 'Add occurrence', 'reservant' ) }
					</Button>

					{ addOpen && (
						<Modal
							title={ __( 'Add an occurrence', 'reservant' ) }
							onRequestClose={ requestCloseAdd }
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
							<p className="rv-faint">{ `${ __( 'Times are entered in', 'reservant' ) } ${ timezone }` }</p>
							<div className="rv-grid">
								<DateField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'Date', 'reservant' ) }
									value={ addForm.date }
									onChange={ ( value ) => patchAddForm( { date: value } ) }
								/>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'Start time', 'reservant' ) }
									value={ addForm.startTime }
									onChange={ ( value ) => patchAddForm( { startTime: value } ) }
								/>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'End time', 'reservant' ) }
									value={ addForm.endTime }
									onChange={ ( value ) => patchAddForm( { endTime: value } ) }
								/>
								{ needsCapacity && (
									<TextControl
										__next40pxDefaultSize
										__nextHasNoMarginBottom
										type="number"
										min={ 1 }
										label={ __( 'Capacity', 'reservant' ) }
										help={
											null === selectedService
												? undefined
												: __( 'How many people can book this date.', 'reservant' )
										}
										value={ addForm.capacity }
										onChange={ ( value ) => patchAddForm( { capacity: value } ) }
									/>
								) }
							</div>
							{ /* A seat-mapped event gets NO capacity box: the server derives capacity
							     from the grid and a client-sent value is overridden on POST
							     (`OccurrencesAdminController`) - offering the field would promise an
							     input the server is committed to ignoring. */ }
							{ ! needsCapacity && null !== selectedService && (
								<p className="rv-faint">{ __( 'Capacity is derived from this event\'s seat map.', 'reservant' ) }</p>
							) }
						</Modal>
					) }

					{ null !== editTarget && (
						<Modal
							title={ __( 'Edit occurrence', 'reservant' ) }
							onRequestClose={ requestCloseEdit }
							variant="drawer"
							// Save AND a paired Cancel - the `ServicesScreen` footer, not the add
							// drawer's lone submit: nothing lands here before Save, so Cancel promises
							// exactly the undo it delivers.
							footer={
								<>
									<Button
										variant="primary"
										disabled={ ! canSaveEdit }
										isBusy={ saveOccurrence.isPending }
										onClick={ handleEditSave }
									>
										{ __( 'Save changes', 'reservant' ) }
									</Button>
									<Button variant="tertiary" onClick={ requestCloseEdit }>
										{ __( 'Cancel', 'reservant' ) }
									</Button>
								</>
							}
						>
							{ null !== editRefusal && (
								<Notice status="warning" isDismissible={ false }>
									{ 'referenced' === editRefusal
										? __( 'The date and time cannot be changed while this occurrence has active bookings.', 'reservant' )
										: __( 'Capacity cannot drop below what is already booked.', 'reservant' ) }
								</Notice>
							) }
							<p className="rv-faint">{ `${ __( 'Times are entered in', 'reservant' ) } ${ timezone }` }</p>
							<div className="rv-grid">
								<DateField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'Date', 'reservant' ) }
									value={ editForm.date }
									onChange={ ( value ) => patchEditForm( { date: value } ) }
								/>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'Start time', 'reservant' ) }
									value={ editForm.startTime }
									onChange={ ( value ) => patchEditForm( { startTime: value } ) }
								/>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'End time', 'reservant' ) }
									value={ editForm.endTime }
									onChange={ ( value ) => patchEditForm( { endTime: value } ) }
								/>
								{ needsCapacity && (
									<TextControl
										__next40pxDefaultSize
										__nextHasNoMarginBottom
										type="number"
										min={ 1 }
										label={ __( 'Capacity', 'reservant' ) }
										help={ __( 'How many people can book this date.', 'reservant' ) }
										value={ editForm.capacity }
										onChange={ ( value ) => patchEditForm( { capacity: value } ) }
									/>
								) }
							</div>
							{ /* Same rule as the add drawer: a seat-mapped event gets NO capacity box - but
							     sharper here, because on PUT the server does not quietly override a sent
							     value the way POST does, it refuses the WHOLE patch with a 400
							     (`OccurrencesAdminController::update()`), so omitting the field is the
							     difference between saving and not. */ }
							{ ! needsCapacity && null !== selectedService && (
								<p className="rv-faint">{ __( 'Capacity is derived from this event\'s seat map.', 'reservant' ) }</p>
							) }
						</Modal>
					) }
				</>
			) }

			{ null !== cancelTarget && (
				<Modal title={ __( 'Cancel this occurrence?', 'reservant' ) } onRequestClose={ () => setCancelTarget( null ) }>
					<p>{ __( 'Any existing bookings will remain, but no new ones can be made against it.', 'reservant' ) }</p>
					<Button variant="primary" isDestructive isBusy={ cancelOccurrence.isPending } onClick={ handleConfirmCancel }>
						{ __( 'Cancel occurrence', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setCancelTarget( null ) }>
						{ __( 'Keep it', 'reservant' ) }
					</Button>
				</Modal>
			) }
		</div>
	);
}

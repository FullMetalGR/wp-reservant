import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Notice, Spinner } from '../components/ui';
import { bootConfig } from '../boot';
import { formatWhen } from '../format';
import { useCancelOccurrence, useOccurrences, useSaveOccurrence, useServices } from '../api/queries';
import type { Occurrence, Service } from '../api/types';
import { AddOccurrenceDrawer } from './events/AddOccurrenceDrawer';
import { CancelOccurrenceModal } from './events/CancelOccurrenceModal';
import { EditOccurrenceDrawer } from './events/EditOccurrenceDrawer';
import { EventPicker } from './events/EventPicker';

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

interface OccurrencesSectionProps {
	query: UseQueryResult< Occurrence[], Error >;
	timezone: string;
	/** The id the cancel flow's 409 `referenced` refusal landed on, or null while there is none. */
	cancelConflict: number | null;
	onDismissConflict: () => void;
	onEdit: ( occurrence: Occurrence ) => void;
	onCancel: ( occurrence: Occurrence ) => void;
}

/**
 * The table and its table-level chrome, in the order the screen has always shown them: load
 * failure, load spinner, the cancel flow's 409 `referenced` notice, then the rows (or the
 * nothing-scheduled empty state). The conflict notice sits at table level on purpose - the
 * cancel confirm has closed by the time the refusal arrives (`CancelOccurrenceModal`), so there
 * is no backdrop over this spot and it is exactly where the admin is looking.
 */
function OccurrencesSection( { query, timezone, cancelConflict, onDismissConflict, onEdit, onCancel }: OccurrencesSectionProps ) {
	return (
		<>
			{ query.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load occurrences.', 'reservant' ) }
				</Notice>
			) }
			{ query.isLoading && <Spinner /> }

			{ cancelConflict !== null && (
				<Notice status="warning" isDismissible={ false } onRemove={ onDismissConflict }>
					{ __( 'This occurrence still has active bookings and cannot be cancelled.', 'reservant' ) }
				</Notice>
			) }

			<OccurrencesTable occurrences={ query.data ?? [] } timezone={ timezone } onEdit={ onEdit } onCancel={ onCancel } />
		</>
	);
}

/**
 * How the selected event sizes its occurrences: a plain-capacity event takes the typed number
 * (`needsCapacity` - the form's capacity box and the wire's `capacity` param both key on it),
 * while a seat-mapped event derives capacity from its grid and gets a note in the box's place
 * (`showSeatMapNote` - `OccurrenceFormFields` carries the POST/PUT reasoning for why the box
 * must disappear entirely). Both false until the catalog has loaded the selected event.
 */
function capacityMode( services: Service[], serviceId: number ): { needsCapacity: boolean; showSeatMapNote: boolean } {
	const selected = services.find( ( service ) => service.id === serviceId ) ?? null;
	return {
		needsCapacity: null !== selected && null === selected.seat_map_id,
		showSeatMapNote: null !== selected && null !== selected.seat_map_id,
	};
}

/**
 * The events (occurrences) screen (Task 16 brief): an event-service select (`EventPicker`), the
 * occurrence table (booked/capacity, status), an add drawer opened by "Add occurrence", per
 * active row an Edit opening an edit drawer, and a guarded cancel behind a confirm `Modal`
 * (`CancelOccurrenceModal` - never `window.confirm`, a soft cancel that answers 409 `referenced`
 * while any booking still actively holds the occurrence, surfaced in the table-level
 * `cancelConflict` notice this screen keeps).
 *
 * All four blocks live in `./events/`, and the two drawers take opposite sides of every
 * lifecycle call - the add drawer (`AddOccurrenceDrawer`) is a create hopper that stays open
 * across a run of saves, the edit drawer (`EditOccurrenceDrawer`) a one-shot property sheet over
 * one selected row; each carries its own reasoning, and they share exactly one thing, the form
 * BODY (`OccurrenceFormFields`), never the shell. This screen keeps what they need in common:
 * which event is selected, whether that event takes a typed capacity or derives it from a seat
 * map (`needsCapacity`/`showSeatMapNote`), and the mutations (the comments on them below say why
 * they live here). Each overlay is mounted only while it is up, so mounting is what resets its
 * state - there is no open-and-reset handler in this screen.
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
	const servicesQuery = useServices();

	const [ serviceId, setServiceId ] = useState( 0 );
	const [ addOpen, setAddOpen ] = useState( false );
	const [ cancelTarget, setCancelTarget ] = useState< Occurrence | null >( null );
	const [ cancelConflict, setCancelConflict ] = useState< number | null >( null );
	// The edit drawer's target row doubles as its open flag, like `cancelTarget` does for the
	// confirm; everything else each overlay needs lives in the overlay itself.
	const [ editTarget, setEditTarget ] = useState< Occurrence | null >( null );

	const occurrencesQuery = useOccurrences( serviceId );
	// One save pipe for both drawers (the `BookingDrawer` pattern of lending parent-owned
	// mutations to an overlay): `isPending` is per-hook-instance, so drawer-owned copies would
	// each stop reading as busy the moment a save outlived its own drawer - owned here, whichever
	// footer is up renders the truth.
	const saveOccurrence = useSaveOccurrence();
	// Owned here rather than in the confirm modal for a harder reason than the drawers': the
	// modal closes the moment the admin confirms, and per-mutate callbacks die with their owner's
	// unmount - the cancelled toast and the 409 `referenced` notice must land AFTER the modal is
	// gone, so the hook instance they ride on has to sit in this screen.
	const cancelOccurrence = useCancelOccurrence();

	const services = servicesQuery.data ?? [];
	const { needsCapacity, showSeatMapNote } = capacityMode( services, serviceId );

	const picker = (
		<EventPicker
			services={ services }
			isLoading={ servicesQuery.isLoading }
			isError={ servicesQuery.isError }
			serviceId={ serviceId }
			onChange={ setServiceId }
		/>
	);

	// No event picked yet: the screen is just the picker and its own empty state. Nothing below
	// can exist - the table needs an event, and every overlay is reached only from the table.
	if ( 0 === serviceId ) {
		return <div className="rv-stack">{ picker }</div>;
	}

	return (
		<div className="rv-stack">
			{ picker }

			<OccurrencesSection
				query={ occurrencesQuery }
				timezone={ timezone }
				cancelConflict={ cancelConflict }
				onDismissConflict={ () => setCancelConflict( null ) }
				onEdit={ ( occurrence ) => setEditTarget( occurrence ) }
				onCancel={ ( occurrence ) => setCancelTarget( occurrence ) }
			/>

			<Button variant="primary" onClick={ () => setAddOpen( true ) }>
				{ __( 'Add occurrence', 'reservant' ) }
			</Button>

			{ addOpen && (
				<AddOccurrenceDrawer
					serviceId={ serviceId }
					needsCapacity={ needsCapacity }
					showSeatMapNote={ showSeatMapNote }
					timezone={ timezone }
					saveOccurrence={ saveOccurrence }
					onClose={ () => setAddOpen( false ) }
				/>
			) }

			{ null !== editTarget && (
				<EditOccurrenceDrawer
					// Keyed on the row so a different target could never inherit this one's
					// mounted prefill - today unreachable (overlays are reached only from
					// ground level, see the class docblock), but the drawer's
					// mount-owns-prefill contract should not hang on that staying true.
					key={ editTarget.id }
					occurrence={ editTarget }
					needsCapacity={ needsCapacity }
					showSeatMapNote={ showSeatMapNote }
					timezone={ timezone }
					saveOccurrence={ saveOccurrence }
					onClose={ () => setEditTarget( null ) }
				/>
			) }

			{ null !== cancelTarget && (
				<CancelOccurrenceModal
					occurrence={ cancelTarget }
					cancelOccurrence={ cancelOccurrence }
					onClose={ () => setCancelTarget( null ) }
					onConflict={ setCancelConflict }
				/>
			) }
		</div>
	);
}

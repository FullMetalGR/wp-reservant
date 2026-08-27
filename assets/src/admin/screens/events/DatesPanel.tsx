import { useEffect, useRef, useState } from '@wordpress/element';
import type { UseMutationResult } from '@tanstack/react-query';
import { __, _n, sprintf } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { Button, Notice, SegmentedControl } from '../../components/ui';
import { errorMessage, parseUtc } from '../../../shared';
import type { OccurrenceBatchInput, OccurrenceSaveInput } from '../../api/queries';
import type { Occurrence, Service } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { DateListField } from './DateListField';
import { DatesList } from './DatesList';
import type { PendingRow } from './DatesList';
import { OccurrenceFormFields, blankAddForm } from './OccurrenceFormFields';
import type { OccurrenceFormState } from './OccurrenceFormFields';
import { RepeatFields } from './RepeatFields';
import { MAX_RUN, blankRule, normalizeDates } from './occurrenceRule';
import type { RepeatRule } from './occurrenceRule';
import { useRunPreview } from './useRunPreview';
import type { AddMode } from './useRunPreview';
import { wireEntry } from './wire';
import type { WireEntry } from './wire';

interface DatesPanelProps {
	service: Service;
	occurrences: Occurrence[];
	timezone: string;
	needsCapacity: boolean;
	showSeatMapNote: boolean;
	onEdit: ( occurrence: Occurrence ) => void;
	onCancel: ( occurrence: Occurrence ) => void;
	/** The page's save pipe, shared with the edit dialog - `EventDetailPage` says why it owns it. */
	saveOccurrence: UseMutationResult< Occurrence, Error, OccurrenceSaveInput >;
	createOccurrences: UseMutationResult< Occurrence[], Error, OccurrenceBatchInput >;
}

/**
 * The dates panel: the list, and the run composer that used to be `AddOccurrenceDrawer`. The
 * drawer's shell went - merged pending rows make a scrim over the table impossible, since a scrim
 * over one list is the opposite of one list - but its three modes, their fields, the clash
 * flagging and the unticked-by-default duplicates all survive.
 *
 * The dates a mode produces are pencilled into `DatesList` as pending rows rather than previewed
 * in a list of their own, which removes the second answer to "what dates does this event have"
 * instead of labelling it. A run can land off the fold - pending January rows sort below thirty
 * upcoming ones - so two things pay for the merge, both part of the decision: the list scrolls to
 * the first pending row when a run generates, and the panel header carries a count that jumps
 * there.
 *
 * Filing leaves NOTHING behind: no rule is stored anywhere, so after a run lands the composer
 * resets and the filed rows in the list are the whole record.
 */
export function DatesPanel( {
	service,
	occurrences,
	timezone,
	needsCapacity,
	showSeatMapNote,
	onEdit,
	onCancel,
	saveOccurrence,
	createOccurrences,
}: DatesPanelProps ) {
	const { addToast } = useToasts();
	const { startOfWeek } = bootConfig();

	// The composer starts OPEN while the event has no active date to its name - a brand new
	// event lands here straight from "Create event and add dates", and filing a season is the
	// obvious next act (the map's ticket 05 ruling), so the wizard is already on screen rather
	// than one more click deep. Initial state only: once dates exist, or the owner discards, the
	// button rules.
	const [ composerOpen, setComposerOpen ] = useState(
		() => ! occurrences.some( ( occurrence ) => 'active' === occurrence.status )
	);
	const [ mode, setMode ] = useState< AddMode >( 'single' );
	const [ form, setForm ] = useState< OccurrenceFormState >( blankAddForm() );
	const [ rule, setRule ] = useState< RepeatRule >( blankRule() );
	const [ picked, setPicked ] = useState< string[] >( [] );
	const [ pendingDate, setPendingDate ] = useState( '' );

	const run = useRunPreview( { mode, form, rule, picked, existing: occurrences, timezone, weekStartsOn: startOfWeek } );
	const capacityReady = ! needsCapacity || '' !== form.capacity.trim();

	// The pencilled rows: every date the current mode means, with its tick and its clash flag.
	// A date whose times are still half-typed has no instant yet and stays out of the list.
	const pending: PendingRow[] = ! composerOpen
		? []
		: run.dates.flatMap( ( date ) => {
			const entry = wireEntry( date, form, timezone );
			if ( null === entry ) {
				return [];
			}
			return [ {
				date,
				start_utc: entry.start_utc,
				end_utc: entry.end_utc,
				checked: run.isChecked( date ),
				clash: run.clashes.has( date ),
				removable: 'dates' === mode,
			} ];
		} );

	// The merge's first cost: a generated run can land entirely off the fold. Scroll to its first
	// pending row whenever the set of dates changes shape. Guarded call - jsdom has no
	// `scrollIntoView`, and a browser that lost it should degrade to "no scroll", not a crash.
	const firstPendingRef = useRef< HTMLTableRowElement >( null );
	const pendingKey = run.dates.join( ',' );
	useEffect( () => {
		if ( '' !== pendingKey && 'single' !== mode ) {
			firstPendingRef.current?.scrollIntoView?.( { block: 'nearest' } );
		}
	}, [ pendingKey, mode ] );

	function jumpToPending(): void {
		firstPendingRef.current?.scrollIntoView?.( { block: 'nearest' } );
	}

	function patchForm( patch: Partial< OccurrenceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...patch } ) );
	}

	/** Back to a blank composer - after a run files, and on Discard. The times and capacity stand, hopper-style; everything generated is forgotten. */
	function resetComposer(): void {
		setForm( ( current ) => ( { ...current, date: '' } ) );
		setRule( blankRule() );
		setPicked( [] );
		setPendingDate( '' );
		run.clearTicks();
	}

	function handleAddSingle(): void {
		const entry = wireEntry( form.date, form, timezone );
		if ( null === entry ) {
			return;
		}
		saveOccurrence.mutate(
			{
				service_id: service.id,
				...entry,
				capacity: needsCapacity ? parseInt( form.capacity, 10 ) || 0 : undefined,
			},
			{
				onSuccess: () => {
					addToast( __( 'Occurrence added.', 'reservant' ) );
					// The hopper holds its ground: only the date clears, and the empty date
					// disables the button so a second press cannot file the same date twice.
					setForm( ( current ) => ( { ...current, date: '' } ) );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function handleAddRun(): void {
		const entries = run.chosen
			.map( ( date ) => wireEntry( date, form, timezone ) )
			.filter( ( entry ): entry is WireEntry => null !== entry );
		if ( 0 === entries.length ) {
			return;
		}
		createOccurrences.mutate(
			{
				service_id: service.id,
				capacity: needsCapacity ? parseInt( form.capacity, 10 ) || 0 : undefined,
				occurrences: entries,
			},
			{
				onSuccess: ( created ) => {
					addToast(
						sprintf(
							/* translators: %d: how many occurrences were added. */
							_n( '%d occurrence added.', '%d occurrences added.', created.length, 'reservant' ),
							created.length
						)
					);
					resetComposer();
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	const canAddSingle = '' !== form.date.trim() && capacityReady;
	const canAddRun = 0 < run.chosen.length && capacityReady;

	// The head's summary counts what still STANDS - cancelled occurrences are excluded from both
	// numbers, matching the catalog row's `occurrences_total`/`occurrences_upcoming`, and it is
	// a count rather than a cadence because no repeat rule is ever stored. Derived from the
	// loaded rows, not the service row's summary fields: filing a run invalidates `occurrences`
	// but not `services`, so the row's numbers go stale the moment this panel files anything.
	const stands = occurrences.filter( ( occurrence ) => 'active' === occurrence.status );
	const upcomingCount = stands.filter( ( occurrence ) => parseUtc( occurrence.start_utc ).getTime() >= Date.now() ).length;

	// One card for the head, the composer and the table: `.rv-panel` and `.rv-tablewrap` paint
	// the same border and surface, so both classes on one element keeps the table flush inside
	// the panel instead of a second card floating in the first.
	return (
		<section className="rv-panel rv-tablewrap">
			<div className="rv-panel__head">
				<h3 className="rv-panel__title">{ __( 'Dates', 'reservant' ) }</h3>
				<span className="rv-panel__meta">
					{ sprintf(
						/* translators: 1: dates filed and not cancelled, 2: how many of them lie ahead. */
						__( '%1$d filed, %2$d upcoming', 'reservant' ),
						stands.length,
						upcomingCount
					) }
				</span>
				{ composerOpen && 'single' !== mode && 0 < pending.length && (
					<Button variant="link" onClick={ jumpToPending }>
						{ sprintf(
							/* translators: %d: dates the composer has generated but not yet filed. */
							_n( '%d date pencilled in below', '%d dates pencilled in below', pending.length, 'reservant' ),
							pending.length
						) }
					</Button>
				) }
				{ ! composerOpen && (
					<Button variant="primary" onClick={ () => setComposerOpen( true ) }>
						{ __( 'Add dates', 'reservant' ) }
					</Button>
				) }
			</div>

			{ composerOpen && (
				<div className="rv-panel__body rv-stack">
					<SegmentedControl< AddMode >
						label={ __( 'How often', 'reservant' ) }
						value={ mode }
						options={ [
							{ label: __( 'One date', 'reservant' ), value: 'single' },
							{ label: __( 'Repeating', 'reservant' ), value: 'repeat' },
							{ label: __( 'Chosen dates', 'reservant' ), value: 'dates' },
						] }
						onChange={ setMode }
					/>

					<OccurrenceFormFields
						form={ form }
						onPatch={ patchForm }
						needsCapacity={ needsCapacity }
						showSeatMapNote={ showSeatMapNote }
						timezone={ timezone }
						showDate={ 'dates' !== mode }
						dateLabel={ 'repeat' === mode ? __( 'Starting on', 'reservant' ) : undefined }
						capacityHelp={
							'single' === mode ? undefined : __( 'How many people can book each date of this run.', 'reservant' )
						}
					/>

					{ 'repeat' === mode && (
						<RepeatFields
							rule={ rule }
							onPatch={ ( patch ) => setRule( ( current ) => ( { ...current, ...patch } ) ) }
							weekStartsOn={ startOfWeek }
						/>
					) }

					{ 'dates' === mode && (
						<DateListField
							value={ pendingDate }
							onChange={ setPendingDate }
							onAdd={ () => {
								setPicked( ( current ) => normalizeDates( [ ...current, pendingDate ] ) );
								setPendingDate( '' );
							} }
							canAdd={ '' !== pendingDate.trim() && ! picked.includes( pendingDate ) }
						/>
					) }

					{ run.truncated && (
						<Notice status="warning" isDismissible={ false }>
							{ sprintf(
								/* translators: %d: the most dates one run may add. */
								__( 'This repeat runs past %d dates. Only the first are shown - add the rest as a second run starting after the last one here.', 'reservant' ),
								MAX_RUN
							) }
						</Notice>
					) }

					{ 'single' !== mode && 0 < run.clashes.size && (
						<p className="rv-faint">
							{ __( 'Dates this event already runs on are unticked. Tick one to add a second sitting at the same time.', 'reservant' ) }
						</p>
					) }

					<div className="rv-row">
						{ 'single' === mode ? (
							<Button variant="primary" disabled={ ! canAddSingle } isBusy={ saveOccurrence.isPending } onClick={ handleAddSingle }>
								{ __( 'Add occurrence', 'reservant' ) }
							</Button>
						) : (
							<Button variant="primary" disabled={ ! canAddRun } isBusy={ createOccurrences.isPending } onClick={ handleAddRun }>
								{ sprintf(
									/* translators: %d: how many occurrences the button will add. */
									_n( 'Add %d occurrence', 'Add %d occurrences', run.chosen.length, 'reservant' ),
									run.chosen.length
								) }
							</Button>
						) }
						<Button
							variant="tertiary"
							onClick={ () => {
								resetComposer();
								setComposerOpen( false );
							} }
						>
							{ __( 'Discard', 'reservant' ) }
						</Button>
					</div>
				</div>
			) }

			<DatesList
				occurrences={ occurrences }
				timezone={ timezone }
				onEdit={ onEdit }
				onCancel={ onCancel }
				pending={ pending }
				onTogglePending={ run.setTick }
				onRemovePending={ ( date ) => setPicked( ( current ) => current.filter( ( each ) => each !== date ) ) }
				firstPendingRef={ firstPendingRef }
			/>
		</section>
	);
}

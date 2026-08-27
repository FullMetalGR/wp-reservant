import { __ } from '@wordpress/i18n';
import { format } from 'date-fns';
import { DateField, TextControl, TimeField } from '../../components/ui';
import type { Occurrence } from '../../api/types';
import { utcToSite } from '../../../shared';

/**
 * One shape for the composer's and the edit dialog's forms - they differ in lifecycle (see each
 * one's docblock), never in fields.
 */
export interface OccurrenceFormState {
	date: string;
	startTime: string;
	endTime: string;
	capacity: string;
}

export function blankAddForm(): OccurrenceFormState {
	return { date: '', startTime: '09:00', endTime: '10:00', capacity: '10' };
}

/** Field-by-field like `ServicesScreen`'s `isDirty` - every field is a string, so `!==` is exact. */
export function isFormDirty( form: OccurrenceFormState, baseline: OccurrenceFormState ): boolean {
	return ( Object.keys( baseline ) as ( keyof OccurrenceFormState )[] ).some( ( key ) => form[ key ] !== baseline[ key ] );
}

/**
 * Prefill for the edit dialog: the wire's `*_utc` instants converted into the SITE's wall clock
 * (`utcToSite` - the same conversion `formatWhen` renders through) and spelled as the machine
 * `yyyy-MM-dd`/`HH:mm` that `DateField`/`TimeField` store. Deliberately NOT
 * `formatDay`/`formatClock`: those spell the site's DISPLAY formats (Settings > General), which
 * the fields only wear on their faces - storing one would break the round trip on any site whose
 * display formats differ from the machine shapes. One date field means one site day, same as the
 * add form; an occurrence whose end crosses site midnight keeps its true end for as long as the
 * end fields stay untouched, because an untouched field never goes on the wire
 * (`touchedFieldsPatch`).
 */
export function formFromOccurrence( occurrence: Occurrence, timezone: string ): OccurrenceFormState {
	const start = utcToSite( occurrence.start_utc, timezone );
	const end = utcToSite( occurrence.end_utc, timezone );
	return {
		date: format( start, 'yyyy-MM-dd' ),
		startTime: format( start, 'HH:mm' ),
		endTime: format( end, 'HH:mm' ),
		capacity: String( occurrence.capacity ),
	};
}

interface OccurrenceFormFieldsProps {
	form: OccurrenceFormState;
	onPatch: ( patch: Partial< OccurrenceFormState > ) => void;
	/** False for a seat-mapped event - the capacity box disappears entirely (the note below says why). */
	needsCapacity: boolean;
	/** True when the selected event is seat-mapped: the derived-capacity note renders in the box's place. */
	showSeatMapNote: boolean;
	timezone: string;
	/**
	 * False only in the composer's hand-picked run mode, where the dates come from a list and a
	 * lone date box beside it would be a second, contradicting answer to the same question.
	 */
	showDate?: boolean;
	/** The composer's repeat mode calls this field the FIRST date of a run, not "the date". */
	dateLabel?: string;
	/**
	 * One capacity covers a whole run, so the run modes say so. Left to the default, the note
	 * reads "this date", which is true of one occurrence and misleading about forty.
	 */
	capacityHelp?: string;
}

/**
 * The form BODY the composer and the edit dialog both render: date + start + end + optional
 * capacity, headed by the timezone the times are read in. Shared at the body and NO further -
 * the two deliberately differ in shell (an in-page panel whose single mode is a hopper, and a
 * one-shot property sheet, see their docblocks).
 *
 * The fields differ in exactly one place, and only within the composer: its repeat mode re-labels
 * the date box as the first date of a run, and its hand-picked mode hides it, because there the
 * dates come from a list. Both are one field's caption, not a second form - the times and the
 * capacity a run shares are the same boxes, spelled the same way, feeding the same conversion.
 */
export function OccurrenceFormFields( {
	form,
	onPatch,
	needsCapacity,
	showSeatMapNote,
	timezone,
	showDate = true,
	dateLabel,
	capacityHelp,
}: OccurrenceFormFieldsProps ) {
	return (
		<>
			<p className="rv-faint">{ `${ __( 'Times are entered in', 'reservant' ) } ${ timezone }` }</p>
			<div className="rv-grid">
				{ showDate && (
					<DateField
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ dateLabel ?? __( 'Date', 'reservant' ) }
						value={ form.date }
						onChange={ ( value ) => onPatch( { date: value } ) }
					/>
				) }
				<TimeField
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Start time', 'reservant' ) }
					value={ form.startTime }
					onChange={ ( value ) => onPatch( { startTime: value } ) }
				/>
				<TimeField
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'End time', 'reservant' ) }
					value={ form.endTime }
					onChange={ ( value ) => onPatch( { endTime: value } ) }
				/>
				{ needsCapacity && (
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 1 }
						label={ __( 'Capacity', 'reservant' ) }
						help={ capacityHelp ?? __( 'How many people can book this date.', 'reservant' ) }
						value={ form.capacity }
						onChange={ ( value ) => onPatch( { capacity: value } ) }
					/>
				) }
			</div>
			{ /* A seat-mapped event gets NO capacity box: the server derives capacity from the
			     grid. On POST a client-sent value is quietly overridden (`OccurrencesAdminController`),
			     so the box would promise an input the server is committed to ignoring - and on PUT it
			     is not even overridden: the WHOLE patch is refused with a 400
			     (`OccurrencesAdminController::update()`), so for the edit dialog omitting the field is
			     the difference between saving and not. */ }
			{ showSeatMapNote && (
				<p className="rv-faint">{ __( 'Capacity is derived from this event\'s seat map.', 'reservant' ) }</p>
			) }
		</>
	);
}

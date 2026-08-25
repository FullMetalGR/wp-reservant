import { __ } from '@wordpress/i18n';
import { format } from 'date-fns';
import { DateField, TextControl, TimeField } from '../../components/ui';
import type { Occurrence } from '../../api/types';
import { utcToSite } from '../../../shared';

/**
 * One shape for both drawers' forms - they differ in lifecycle (see each drawer's docblock),
 * never in fields.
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
 * Prefill for the edit drawer: the wire's `*_utc` instants converted into the SITE's wall clock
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
}

/**
 * The form BODY both drawers render: date + start + end + optional capacity, headed by the
 * timezone the times are read in. Shared at the body and NO further - the two drawers
 * deliberately differ in shell (footer and lifecycle: the add hopper vs the one-shot property
 * sheet, see their docblocks), never in fields.
 */
export function OccurrenceFormFields( { form, onPatch, needsCapacity, showSeatMapNote, timezone }: OccurrenceFormFieldsProps ) {
	return (
		<>
			<p className="rv-faint">{ `${ __( 'Times are entered in', 'reservant' ) } ${ timezone }` }</p>
			<div className="rv-grid">
				<DateField
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Date', 'reservant' ) }
					value={ form.date }
					onChange={ ( value ) => onPatch( { date: value } ) }
				/>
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
						help={ __( 'How many people can book this date.', 'reservant' ) }
						value={ form.capacity }
						onChange={ ( value ) => onPatch( { capacity: value } ) }
					/>
				) }
			</div>
			{ /* A seat-mapped event gets NO capacity box: the server derives capacity from the
			     grid. On POST a client-sent value is quietly overridden (`OccurrencesAdminController`),
			     so the box would promise an input the server is committed to ignoring - and on PUT it
			     is not even overridden: the WHOLE patch is refused with a 400
			     (`OccurrencesAdminController::update()`), so for the edit drawer omitting the field is
			     the difference between saving and not. */ }
			{ showSeatMapNote && (
				<p className="rv-faint">{ __( 'Capacity is derived from this event\'s seat map.', 'reservant' ) }</p>
			) }
		</>
	);
}

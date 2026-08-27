import { useMemo, useState } from '@wordpress/element';
import type { Occurrence } from '../../api/types';
import type { OccurrenceFormState } from './OccurrenceFormFields';
import { generateDates, normalizeDates } from './occurrenceRule';
import type { RepeatRule } from './occurrenceRule';
import { wireEntry } from './wire';

/** One date, a rule that produces many, or a list typed by hand. */
export type AddMode = 'single' | 'repeat' | 'dates';

export interface RunPreviewInput {
	mode: AddMode;
	form: OccurrenceFormState;
	rule: RepeatRule;
	/** The hand-picked list, ignored outside `dates` mode. */
	picked: string[];
	/** The event's occurrences as the table has them, read only to spot a date it already runs on. */
	existing: Occurrence[];
	timezone: string;
	weekStartsOn: number;
}

export interface RunState {
	/** Every date the current mode produces, in ascending order. */
	dates: string[];
	/** True when the ceiling cut the run short of the end its rule asked for. */
	truncated: boolean;
	/** Which of those dates the event already runs on at the same time. */
	clashes: Set< string >;
	isChecked: ( date: string ) => boolean;
	/** The ticked subset - what a submit would actually file. */
	chosen: string[];
	setTick: ( date: string, checked: boolean ) => void;
	/** Forgets every hand-made tick - the composer resets after a run files. */
	clearTicks: () => void;
}

/**
 * Everything the composer DERIVES from what the owner has typed: the dates a mode produces, which
 * of them clash with occurrences the event already has, which are ticked, and therefore which a
 * submit would file.
 *
 * A hook rather than four expressions in the composer because the four are one idea and change
 * together - the tick state only makes sense against a generated list, and the clash set only makes
 * sense against the same one. The composer keeps what the owner types; this keeps what follows from it.
 */
export function useRunPreview( { mode, form, rule, picked, existing, timezone, weekStartsOn }: RunPreviewInput ): RunState {
	// Only the ticks changed by hand. Everything else is derived, so editing a rule regenerates the
	// list without forgetting a decision already made about a date that survives the edit.
	const [ ticks, setTicks ] = useState< Record< string, boolean > >( {} );

	const run = useMemo( () => {
		if ( 'repeat' === mode ) {
			return generateDates( form.date, rule, weekStartsOn );
		}
		if ( 'dates' === mode ) {
			return { dates: normalizeDates( picked ), truncated: false };
		}
		return { dates: '' === form.date.trim() ? [] : [ form.date ], truncated: false };
	}, [ mode, form.date, rule, picked, weekStartsOn ] );

	// A clash is the same START instant on an ACTIVE occurrence of this event. Cancelled rows are
	// deliberately ignored: re-running a date that was called off is the ordinary way to reinstate
	// it, and flagging it would argue against the owner's own decision.
	const clashes = useMemo( () => {
		const taken = new Set(
			existing.filter( ( occurrence ) => 'active' === occurrence.status ).map( ( occurrence ) => occurrence.start_utc )
		);
		return new Set(
			run.dates.filter( ( date ) => {
				const entry = wireEntry( date, form, timezone );
				return null !== entry && taken.has( entry.start_utc );
			} )
		);
	}, [ existing, run.dates, form, timezone ] );

	function isChecked( date: string ): boolean {
		return ticks[ date ] ?? ! clashes.has( date );
	}

	return {
		dates: run.dates,
		truncated: run.truncated,
		clashes,
		isChecked,
		chosen: run.dates.filter( isChecked ),
		setTick: ( date, checked ) => setTicks( ( current ) => ( { ...current, [ date ]: checked } ) ),
		clearTicks: () => setTicks( {} ),
	};
}

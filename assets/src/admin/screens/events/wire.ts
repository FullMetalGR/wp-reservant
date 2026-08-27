import { siteToUtc } from '../../../shared';
import type { OccurrenceFormState } from './OccurrenceFormFields';

/** One occurrence as the wire spells it: two UTC wall-clock instants. */
export interface WireEntry {
	start_utc: string;
	end_utc: string;
}

/**
 * A site date plus the run's fixed times, turned into the wire's UTC pair - or null when a field is
 * not a real date or time yet.
 *
 * Every date in every add mode passes through here one at a time, and that is the whole of this
 * feature's DST handling. `occurrenceRule.ts` deals in calendar dates and never in instants, so
 * "every Tuesday at 21:00" is still 21:00 in Athens after the March change and it is the UTC
 * instant that moves; a generator walking UTC forward by 168 hours would do the opposite and put
 * half a season at 20:00. `siteToUtc` already resolves that correctly and is pinned by its own
 * tests, so nothing here or in the generator repeats the work.
 *
 * Null rather than a throw, because the composer recomputes its preview on every keystroke - and
 * some of those land mid-way through typing a time.
 */
export function wireEntry( date: string, form: OccurrenceFormState, timezone: string ): WireEntry | null {
	try {
		return {
			start_utc: siteToUtc( date, form.startTime, timezone ),
			end_utc: siteToUtc( date, form.endTime, timezone ),
		};
	} catch {
		return null;
	}
}

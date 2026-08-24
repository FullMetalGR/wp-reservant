/**
 * How a wire value is spelled on an admin screen: the owner's Settings > General formats
 * (`siteFormats()`), never the reader's browser locale. Two kinds of value arrive and they must
 * not share a path - a `*_utc` datetime is an instant and gets converted into the site timezone
 * before it is spelled (`formatWhen`), while a business date or a time of day carries no instant
 * at all, so there is nothing to convert and running the conversion anyway would move it
 * (`formatDay`/`formatClock`).
 */

import { format } from 'date-fns';
import { utcToSite } from '../shared';
import { siteFormats } from './boot';

/**
 * A wire `*_utc` datetime rendered the way this SITE writes a full instant: `date_format`, a
 * space, `time_format` (`siteFormats().dateTime` - both from Settings > General). One shared
 * function because the same instant shows up on several surfaces - the Bookings "When" column,
 * the booking drawer's item table and audit trail, the occurrence table, the license facts - and
 * one instant spelled two ways across a row click reads as two different bookings. Before this
 * these surfaces rendered `toLocaleString()`, which follows the READER's browser locale - the one
 * convention on the site that is nobody's decision - and drags seconds along that no booking
 * needs.
 */
export function formatWhen( utc: string, timezone: string ): string {
	return format( utcToSite( utc, timezone ), siteFormats().dateTime );
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A wire business date (`yyyy-MM-dd`) spelled the way the SITE spells a date
 * (`siteFormats().date`). Deliberately NOT `formatWhen`: a blackout's date is a site-local
 * calendar day, not an instant - there is no UTC in it and nothing to convert, and a conversion
 * applied anyway would shift the closure onto the wrong day on any machine whose timezone is not
 * the site's. So the `Date` built here is a plain carrier for the three numbers, packed with the
 * LOCAL constructor because `format()` only ever reads a `Date` back through the host's local
 * getters (the `TimeField.timeLabel()` precedent, and the `shared/time.ts` caveat behind it) -
 * the digits round-trip on any runner in any timezone precisely because no instant is involved.
 * A value that is not `yyyy-MM-dd` renders verbatim: a wrong guess reads as a bug, the raw value
 * reads as data.
 */
export function formatDay( day: string ): string {
	const match = DAY_RE.exec( day );
	if ( null === match ) {
		return day;
	}
	const [ , year, month, date ] = match;
	return format( new Date( Number( year ), Number( month ) - 1, Number( date ) ), siteFormats().date );
}

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * A machine `HH:mm` spelled the way the SITE spells a time of day (`siteFormats().time`) - the
 * same digit-carrier construction as `formatDay`, for the same reason: a time of day has no
 * instant and no timezone, only digits. Anything that is not `HH:mm` renders verbatim, which is
 * also what keeps a nullable `end_time` folded to `''` rendering as the empty string it always
 * has.
 */
export function formatClock( time: string ): string {
	if ( ! CLOCK_RE.test( time ) ) {
		return time;
	}
	const [ hour, minute ] = time.split( ':' ).map( Number );
	return format( new Date( 1970, 0, 1, hour ?? 0, minute ?? 0 ), siteFormats().time );
}

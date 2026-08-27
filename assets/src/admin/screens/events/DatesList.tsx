import { useState } from '@wordpress/element';
import type { RefObject } from 'react';
import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl } from '../../components/ui';
import { formatClock, formatDay } from '../../format';
import { siteNow, utcToSite, ymd } from '../../../shared';
import type { Occurrence } from '../../api/types';

/**
 * A wire `*_utc` instant split into the site day and the site clock, so a row can spend one
 * column on each instead of printing the date twice. `formatWhen` deliberately stays untouched:
 * these feed the day and the time-of-day through the same Settings > General formats it uses,
 * only into separate cells.
 */
function siteDay( utc: string, timezone: string ): string {
	return formatDay( ymd( utcToSite( utc, timezone ) ) );
}

export function siteTime( utc: string, timezone: string ): string {
	const site = utcToSite( utc, timezone );
	const clock = `${ String( site.getHours() ).padStart( 2, '0' ) }:${ String( site.getMinutes() ).padStart( 2, '0' ) }`;
	return formatClock( clock );
}

/** "07:00 - 08:00": one Time cell for the whole occurrence, spelled the way the site spells a clock.
 * Exported for the manual-booking wizard's occurrence pane - the same occurrence must read the same there. */
export function timeRange( startUtc: string, endUtc: string, timezone: string ): string {
	return `${ siteTime( startUtc, timezone ) } - ${ siteTime( endUtc, timezone ) }`;
}

/** How many past rows each press reveals. 102 rows poured into one scroll container is the version of this page that gets reported as slow. */
const PAST_PAGE = 50;

/** A date the composer has generated but not yet filed, pencilled into the list. */
export interface PendingRow {
	/** The site day, `yyyy-MM-dd` - the composer's own key for the row. */
	date: string;
	start_utc: string;
	end_utc: string;
	/** Unticked rows stay visible but are left out of the batch - the unticked-by-default duplicate. */
	checked: boolean;
	/** True when an active occurrence already holds the same start instant. */
	clash: boolean;
	/** Hand-picked lists can DROP a date; a generated one is re-described by editing the rule. */
	removable: boolean;
}

interface DatesListProps {
	occurrences: Occurrence[];
	timezone: string;
	onEdit: ( occurrence: Occurrence ) => void;
	onCancel: ( occurrence: Occurrence ) => void;
	/** The composer's not-yet-filed dates, merged among the real rows so the page never holds two lists of dates. */
	pending?: PendingRow[];
	onTogglePending?: ( date: string, checked: boolean ) => void;
	onRemovePending?: ( date: string ) => void;
	/** Lands on the first pending row, so a run that generates off the fold can be jumped to. */
	firstPendingRef?: RefObject< HTMLTableRowElement >;
}

/** A full-width divider row - the fold control, the older control and the Today marker all render as one of these. */
function SeparatorRow( { children }: { children: React.ReactNode } ) {
	return (
		<tr className="rv-table__row--sep">
			<td colSpan={ 5 }>{ children }</td>
		</tr>
	);
}

interface DateRowProps {
	occurrence: Occurrence;
	timezone: string;
	past: boolean;
	onEdit: ( occurrence: Occurrence ) => void;
	onCancel: ( occurrence: Occurrence ) => void;
}

/**
 * One filed date, spent as a DATE column and a TIME column - the date printed once, not once per
 * cell. A PAST date carries no Edit and no Cancel: editing the time of a
 * date that already happened rewrites history under the bookings honoured against it, and voiding
 * an occurrence that already ran is a booking-level act. A cancelled date stays listed - the row is a
 * fact about that date - but soft-cancel is final at this level, so it carries no actions either.
 *
 * The actions are LINK buttons on purpose. A filled destructive button repeated on every row
 * made the whole list read as a warning; cancelling a date is routine here, and the confirm
 * dialog is what guards it, not the button's colour.
 */
function DateRow( { occurrence, timezone, past, onEdit, onCancel }: DateRowProps ) {
	const cancelled = 'active' !== occurrence.status;
	const faded = cancelled ? 'rv-table__row--void' : past ? 'rv-table__row--past' : undefined;
	return (
		<tr className={ faded }>
			<td className="rv-table__strong">{ siteDay( occurrence.start_utc, timezone ) }</td>
			<td className="rv-num">{ timeRange( occurrence.start_utc, occurrence.end_utc, timezone ) }</td>
			<td className="rv-table__num">{ `${ occurrence.booked } / ${ occurrence.capacity }` }</td>
			<td>
				<span className={ cancelled ? 'rv-chip rv-chip--void' : 'rv-chip rv-chip--live' }>
					{ cancelled ? __( 'Cancelled', 'reservant' ) : __( 'Active', 'reservant' ) }
				</span>
			</td>
			<td>
				{ ! cancelled && ! past && (
					<span className="rv-row">
						<Button variant="link" onClick={ () => onEdit( occurrence ) }>
							{ __( 'Edit', 'reservant' ) }
						</Button>
						<Button variant="link" onClick={ () => onCancel( occurrence ) }>
							{ __( 'Cancel', 'reservant' ) }
						</Button>
					</span>
				) }
			</td>
		</tr>
	);
}

/**
 * One continuous list of an event's dates, anchored at today. Chronological order,
 * so the fold sits at the top: the past expander, then - expanded - the most recent `PAST_PAGE`
 * past rows with a Show-older control for the rest, then the Today marker, then every upcoming
 * row. Upcoming is what leads once the page settles, because the fold starts closed.
 *
 * Rejected for the same reason as each other: a pager and an Upcoming/Past/All control both
 * charge the common case (what is coming up) for the rare one (what happened in March).
 *
 * Renders the BARE table: the card around it belongs to `DatesPanel`, whose head and composer
 * share the same card - a second bordered wrap in here would draw a card inside a card.
 */
export function DatesList( {
	occurrences,
	timezone,
	onEdit,
	onCancel,
	pending = [],
	onTogglePending,
	onRemovePending,
	firstPendingRef,
}: DatesListProps ) {
	const [ pastOpen, setPastOpen ] = useState( false );
	const [ pastShown, setPastShown ] = useState( PAST_PAGE );

	const nowWire = new Date().toISOString().slice( 0, 19 ).replace( 'T', ' ' );
	const ordered = [ ...occurrences ].sort( ( a, b ) => ( a.start_utc < b.start_utc ? -1 : 1 ) );
	const past = ordered.filter( ( occurrence ) => occurrence.start_utc < nowWire );
	const upcoming = ordered.filter( ( occurrence ) => occurrence.start_utc >= nowWire );
	const shownPast = past.slice( Math.max( 0, past.length - pastShown ) );
	const olderHidden = past.length - shownPast.length;

	// One merged sequence below the Today marker: real upcoming rows and pencilled ones,
	// interleaved by start instant, so a run never becomes a second list of dates.
	const merged: ( { kind: 'filed'; row: Occurrence } | { kind: 'pending'; row: PendingRow } )[] = [
		...upcoming.map( ( row ) => ( { kind: 'filed' as const, row } ) ),
		...pending.map( ( row ) => ( { kind: 'pending' as const, row } ) ),
	].sort( ( a, b ) => ( a.row.start_utc < b.row.start_utc ? -1 : 1 ) );
	const firstPendingDate = pending[ 0 ]?.date;

	return (
		<table className="rv-table">
			<thead>
				<tr>
					<th>{ __( 'Date', 'reservant' ) }</th>
					<th>{ __( 'Time', 'reservant' ) }</th>
					<th className="rv-table__num">{ __( 'Booked / Capacity', 'reservant' ) }</th>
					<th>{ __( 'Status', 'reservant' ) }</th>
					<th />
				</tr>
			</thead>
			<tbody>
				{ 0 < past.length && (
					<SeparatorRow>
						<Button
							variant="link"
							onClick={ () => {
								setPastOpen( ( open ) => ! open );
								setPastShown( PAST_PAGE );
							} }
						>
							{ pastOpen
								? __( 'Hide past dates', 'reservant' )
								: sprintf(
									/* translators: %d: how many dates of this event already ran. */
									_n( 'Show %d past date', 'Show %d past dates', past.length, 'reservant' ),
									past.length
								) }
						</Button>
					</SeparatorRow>
				) }
				{ pastOpen && 0 < olderHidden && (
					<SeparatorRow>
						<Button variant="link" onClick={ () => setPastShown( ( shown ) => shown + PAST_PAGE ) }>
							{ sprintf(
								/* translators: %d: how many older past dates the next press reveals. */
								__( 'Show %d older', 'reservant' ),
								Math.min( PAST_PAGE, olderHidden )
							) }
						</Button>
					</SeparatorRow>
				) }
				{ pastOpen &&
					shownPast.map( ( occurrence ) => (
						<DateRow
							key={ occurrence.id }
							occurrence={ occurrence }
							timezone={ timezone }
							past
							onEdit={ onEdit }
							onCancel={ onCancel }
						/>
					) ) }
				<SeparatorRow>
					{ sprintf(
						/* translators: %s: today's date in the site's display format. */
						__( 'Today, %s', 'reservant' ),
						formatDay( ymd( siteNow( timezone ) ) )
					) }
				</SeparatorRow>
				{ merged.map( ( entry ) =>
					'filed' === entry.kind ? (
						<DateRow
							key={ entry.row.id }
							occurrence={ entry.row }
							timezone={ timezone }
							past={ false }
							onEdit={ onEdit }
							onCancel={ onCancel }
						/>
					) : (
						<tr
							key={ `pending-${ entry.row.date }` }
							className="rv-table__row--ghost"
							ref={ entry.row.date === firstPendingDate ? firstPendingRef : undefined }
						>
							<td className="rv-table__strong">
								{ /* The tick's accessible name is the site day alone - the same text the
								     Date cell of a filed row shows, and unique among pending rows because
								     the composer keys them by day. */ }
								<CheckboxControl
									label={ formatDay( entry.row.date ) }
									checked={ entry.row.checked }
									onChange={ ( checked ) => onTogglePending?.( entry.row.date, checked ) }
								/>
							</td>
							<td className="rv-num">{ timeRange( entry.row.start_utc, entry.row.end_utc, timezone ) }</td>
							<td className="rv-table__num">-</td>
							<td>
								<span className="rv-chip">{ __( 'Pending', 'reservant' ) }</span>{ ' ' }
								{ entry.row.clash && (
									<span className="rv-chip rv-chip--attention">{ __( 'Already scheduled', 'reservant' ) }</span>
								) }
							</td>
							<td>
								{ entry.row.removable && (
									<Button variant="link" onClick={ () => onRemovePending?.( entry.row.date ) }>
										{ __( 'Remove', 'reservant' ) }
									</Button>
								) }
							</td>
						</tr>
					)
				) }
			</tbody>
		</table>
	);
}

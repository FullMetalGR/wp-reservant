import { __ } from '@wordpress/i18n';
import { colorFor } from './colors';
import { NEUTRAL_COLOR } from './ReservantCalendar';

/** One legend entry's inputs - the id is what `colorFor()` turns into the member's hue. */
export interface LegendStaff {
	id: number;
	name: string;
}

/**
 * The colour key under the grid (the t08 prototype's legend strip): one swatch per staff member,
 * spelled from `colorFor()` so this and the blocks can never name two different hues for the same
 * person, plus a neutral entry for occurrence blocks where the site can have any.
 *
 * Rendering nothing when `staff` is empty is the settled monochrome rule (map.md ticket 08,
 * answer 6), not a loading guard: a site without the staff addon draws every block in the one
 * neutral grey, and a key that decodes a single colour explains nothing. The same emptiness rule
 * covers the events-only view, where the caller passes no staff because no staff hue can draw -
 * so the neutral entry never appears alone either.
 */
export function CalendarLegend( { staff, showEventKey }: { staff: LegendStaff[]; showEventKey: boolean } ) {
	if ( 0 === staff.length ) {
		return null;
	}
	return (
		<ul className="rv-cal-legend" aria-label={ __( 'Legend', 'reservant' ) }>
			{ staff.map( ( member ) => (
				<li key={ member.id } className="rv-cal-legend__entry">
					<span
						className="rv-cal-legend__swatch"
						style={ { background: colorFor( member.id ) } }
						aria-hidden="true"
					/>
					{ member.name }
				</li>
			) ) }
			{ showEventKey && (
				<li className="rv-cal-legend__entry">
					<span
						className="rv-cal-legend__swatch"
						style={ { background: NEUTRAL_COLOR } }
						aria-hidden="true"
					/>
					{ __( 'Event sitting', 'reservant' ) }
				</li>
			) }
		</ul>
	);
}

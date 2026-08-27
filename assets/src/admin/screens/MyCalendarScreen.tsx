import { useId, useMemo, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Notice } from '../components/ui';
import { addDays } from 'date-fns';
import { bootConfig } from '../boot';
import { useCalendar } from '../api/queries';
import { toEvents, type CalEvent } from '../calendar/adapter';
import { CalendarNav, rangeFor, type CalView } from '../calendar/navigation';
import { ReservantCalendar } from '../calendar/ReservantCalendar';
import { siteNow } from '../../shared';

/**
 * A staff member's own schedule (Task 14 brief): the same week/day grid as `CalendarScreen`, but
 * read-only (no slot selection - staff cannot create bookings from here), no staff filter (the
 * server already scopes `/admin/calendar` to the caller's own resource for a
 * `reservant_view_own_calendar`-only viewer, per `CalendarAdminController::index()`), and no
 * `resource_id` sent - the endpoint decides the scope, not this screen. Clicking an event still
 * records the selection in a plain `<Notice>`, same as `CalendarScreen` - Task 15 decides whether
 * that becomes a read-only detail view.
 */
export function MyCalendarScreen() {
	const { timezone, startOfWeek } = bootConfig();
	const [ view, setView ] = useState< CalView >( 'week' );
	const [ date, setDate ] = useState< Date >( () => siteNow( timezone ) );
	const [ selected, setSelected ] = useState< CalEvent | null >( null );
	const titleId = useId();

	const range = useMemo( () => rangeFor( date, view, startOfWeek ), [ date, view, startOfWeek ] );
	const calendarQuery = useCalendar( range );

	const events = useMemo(
		() => toEvents( calendarQuery.data?.bookings ?? [], calendarQuery.data?.occurrences ?? [], timezone ),
		[ calendarQuery.data, timezone ]
	);

	const step = 'day' === view ? 1 : 7;

	// A labelled `<section>` for the same reason as `CalendarScreen`: the date title is the
	// accessible name of the region, not decoration. The same card as that screen wraps the
	// toolbar and grid, with no filter slot and no legend - every block here is the viewer's own,
	// so there is no second staff colour for a legend to tell apart.
	return (
		<section className="rv-calendar-screen" aria-labelledby={ titleId }>
			{ calendarQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load your calendar.', 'reservant' ) }
				</Notice>
			) }

			<div className="rv-panel rv-calendar-card">
				<div className="rv-calendar-toolbar">
					<CalendarNav
						view={ view }
						date={ date }
						titleId={ titleId }
						onChangeView={ setView }
						onNavigate={ ( direction ) => setDate( ( current ) => addDays( current, direction * step ) ) }
						onToday={ () => setDate( siteNow( timezone ) ) }
					/>
				</div>

				<ReservantCalendar
					events={ events }
					view={ view }
					date={ date }
					staffFilter="all"
					readOnly
					onSelectEvent={ setSelected }
				/>
			</div>

			{ null !== selected && (
				<Notice status="info" onRemove={ () => setSelected( null ) }>
					{ `${ __( 'Selected', 'reservant' ) }: ${ selected.title }` }
				</Notice>
			) }
		</section>
	);
}

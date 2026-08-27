import { useEffect, useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { useOpeningHours, useResources, useSaveOpeningHours, type RuleInput } from '../../api/queries';
import type { Resource } from '../../api/types';
import { Button, Notice, Spinner } from '../../components/ui';
import { useToasts } from '../../components/Toasts';
import { errorMessage } from '../../../shared';
import { newRuleKey, type RuleRow } from '../staff/useStaffForm';
import { weekdayLabel, WeeklyRulesEditor } from '../staff/WeeklyRulesEditor';

/**
 * An owner without the staff addon thinks "my opening hours", not "my staff member's weekly
 * availability" (ticket 07), so the help says what the week DOES in those terms and never mentions
 * the resource underneath.
 */
const OPENING_HOURS_HELP = __(
	'When customers can book. A day with no hours is closed.',
	'reservant'
);

function rowsFromRules( rules: RuleInput[] ): RuleRow[] {
	return rules.map( ( rule ) => ( { key: newRuleKey(), ...rule } ) );
}

/**
 * Why the roster below is read-only. Names the addon and what still works, because an owner whose
 * card lapsed will read a frozen editor as a broken site unless told otherwise.
 */
const LAPSED_STAFF_REASON = __(
	'The staff addon is no longer active on this site, so these hours are read-only. Each staff member keeps the hours they already have, and bookings keep using them.',
	'reservant'
);

/**
 * The lapse view (ticket 07): the staff addon gone with several active staff left behind. Editing
 * is frozen because this section's one write, the id-less `PUT /admin/opening-hours`, reaches only
 * the implicit member - and nominating one of three staff as "the" opening hours would be worse
 * than editing none. The engine keeps generating slots across all of them, so what the owner needs
 * here is to SEE the week their site still runs on, per person, and to know why it stopped being
 * editable.
 */
function LapsedStaffHours( { staff }: { staff: Resource[] } ) {
	return (
		<>
			<p>{ LAPSED_STAFF_REASON }</p>
			{ staff.map( ( member ) => (
				<div key={ member.id } className="rv-panel rv-panel__body rv-stack rv-stack--tight">
					<strong>{ member.name }</strong>
					<ul>
						{ member.rules.map( ( rule ) => (
							<li key={ rule.id }>
								{ sprintf(
									/* translators: 1: weekday name, 2: start time, 3: end time. */
									__( '%1$s: %2$s - %3$s', 'reservant' ),
									weekdayLabel( rule.weekday ),
									rule.start_time,
									rule.end_time
								) }
							</li>
						) ) }
					</ul>
				</div>
			) ) }
		</>
	);
}

/**
 * Settings > Opening hours - the weekly hours of the implicit staff member, for a site with no
 * staff to ask (tickets 07 and 15). Owned by `appointments` and hidden when that module is
 * unentitled; the staff addon RELOCATES this editing onto the Staff screen, so `SettingsScreen`
 * renders this section only while `staff` is absent - the content moves, it is never duplicated.
 *
 * The editor is the staff drawer's own `WeeklyRulesEditor`, because these are ordinary
 * availability rules on an ordinary resource and an owner who later buys the addon should meet
 * the week they already set in a control they already know. What differs is the write path: the
 * id-less `PUT /admin/opening-hours`, replace-all, with its own Save - the settings form's Save
 * must not carry it, since the two routes can fail independently and one button reporting two
 * outcomes could toast success over a week that never landed.
 */
export function OpeningHoursSection() {
	const { addToast } = useToasts();
	const hoursQuery = useOpeningHours();
	const saveHours = useSaveOpeningHours();

	// Whether this site is one staff member or several is read off the LOADED ROWS, never off a
	// lapse flag: the listing is floor (owned by VERB rather than by path), a
	// never-entitled site has exactly one active row (the implicit member) and keeps its editor,
	// and more than one active row means a lapse left real staff behind - the ticket 07 freeze.
	// A failed listing falls back to the editor: freezing needs evidence of multiplicity, and the
	// editor's write reaches only the implicit member either way.
	const resourcesQuery = useResources();
	const activeStaff = resourcesQuery.data?.filter( ( member ) => 'active' === member.status );
	const frozen = undefined !== activeStaff && activeStaff.length > 1;

	// Seeded once the GET resolves, never re-seeded by a background refetch - the working-copy
	// rule every form on this screen follows (`SettingsScreen`'s own effect states why).
	const [ rows, setRows ] = useState< RuleRow[] | null >( null );

	useEffect( () => {
		if ( undefined !== hoursQuery.data && null === rows ) {
			setRows( rowsFromRules( hoursQuery.data ) );
		}
	}, [ hoursQuery.data, rows ] );

	function addRow( weekday: number ): void {
		setRows( ( current ) =>
			null === current ? current : [ ...current, { key: newRuleKey(), weekday, start_time: '09:00', end_time: '17:00' } ]
		);
	}

	function removeRow( key: string ): void {
		setRows( ( current ) => ( null === current ? current : current.filter( ( row ) => row.key !== key ) ) );
	}

	function changeRow( key: string, patch: Partial< Pick< RuleRow, 'start_time' | 'end_time' > > ): void {
		setRows( ( current ) =>
			null === current ? current : current.map( ( row ) => ( row.key === key ? { ...row, ...patch } : row ) )
		);
	}

	function handleSave(): void {
		if ( null === rows ) {
			return;
		}
		saveHours.mutate(
			rows.map( ( { weekday, start_time, end_time } ) => ( { weekday, start_time, end_time } ) ),
			{
				onSuccess: ( saved ) => {
					addToast( __( 'Opening hours saved.', 'reservant' ) );
					// Re-seed from the server's answer, the `StaffScreen` save rule: what is on
					// screen is what is stored.
					setRows( rowsFromRules( saved ) );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	// The editor waits for the staff listing as well as the hours: seeding it first would flash an
	// editable week at a lapsed multi-staff site and then snatch it away.
	return (
		<section className="rv-panel">
			<div className="rv-panel__head">
				<h2 className="rv-panel__title">{ __( 'Opening hours', 'reservant' ) }</h2>
			</div>
			<div className="rv-panel__body rv-stack rv-stack--tight">
				{ frozen && <LapsedStaffHours staff={ activeStaff } /> }

				{ ! frozen && (
					<>
						<p>{ OPENING_HOURS_HELP }</p>

						{ hoursQuery.isError && (
							<Notice status="error" isDismissible={ false }>
								{ __( 'Could not load opening hours.', 'reservant' ) }
							</Notice>
						) }
						{ ( ( null === rows && hoursQuery.isLoading ) || resourcesQuery.isLoading ) && <Spinner /> }

						{ null !== rows && ! resourcesQuery.isLoading && (
							<>
								<WeeklyRulesEditor rules={ rows } onAdd={ addRow } onRemove={ removeRow } onChange={ changeRow } />
								<Button variant="primary" isBusy={ saveHours.isPending } onClick={ handleSave }>
									{ __( 'Save opening hours', 'reservant' ) }
								</Button>
							</>
						) }
					</>
				) }
			</div>
		</section>
	);
}

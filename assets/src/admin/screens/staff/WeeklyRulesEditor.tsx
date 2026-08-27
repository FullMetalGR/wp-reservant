import { __ } from '@wordpress/i18n';
import { Button, TimeField } from '../../components/ui';
import type { RuleRow } from './useStaffForm';

/** ISO-8601: 1 = Monday .. 7 = Sunday (`AvailabilityRule`'s own convention). */
const WEEKDAYS: { value: number; label: string }[] = [
	{ value: 1, label: __( 'Monday', 'reservant' ) },
	{ value: 2, label: __( 'Tuesday', 'reservant' ) },
	{ value: 3, label: __( 'Wednesday', 'reservant' ) },
	{ value: 4, label: __( 'Thursday', 'reservant' ) },
	{ value: 5, label: __( 'Friday', 'reservant' ) },
	{ value: 6, label: __( 'Saturday', 'reservant' ) },
	{ value: 7, label: __( 'Sunday', 'reservant' ) },
];

/**
 * The translated name of an ISO weekday, for anything that prints a rule outside this editor -
 * Settings > Opening hours' read-only roster after a staff lapse is the caller today. Exported
 * from here so there is exactly one weekday list to translate.
 */
export function weekdayLabel( weekday: number ): string {
	return WEEKDAYS.find( ( day ) => day.value === weekday )?.label ?? String( weekday );
}

interface WeeklyRulesEditorProps {
	rules: RuleRow[];
	onAdd: ( weekday: number ) => void;
	onRemove: ( key: string ) => void;
	onChange: ( key: string, patch: Partial< Pick< RuleRow, 'start_time' | 'end_time' > > ) => void;
}

/**
 * 7 rows (one per weekday), each listing its own windows with an "Add window" button - Task 16
 * brief. A day may hold SEVERAL windows (a split day - morning and afternoon around a lunch
 * closure), which is why windows are keyed rows under their weekday rather than one pair of
 * fields per day. `TimeField` rather than `type="time"` since the drawer move: the times a rule
 * stores are `HH:mm` in both directions, exactly the field's contract, and a stored
 * off-granularity value (`09:37` on a legacy row) is displayed and re-saved verbatim - the REST
 * side checks only the shape (`ResourcesAdminController::timeOrThrow()`), so nothing here may
 * silently move a time nobody touched.
 */
export function WeeklyRulesEditor( { rules, onAdd, onRemove, onChange }: WeeklyRulesEditorProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			{ WEEKDAYS.map( ( day ) => (
				<div className="rv-panel rv-panel__body rv-stack rv-stack--tight" key={ day.value }>
					<strong>{ day.label }</strong>
					{ rules
						.filter( ( rule ) => rule.weekday === day.value )
						.map( ( rule ) => (
							<div className="rv-row" key={ rule.key }>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'Start', 'reservant' ) }
									value={ rule.start_time }
									onChange={ ( value ) => onChange( rule.key, { start_time: value } ) }
								/>
								<TimeField
									__next40pxDefaultSize
									__nextHasNoMarginBottom
									label={ __( 'End', 'reservant' ) }
									value={ rule.end_time }
									onChange={ ( value ) => onChange( rule.key, { end_time: value } ) }
								/>
								<Button variant="tertiary" onClick={ () => onRemove( rule.key ) }>
									{ __( 'Remove', 'reservant' ) }
								</Button>
							</div>
						) ) }
					<Button variant="secondary" onClick={ () => onAdd( day.value ) }>
						{ __( 'Add window', 'reservant' ) }
					</Button>
				</div>
			) ) }
		</div>
	);
}

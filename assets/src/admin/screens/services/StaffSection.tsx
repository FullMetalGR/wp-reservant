import { __, sprintf } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { CheckboxControl } from '../../components/ui';
import { formatClock } from '../../format';
import type { AvailabilityRule, Resource } from '../../api/types';

/** ISO-8601, `AvailabilityRule`'s own convention: 1 = Monday .. 7 = Sunday. */
const WEEKDAY_LABELS: Record< number, string > = {
	1: __( 'Monday', 'reservant' ),
	2: __( 'Tuesday', 'reservant' ),
	3: __( 'Wednesday', 'reservant' ),
	4: __( 'Thursday', 'reservant' ),
	5: __( 'Friday', 'reservant' ),
	6: __( 'Saturday', 'reservant' ),
	7: __( 'Sunday', 'reservant' ),
};

function windowLabel( rule: AvailabilityRule ): string {
	return sprintf(
		/* translators: 1: weekday name, 2: window start, 3: window end. */
		__( '%1$s %2$s-%3$s', 'reservant' ),
		WEEKDAY_LABELS[ rule.weekday ] ?? String( rule.weekday ),
		formatClock( rule.start_time ),
		formatClock( rule.end_time )
	);
}

interface StaffSectionProps {
	resources: Resource[];
	/** Whether the row is ticked right now - the page's staged answer, not the stored one. */
	performs: ( resource: Resource ) => boolean;
	onToggle: ( resourceId: number, checked: boolean ) => void;
}

/**
 * Who performs this appointment. Ticking here writes the same
 * `reservant_service_resource` column the staff drawer's "Services performed" checklist writes -
 * the link gains a second editor so the question is answered where it is asked, instead of an
 * owner opening four staff drawers to tick one service in each.
 *
 * Hours are shown READ-ONLY: they belong to the staff member and are shared across every service
 * they perform, so this section points at the Staff screen instead of growing an editor.
 *
 * Rendered only under the staff addon. Without it the section disappears completely - one
 * implicit staff member means "who performs this" has exactly one possible answer, and a control
 * with one possible value hides itself.
 */
export function StaffSection( { resources, performs, onToggle }: StaffSectionProps ) {
	const { adminUrl } = bootConfig();

	return (
		<div className="rv-stack rv-stack--tight">
			{ /* One row per member: the tick and the name lead, the hours sit right - beside the
			     tick rather than under it, so the checklist stays one line per person and the
			     read-only hours cannot be mistaken for a second control. */ }
			{ resources.map( ( resource ) => (
				<div key={ resource.id } className="rv-row rv-row--spread">
					<CheckboxControl
						__nextHasNoMarginBottom
						label={
							'inactive' === resource.status
								? sprintf(
									/* translators: %s: staff member name. */
									__( '%s (inactive)', 'reservant' ),
									resource.name
								)
								: resource.name
						}
						checked={ performs( resource ) }
						onChange={ ( checked ) => onToggle( resource.id, checked ) }
					/>
					{ 0 < resource.rules.length && (
						<span className="rv-faint">{ resource.rules.map( windowLabel ).join( ', ' ) }</span>
					) }
				</div>
			) ) }
			<p className="rv-faint">
				<a href={ `${ adminUrl }?page=reservant-staff` }>
					{ __( 'Hours are edited on the Staff screen.', 'reservant' ) }
				</a>
			</p>
		</div>
	);
}

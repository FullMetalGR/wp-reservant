import { useState } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, Notice, Spinner } from '../components/ui';
import { useResources } from '../api/queries';
import type { Resource } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { BlackoutPanel, useBlackouts } from './staff/blackouts';
import { StaffDetailPage } from './staff/StaffDetailPage';

interface StaffTableProps {
	resources: Resource[];
	onSelect: ( resource: Resource ) => void;
}

function StaffTable( { resources, onSelect }: StaffTableProps ) {
	if ( 0 === resources.length ) {
		return (
			<div className="rv-panel rv-empty">
				<p className="rv-empty__title">{ __( 'No staff yet', 'reservant' ) }</p>
				<p>{ __( 'Add the people who take bookings, then give each one their hours.', 'reservant' ) }</p>
			</div>
		);
	}

	return (
		<div className="rv-tablewrap">
			{ /* The list-screen head every catalog card carries: what this table is, and how many
			     rows it is showing. The count is of VISIBLE rows - with inactive staff hidden it
			     agrees with what is on screen, and the checkbox above already says how many more
			     are hidden. */ }
			<div className="rv-panel__head">
				<h2 className="rv-panel__title">{ __( 'Staff', 'reservant' ) }</h2>
				<span className="rv-panel__meta">
					{ sprintf(
						/* translators: %d: how many staff members the table is showing. */
						_n( '%d staff member', '%d staff members', resources.length, 'reservant' ),
						resources.length
					) }
				</span>
			</div>
			<table className="rv-table">
				<thead>
					<tr>
						{ /* The id is what the block's appearance panel and the shortcode's
						     staff="" attribute ask for - this table is the one place an owner can
						     read it (Task 17). */ }
						<th>{ __( 'ID', 'reservant' ) }</th>
						<th>{ __( 'Name', 'reservant' ) }</th>
						<th>{ __( 'Email', 'reservant' ) }</th>
						<th>{ __( 'Status', 'reservant' ) }</th>
					</tr>
				</thead>
				<tbody>
					{ resources.map( ( resource ) => (
						<tr key={ resource.id } className="rv-table__row--pick" onClick={ () => onSelect( resource ) }>
							<td className="rv-num">{ resource.id }</td>
							<td>
								<RowSelectButton label={ resource.name } onSelect={ () => onSelect( resource ) } />
							</td>
							<td className="rv-mono">{ resource.email ?? '' }</td>
							<td>
								<span className={ 'active' === resource.status ? 'rv-chip rv-chip--live' : 'rv-chip rv-chip--past' }>
									{ 'active' === resource.status ? __( 'Active', 'reservant' ) : __( 'Inactive', 'reservant' ) }
								</span>
							</td>
						</tr>
					) ) }
				</tbody>
			</table>
		</div>
	);
}

/**
 * The hash id resolved to its page: the create form (`#/new`), a staff member's own page, or the
 * not-found notice - the same detail-only hash convention `ServicesScreen` rides
 * (`App.parseHash`), so a staff member's editor is a PAGE exactly the way a service's is. That is
 * the settled uniformity ruling: every Set up record edits on a full page with named sections and
 * a sticky save bar; modals belong to the Today side's transient acts (a booking's detail, the
 * manual booking) that overlay a screen an operator is coming straight back to.
 */
function StaffDetailRoute( { id }: { id: string } ) {
	const resourcesQuery = useResources();

	if ( 'new' === id ) {
		return <StaffDetailPage resource={ null } />;
	}

	if ( resourcesQuery.isLoading ) {
		return <Spinner />;
	}
	if ( resourcesQuery.isError ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ __( 'Could not load staff.', 'reservant' ) }
			</Notice>
		);
	}

	const resource = ( resourcesQuery.data ?? [] ).find( ( row ) => row.id === Number( id ) );
	if ( undefined === resource ) {
		return (
			<div className="rv-stack">
				<div>
					<Button variant="link" onClick={ () => ( window.location.hash = '' ) }>
						{ __( 'Back to the list', 'reservant' ) }
					</Button>
				</div>
				<Notice status="warning" isDismissible={ false }>
					{ __( 'No staff member with this id.', 'reservant' ) }
				</Notice>
			</div>
		);
	}

	return <StaffDetailPage resource={ resource } />;
}

export interface StaffScreenProps {
	/** The detail hash's id, from `App.parseHash` - absent on the bare list URL. */
	id?: string;
}

export function StaffScreen( { id }: StaffScreenProps ) {
	// Branch before any hook: the list and a detail page each own their own hook set, and the
	// route key App puts on the error boundary remounts this component when the hash id changes.
	if ( undefined !== id ) {
		return <StaffDetailRoute id={ id } />;
	}
	return <StaffList />;
}

/**
 * The staff catalog screen (Task 16 brief): the roster table plus the business-wide blackout
 * panel. Everything about ONE staff member - identity, the linked WP user, services, weekly
 * rules, per-member exceptions, deletion - lives on their own page now (`StaffDetailPage`); a row
 * routes there, exactly as a services row routes to its service. The business-wide dates stay
 * here because they are not any one member's fact - they close the whole business.
 */
function StaffList() {
	const resourcesQuery = useResources();
	const [ showInactive, setShowInactive ] = useState( false );

	// The list's own blackout scope: business-wide only, so no resource id.
	const blackouts = useBlackouts( null );

	const resources = resourcesQuery.data ?? [];
	// A VIEW filter, not a fetch filter - `useResources()` returns the full roster, inactive rows
	// included, which is what keeps deactivation a two-way door: a resting row can be listed,
	// opened, and flipped back to Active from its own page.
	const visibleResources = resources.filter( ( resource ) => showInactive || 'active' === resource.status );
	const inactiveCount = resources.filter( ( resource ) => 'inactive' === resource.status ).length;

	return (
		<div className="rv-stack">
			{ resourcesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load staff.', 'reservant' ) }
				</Notice>
			) }
			{ resourcesQuery.isLoading && <Spinner /> }

			<div>
				<Button variant="primary" onClick={ () => ( window.location.hash = '#/new' ) }>
					{ __( 'New staff member', 'reservant' ) }
				</Button>
			</div>

			<CheckboxControl
				__nextHasNoMarginBottom
				label={ sprintf(
					/* translators: %d: how many inactive staff members exist. */
					__( 'Show inactive staff (%d)', 'reservant' ),
					inactiveCount
				) }
				checked={ showInactive }
				onChange={ setShowInactive }
			/>

			<StaffTable
				resources={ visibleResources }
				onSelect={ ( resource ) => {
					// The row routes to the member's own page - the detail-only hash convention
					// (`App.parseHash`), exactly as a services row routes to its service.
					window.location.hash = `#/${ resource.id }`;
				} }
			/>

			{ /* A real card, not a loose heading over loose rows: the head names the section and
			     its scope, the body holds the dates and the add form. The scope meta earns its place
			     because the SAME list-and-form also renders on a member's page scoped to one person -
			     these are the dates that close the whole business. `.rv-form` caps the body's content
			     the way the Settings sections are capped, while the card itself still spans the
			     screen like the table above it. */ }
			<section className="rv-panel" data-testid="staff-business-blackouts">
				<div className="rv-panel__head">
					<h2 className="rv-panel__title">{ __( 'Business-wide blackouts', 'reservant' ) }</h2>
					<span className="rv-panel__meta">{ __( 'Applies to all staff', 'reservant' ) }</span>
				</div>
				<div className="rv-panel__body rv-form rv-stack rv-stack--tight">
					<BlackoutPanel
						errorText={ __( 'Could not load business-wide blackout dates.', 'reservant' ) }
						query={ blackouts.businessQuery }
						form={ blackouts.businessForm }
						onChangeForm={ blackouts.patchBusinessForm }
						onSubmit={ blackouts.addBusinessBlackout }
						onDelete={ blackouts.removeBusinessBlackout }
						addBusy={ blackouts.addPending }
						removeBusy={ blackouts.removePending }
					/>
				</div>
			</section>
		</div>
	);
}

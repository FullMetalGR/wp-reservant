import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, Notice, Spinner } from '../components/ui';
import { useResources, useSaveResource, useServices } from '../api/queries';
import type { Resource } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts } from '../components/Toasts';
import { errorMessage } from '../../shared';
import { BlackoutPanel, isBlackoutFormDirty, useBlackouts } from './staff/blackouts';
import { DeleteStaffConfirm, useStaffDeleteFlow } from './staff/deleteFlow';
import { StaffEditorDrawer } from './staff/StaffEditorDrawer';
import { useStaffForm } from './staff/useStaffForm';

interface StaffListView {
	visibleResources: Resource[];
	inactiveCount: number;
	selected: Resource | null;
}

/**
 * What the table shows for a given catalog answer. `visibleResources` is a VIEW filter over the
 * full catalog `useResources()` returns (inactive rows included), not a fetch filter - the same
 * shape `ServicesScreen` uses, and for the same reason: without it a deactivated staff member is
 * unreachable, so the Status select that deactivated them (rendered only for a row selected from
 * this table) can never put them back. The `id === selectedId` clause keeps the row being edited
 * from vanishing the moment a deactivation's refetch lands - under the open drawer, and after it
 * closes, a row that disappears reads as a deletion the admin never asked for.
 *
 * `selected` is deliberately NOT kept in sync with `resourcesQuery.data` via an effect:
 * react-query refetches the list in the background (e.g. `refetchOnWindowFocus`), and an effect
 * keyed on the selected row would silently overwrite unsaved local edits (rules mid-build, a
 * service just ticked) the moment that refetch lands. The form is seeded ONLY by an explicit
 * `selectResource()` call (a row click, or a save's own `onSuccess` re-selecting the saved row) -
 * never by a background data change underneath an open, unsaved form (see `useStaffForm`).
 */
function staffListView( data: Resource[] | undefined, showInactive: boolean, selectedId: number | null ): StaffListView {
	const resources = data ?? [];
	return {
		visibleResources: resources.filter(
			( resource ) => showInactive || 'active' === resource.status || resource.id === selectedId
		),
		inactiveCount: resources.filter( ( resource ) => 'inactive' === resource.status ).length,
		selected: resources.find( ( resource ) => resource.id === selectedId ) ?? null,
	};
}

interface StaffTableProps {
	resources: Resource[];
	selectedId: number | null;
	onSelect: ( resource: Resource ) => void;
}

function StaffTable( { resources, selectedId, onSelect }: StaffTableProps ) {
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
						<tr
							key={ resource.id }
							className={
								resource.id === selectedId ? 'rv-table__row--pick rv-table__row--selected' : 'rv-table__row--pick'
							}
							onClick={ () => onSelect( resource ) }
						>
							<td className="rv-num">{ resource.id }</td>
							<td>
								<RowSelectButton
									label={ resource.name }
									isSelected={ resource.id === selectedId }
									onSelect={ () => onSelect( resource ) }
								/>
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
 * The staff catalog screen (Task 16 brief): a table plus an edit form (identity, the linked WP user
 * via a core `/wp/v2/users?search=` combobox, a services checklist, a 7-row weekly rules editor with
 * multiple windows per weekday, and the resource's own exceptions list with delete), plus a
 * business-wide blackouts panel, plus the delete-or-deactivate flow `ServicesScreen` established:
 * deleting a staff member the booking history still names answers 409 `referenced`
 * (`ResourcesAdminController::destroy()`), rendered here as an inline suggestion to deactivate
 * instead (`PUT {status: 'inactive'}`, which the guard never blocks).
 *
 * The editor lives in a right-hand drawer (the `ServicesScreen`/`SeatMapsScreen` pattern) rather
 * than below the table, with Save pinned in the footer so the 7-day rules editor - the longest
 * form in the admin - cannot scroll the primary action away. Unlike the services drawer it STAYS
 * OPEN after a save: the per-resource blackout panel only exists for a PERSISTED row (the
 * `null !== selected` gate below), so the FIRST save of a new staff member is what makes the
 * second half of the editor appear - hours, save, vacation dates is one onboarding motion, and a
 * drawer that closed on save would slam shut at exactly the moment the blackout panel became
 * available. Re-seeding form and baseline from the server's answer keeps a close right after a
 * landed save from prompting about changes that are not, in fact, unsaved.
 *
 * The screen keeps only what ties its pieces together: which row is selected, whether the drawer
 * is up, and the close guard. The form state and dirty-tracking live in `useStaffForm`, the two
 * blackout panels in `useBlackouts`/`BlackoutPanel`, the delete-or-deactivate flow in
 * `useStaffDeleteFlow`, and the drawer body in `StaffEditorDrawer` (all under `./staff/`).
 */
export function StaffScreen() {
	const { addToast } = useToasts();
	const resourcesQuery = useResources();
	const servicesQuery = useServices();
	const saveResource = useSaveResource();
	const editor = useStaffForm();

	// `selectedId` outlives the drawer deliberately: it is the list's highlight as well as the
	// editor's target, so the row just edited stays marked after the drawer closes. `editorOpen`
	// is its own flag - "a row is highlighted" and "the editor is up" stopped being one fact the
	// moment the editor could be dismissed on its own.
	const [ editorOpen, setEditorOpen ] = useState( false );
	const [ selectedId, setSelectedId ] = useState< number | null >( null );
	const [ showInactive, setShowInactive ] = useState( false );

	const blackouts = useBlackouts( selectedId );
	const deleteFlow = useStaffDeleteFlow( {
		selectedId,
		saveResource,
		onDeleted: () => {
			// Deletion is the one save-shaped action after which the stay-open rule makes no
			// sense: the record the drawer was editing no longer exists, so the drawer closes
			// and the selection clears rather than highlighting a row that is gone.
			setSelectedId( null );
			setEditorOpen( false );
		},
		onDeactivated: () => setEditorOpen( false ),
	} );

	const { visibleResources, inactiveCount, selected } = staffListView( resourcesQuery.data, showInactive, selectedId );

	function selectResource( resource: Resource ): void {
		setSelectedId( resource.id );
		editor.seedFrom( resource );
		// The blackout add form (in `useBlackouts`) is deliberately left alone: a save's
		// `onSuccess` funnels through here, and wiping a half-typed blackout date because an
		// unrelated rename was saved would be this screen discarding input nobody dismissed.
		deleteFlow.clearConflict();
		setEditorOpen( true );
	}

	function startNew(): void {
		setSelectedId( null );
		editor.reset();
		deleteFlow.clearConflict();
		setEditorOpen( true );
	}

	/**
	 * Every user-initiated way out of the drawer - Escape, backdrop, the X - funnels through here.
	 * Two guards, the `ServicesScreen` pair:
	 *
	 * The delete confirm is its own `Modal`, and every `Modal` listens for Escape on the document
	 * with no stack awareness, so one keypress would otherwise dismiss the confirm AND the drawer
	 * under it - taking the form the admin was still inside along with it. While the confirm is
	 * up, the drawer ignores close requests; the confirm's own listener still runs and closes just
	 * itself.
	 *
	 * A drawer dismisses on accidents the old always-on-screen form could not have, so unsaved
	 * input is guarded by a prompt rather than discarded silently. `window.confirm` deliberately
	 * (the `ServicesScreen` rationale): it is synchronous and adds no Escape listener of its own,
	 * so it cannot re-enter the overlay stacking problem the first guard exists for. The
	 * half-typed blackout form counts as dirty too - "Add date" was never pressed, so closing is
	 * the only thing that can lose it.
	 */
	function requestCloseEditor(): void {
		if ( deleteFlow.confirmOpen ) {
			return;
		}
		const dirty = editor.isDirty() || isBlackoutFormDirty( blackouts.resourceForm );
		if ( dirty && ! window.confirm( __( 'Discard unsaved changes to this staff member?', 'reservant' ) ) ) {
			return;
		}
		setEditorOpen( false );
	}

	function handleSave(): void {
		saveResource.mutate( editor.savePayload( selectedId ), {
			onSuccess: ( saved ) => {
				addToast( __( 'Staff member saved.', 'reservant' ) );
				// The drawer stays open (see the class docblock); `selectResource` re-seeds the
				// form AND the baseline from the server's answer, so what is on screen is what
				// is stored and an immediate close never prompts.
				selectResource( saved );
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	return (
		<div className="rv-stack">
			{ resourcesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load staff.', 'reservant' ) }
				</Notice>
			) }
			{ resourcesQuery.isLoading && <Spinner /> }

			<Button variant="primary" onClick={ startNew }>
				{ __( 'New staff member', 'reservant' ) }
			</Button>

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

			<StaffTable resources={ visibleResources } selectedId={ selectedId } onSelect={ selectResource } />

			{ editorOpen && (
				<StaffEditorDrawer
					selectedId={ selectedId }
					selected={ selected }
					services={ servicesQuery.data }
					editor={ editor }
					blackouts={ blackouts }
					deleteFlow={ deleteFlow }
					isSaving={ saveResource.isPending }
					onSave={ handleSave }
					onRequestClose={ requestCloseEditor }
				/>
			) }

			{ /* Stacking is the stylesheet's ruling, not this file's: `.rv-overlay--centre`
			     declares `z(modal)`, above the drawer's `z(drawer)`, so this confirm paints on
			     top wherever it renders - it no longer rents its place from sibling order. */ }
			{ deleteFlow.confirmOpen && (
				<DeleteStaffConfirm onConfirm={ deleteFlow.deleteNow } onCancel={ deleteFlow.closeConfirm } />
			) }

			<div className="rv-stack rv-stack--tight" data-testid="staff-business-blackouts">
				<h2>{ __( 'Business-wide blackouts', 'reservant' ) }</h2>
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
		</div>
	);
}

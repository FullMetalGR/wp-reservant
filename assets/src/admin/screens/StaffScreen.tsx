import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import {
	Button,
	CheckboxControl,
	ComboboxControl,
	DateField,
	Modal,
	Notice,
	SelectControl,
	Spinner,
	TextControl,
	TimeField,
} from '../components/ui';
import { isReferencedConflict } from '../api/client';
import {
	useAddException,
	useDeleteResource,
	useExceptions,
	useRemoveException,
	useResources,
	useSaveResource,
	useServices,
	useWpUser,
	useWpUsers,
	type ExceptionInput,
} from '../api/queries';
import type { AvailabilityExceptionListItem, Resource, Service } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts } from '../components/Toasts';
import { formatClock, formatDay } from '../format';
import { errorMessage } from '../../shared';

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

/** A weekly rule with a stable client-only key (`RuleInput` itself carries none) so add/remove never re-keys an unrelated row. */
interface RuleRow {
	key: string;
	weekday: number;
	start_time: string;
	end_time: string;
}

let nextRuleKey = 0;
function newRuleKey(): string {
	nextRuleKey += 1;
	return `rule-${ nextRuleKey }`;
}

function rulesFromResource( resource: Resource | null ): RuleRow[] {
	if ( null === resource ) {
		return [];
	}
	return resource.rules.map( ( rule ) => ( { key: newRuleKey(), weekday: rule.weekday, start_time: rule.start_time, end_time: rule.end_time } ) );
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
function WeeklyRulesEditor( { rules, onAdd, onRemove, onChange }: WeeklyRulesEditorProps ) {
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

interface ServicesChecklistProps {
	services: Service[];
	selectedIds: number[];
	onToggle: ( serviceId: number, checked: boolean ) => void;
}

/**
 * Inactive services are listed here too, marked as such, rather than hidden: `service_ids` is
 * replace-all-per-save, so a link to a service that happens to be deactivated is still a link the
 * admin must be able to SEE before deciding whether to keep or drop it.
 */
function serviceChecklistLabel( service: Service ): string {
	return 'inactive' === service.status
		? sprintf(
				/* translators: %s: service name. */
				__( '%s (inactive)', 'reservant' ),
				service.name
		  )
		: service.name;
}

function ServicesChecklist( { services, selectedIds, onToggle }: ServicesChecklistProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			{ services.map( ( service ) => (
				<CheckboxControl
					__nextHasNoMarginBottom
					key={ service.id }
					label={ serviceChecklistLabel( service ) }
					checked={ selectedIds.includes( service.id ) }
					onChange={ ( checked ) => onToggle( service.id, checked ) }
				/>
			) ) }
		</div>
	);
}

/**
 * The core `/wp/v2/users?search=` combobox linking a resource to a real WP account (Task 16
 * brief). `ComboboxControl` pins its suggestion list with viewport coordinates precisely because
 * this field now lives in a drawer whose body scrolls - an absolutely-positioned list would be
 * clipped at the scroll edge (see `Combobox.tsx`).
 */
function WpUserLinkControl( { wpUserId, onChange }: { wpUserId: number | null; onChange: ( id: number | null ) => void } ) {
	const [ search, setSearch ] = useState( '' );
	const searchResults = useWpUsers( search );
	const linkedUser = useWpUser( wpUserId );

	const options = new Map< string, string >();
	if ( null !== wpUserId && undefined !== linkedUser.data ) {
		options.set( String( wpUserId ), linkedUser.data.name );
	}
	for ( const user of searchResults.data ?? [] ) {
		options.set( String( user.id ), user.name );
	}

	return (
		<ComboboxControl
			__next40pxDefaultSize
			__nextHasNoMarginBottom
			label={ __( 'Linked WP user', 'reservant' ) }
			value={ null === wpUserId ? null : String( wpUserId ) }
			options={ Array.from( options.entries() ).map( ( [ value, label ] ) => ( { value, label } ) ) }
			onFilterValueChange={ setSearch }
			onChange={ ( value ) => onChange( null === value || '' === value ? null : Number( value ) ) }
		/>
	);
}

interface ExceptionsListProps {
	title: string;
	exceptions: AvailabilityExceptionListItem[];
	onDelete: ( exception: AvailabilityExceptionListItem ) => void;
	isBusy: boolean;
	isLoading: boolean;
}

/**
 * Backed by `useExceptions()` (`GET /admin/exceptions`, Task 16b) - a null `start_time` marks an
 * all-day closure, matching `AvailabilityExceptionListItem`'s shape. The rows spell the wire's
 * `date` and times through `formatDay`/`formatClock`, never `formatWhen`: these are site-local
 * wall-clock values with no instant in them, and a timezone conversion applied here would shift
 * a closure onto the wrong day for any site whose timezone is not the reader's machine's.
 */
function ExceptionsList( { title, exceptions, onDelete, isBusy, isLoading }: ExceptionsListProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			<h4>{ title }</h4>
			{ isLoading && <Spinner /> }
			{ ! isLoading && 0 === exceptions.length && <p>{ __( 'No dates on record.', 'reservant' ) }</p> }
			<ul>
				{ exceptions.map( ( exception ) => (
					<li key={ exception.id }>
						{ null === exception.start_time
							? formatDay( exception.date )
							: `${ formatDay( exception.date ) } (${ formatClock( exception.start_time ) }-${ formatClock( exception.end_time ?? '' ) })` }
						<Button variant="tertiary" isBusy={ isBusy } onClick={ () => onDelete( exception ) }>
							{ __( 'Delete', 'reservant' ) }
						</Button>
					</li>
				) ) }
			</ul>
		</div>
	);
}

interface BlackoutFormState {
	date: string;
	closedAllDay: boolean;
	startTime: string;
	endTime: string;
	reason: string;
}

function blankBlackoutForm(): BlackoutFormState {
	return { date: '', closedAllDay: true, startTime: '09:00', endTime: '17:00', reason: '' };
}

/**
 * Whether the blackout add form holds anything a dismissal would throw away. Compared against the
 * BLANK form, not an open-time baseline: the form resets to blank after every successful add, so
 * blank is the only state in which nothing typed is pending.
 */
function isBlackoutFormDirty( form: BlackoutFormState ): boolean {
	const blank = blankBlackoutForm();
	return ( Object.keys( blank ) as ( keyof BlackoutFormState )[] ).some( ( key ) => form[ key ] !== blank[ key ] );
}

interface AddExceptionFormProps {
	form: BlackoutFormState;
	onChange: ( patch: Partial< BlackoutFormState > ) => void;
	onSubmit: () => void;
	isBusy: boolean;
}

/**
 * The blackout add row. `DateField`/`TimeField` here since the drawer move: the wire wants
 * `date` as `YYYY-MM-DD` and the two times as `HH:mm` (`ResourcesAdminController::
 * sanitizeException()` - a regex on each), which is exactly what both fields emit; the native
 * inputs they replace rendered the READER's locale, so the same site showed two admins two
 * different date orders.
 */
function AddExceptionForm( { form, onChange, onSubmit, isBusy }: AddExceptionFormProps ) {
	return (
		<div className="rv-row">
			<DateField
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Date', 'reservant' ) }
				value={ form.date }
				onChange={ ( value ) => onChange( { date: value } ) }
			/>
			<CheckboxControl
				__nextHasNoMarginBottom
				label={ __( 'Closed all day', 'reservant' ) }
				checked={ form.closedAllDay }
				onChange={ ( value ) => onChange( { closedAllDay: value } ) }
			/>
			{ ! form.closedAllDay && (
				<>
					<TimeField
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Start', 'reservant' ) }
						value={ form.startTime }
						onChange={ ( value ) => onChange( { startTime: value } ) }
					/>
					<TimeField
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'End', 'reservant' ) }
						value={ form.endTime }
						onChange={ ( value ) => onChange( { endTime: value } ) }
					/>
				</>
			) }
			<TextControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Reason (note only, not stored)', 'reservant' ) }
				value={ form.reason }
				onChange={ ( value ) => onChange( { reason: value } ) }
			/>
			<Button variant="secondary" disabled={ '' === form.date.trim() } isBusy={ isBusy } onClick={ onSubmit }>
				{ __( 'Add date', 'reservant' ) }
			</Button>
		</div>
	);
}

interface StaffFormState {
	name: string;
	email: string;
	status: Resource[ 'status' ];
}

function blankStaffForm(): StaffFormState {
	return { name: '', email: '', status: 'active' };
}

function formFromResource( resource: Resource ): StaffFormState {
	return { name: resource.name, email: resource.email ?? '', status: resource.status };
}

/**
 * What the drawer opened with (or last saved) - the reference the discard prompt compares against
 * before letting a dismissal throw the editor away. The two collections are held in CANONICAL
 * string form: `serviceIds` sorted (a checkbox unticked and re-ticked lands the id back at the end
 * of the array, and prompting over pure reordering would teach the admin the prompt cries wolf),
 * and `rules` sorted the same way for the same reason, with the client-only row keys excluded -
 * they exist for React, not for the record.
 */
interface StaffBaseline {
	form: StaffFormState;
	wpUserId: number | null;
	serviceIds: string;
	rules: string;
}

function canonicalServiceIds( serviceIds: number[] ): string {
	return [ ...serviceIds ].sort( ( a, b ) => a - b ).join( ',' );
}

function canonicalRules( rules: RuleRow[] ): string {
	// Weekday is a single digit (1-7), so sorting the formatted strings sorts by weekday then
	// times without a comparator of its own.
	return rules
		.map( ( rule ) => `${ rule.weekday } ${ rule.start_time }-${ rule.end_time }` )
		.sort()
		.join( '|' );
}

function staffBaseline( form: StaffFormState, wpUserId: number | null, serviceIds: number[], rules: RuleRow[] ): StaffBaseline {
	return { form, wpUserId, serviceIds: canonicalServiceIds( serviceIds ), rules: canonicalRules( rules ) };
}

/** Field-by-field like `ServicesScreen`'s `isDirty` - every compared value is a string, boolean or null, so `!==` is exact. */
function isStaffDirty(
	form: StaffFormState,
	wpUserId: number | null,
	serviceIds: number[],
	rules: RuleRow[],
	baseline: StaffBaseline
): boolean {
	return (
		form.name !== baseline.form.name ||
		form.email !== baseline.form.email ||
		form.status !== baseline.form.status ||
		wpUserId !== baseline.wpUserId ||
		canonicalServiceIds( serviceIds ) !== baseline.serviceIds ||
		canonicalRules( rules ) !== baseline.rules
	);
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
 * Both exceptions panels are backed by `useExceptions()` (`GET /admin/exceptions`, Task 16b
 * gap-filler): the business-wide panel calls it with no `resourceId` (business-wide rows only), the
 * per-resource panel calls it with the selected resource's id. Neither keeps its own
 * session-tracking state any more - `useAddException`/`useRemoveException` invalidate the matching
 * `useExceptions()` cache entry on success, so a reload (or another admin's edit, on next refetch)
 * is always reflected rather than only what THIS screen session has added or removed.
 */
export function StaffScreen() {
	const { addToast } = useToasts();
	const resourcesQuery = useResources();
	const servicesQuery = useServices();
	const saveResource = useSaveResource();
	const deleteResource = useDeleteResource();
	const addException = useAddException();
	const removeException = useRemoveException();

	// `selectedId` outlives the drawer deliberately: it is the list's highlight as well as the
	// editor's target, so the row just edited stays marked after the drawer closes. `editorOpen`
	// is its own flag - "a row is highlighted" and "the editor is up" stopped being one fact the
	// moment the editor could be dismissed on its own.
	const [ editorOpen, setEditorOpen ] = useState( false );
	const [ selectedId, setSelectedId ] = useState< number | null >( null );
	const [ form, setForm ] = useState< StaffFormState >( blankStaffForm() );
	const [ wpUserId, setWpUserId ] = useState< number | null >( null );
	const [ serviceIds, setServiceIds ] = useState< number[] >( [] );
	const [ rules, setRules ] = useState< RuleRow[] >( [] );
	const [ baseline, setBaseline ] = useState< StaffBaseline >( staffBaseline( blankStaffForm(), null, [], [] ) );
	const [ exceptionForm, setExceptionForm ] = useState< BlackoutFormState >( blankBlackoutForm() );
	const [ businessForm, setBusinessForm ] = useState< BlackoutFormState >( blankBlackoutForm() );
	const [ showInactive, setShowInactive ] = useState( false );
	// The two-step delete flow's own state (the `ServicesScreen` pair): which row a delete was
	// refused for (409 `referenced`, rendered as the inline deactivation offer), and whether the
	// styled confirm is stacked over the drawer right now - the flag `requestCloseEditor` reads.
	const [ deleteConflictId, setDeleteConflictId ] = useState< number | null >( null );
	const [ confirmDeleteOpen, setConfirmDeleteOpen ] = useState( false );

	const businessExceptionsQuery = useExceptions();
	// `selectedId ?? undefined` falls back to the business-wide query when nothing is selected - the
	// per-resource panel that consumes this is only rendered once `selected` is non-null, so that
	// fallback result is fetched (react-query dedupes it against `businessExceptionsQuery`'s own
	// identical key) but never actually displayed.
	const resourceExceptionsQuery = useExceptions( selectedId ?? undefined );

	const resources = resourcesQuery.data ?? [];
	// A VIEW filter over the full catalog `useResources()` returns (inactive rows included), not a
	// fetch filter - the same shape `ServicesScreen` uses, and for the same reason: without it a
	// deactivated staff member is unreachable, so the Status select that deactivated them (rendered
	// only for a row selected from this table) can never put them back. The `id === selectedId`
	// clause keeps the row being edited from vanishing the moment a deactivation's refetch lands -
	// under the open drawer, and after it closes, a row that disappears reads as a deletion the
	// admin never asked for.
	const visibleResources = resources.filter(
		( resource ) => showInactive || 'active' === resource.status || resource.id === selectedId
	);
	const inactiveCount = resources.filter( ( resource ) => 'inactive' === resource.status ).length;
	// Deliberately NOT kept in sync with `resourcesQuery.data` via an effect: react-query refetches
	// this list in the background (e.g. `refetchOnWindowFocus`), and an effect keyed on the selected
	// row would silently overwrite unsaved local edits (rules mid-build, a service just ticked) the
	// moment that refetch lands. `rules`/`serviceIds`/`wpUserId` are seeded ONLY by an explicit
	// `selectResource()` call (a row click, or a save's own `onSuccess` re-selecting the saved row) -
	// never by a background data change underneath an open, unsaved form.
	const selected = resources.find( ( resource ) => resource.id === selectedId ) ?? null;

	function selectResource( resource: Resource ): void {
		const nextForm = formFromResource( resource );
		const nextRules = rulesFromResource( resource );
		setSelectedId( resource.id );
		setForm( nextForm );
		setWpUserId( resource.wp_user_id );
		setServiceIds( resource.service_ids );
		setRules( nextRules );
		setBaseline( staffBaseline( nextForm, resource.wp_user_id, resource.service_ids, nextRules ) );
		// `exceptionForm` is deliberately left alone: a save's `onSuccess` funnels through here, and
		// wiping a half-typed blackout date because an unrelated rename was saved would be this
		// screen discarding input nobody dismissed.
		setDeleteConflictId( null );
		setEditorOpen( true );
	}

	function startNew(): void {
		setSelectedId( null );
		setForm( blankStaffForm() );
		setWpUserId( null );
		setServiceIds( [] );
		setRules( [] );
		setBaseline( staffBaseline( blankStaffForm(), null, [], [] ) );
		setDeleteConflictId( null );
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
		if ( confirmDeleteOpen ) {
			return;
		}
		const dirty = isStaffDirty( form, wpUserId, serviceIds, rules, baseline ) || isBlackoutFormDirty( exceptionForm );
		if ( dirty && ! window.confirm( __( 'Discard unsaved changes to this staff member?', 'reservant' ) ) ) {
			return;
		}
		setEditorOpen( false );
	}

	function toggleService( serviceId: number, checked: boolean ): void {
		setServiceIds( ( current ) => ( checked ? [ ...current, serviceId ] : current.filter( ( id ) => id !== serviceId ) ) );
	}

	function addRule( weekday: number ): void {
		setRules( ( current ) => [ ...current, { key: newRuleKey(), weekday, start_time: '09:00', end_time: '17:00' } ] );
	}

	function removeRule( key: string ): void {
		setRules( ( current ) => current.filter( ( rule ) => rule.key !== key ) );
	}

	function changeRule( key: string, patch: Partial< Pick< RuleRow, 'start_time' | 'end_time' > > ): void {
		setRules( ( current ) => current.map( ( rule ) => ( rule.key === key ? { ...rule, ...patch } : rule ) ) );
	}

	function handleSave(): void {
		saveResource.mutate(
			{
				id: selectedId ?? undefined,
				name: form.name,
				email: '' === form.email.trim() ? null : form.email,
				wp_user_id: wpUserId,
				status: form.status,
				service_ids: serviceIds,
				rules: rules.map( ( rule ) => ( { weekday: rule.weekday, start_time: rule.start_time, end_time: rule.end_time } ) ),
			},
			{
				onSuccess: ( saved ) => {
					addToast( __( 'Staff member saved.', 'reservant' ) );
					// The drawer stays open (see the class docblock); `selectResource` re-seeds the
					// form AND the baseline from the server's answer, so what is on screen is what
					// is stored and an immediate close never prompts.
					selectResource( saved );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function handleDelete(): void {
		if ( null === selectedId ) {
			return;
		}
		setConfirmDeleteOpen( false );
		const id = selectedId;
		deleteResource.mutate( id, {
			onSuccess: () => {
				addToast( __( 'Staff member deleted.', 'reservant' ) );
				// Deletion is the one save-shaped action after which the stay-open rule makes no
				// sense: the record the drawer was editing no longer exists, so the drawer closes
				// and the selection clears rather than highlighting a row that is gone.
				setSelectedId( null );
				setEditorOpen( false );
			},
			onError: ( error ) => {
				if ( isReferencedConflict( error ) ) {
					setDeleteConflictId( id );
					return;
				}
				addToast( errorMessage( error ), 'error' );
			},
		} );
	}

	/**
	 * The 409 way forward: `PUT { status: 'inactive' }`, which the referenced-delete guard never
	 * blocks. Unlike a plain save this CLOSES the drawer (the `ServicesScreen` rule rather than
	 * this screen's stay-open one): deactivation ends the errand the delete began - the admin is
	 * leaving this record, not onboarding it - and the outcome reads in the list, where the kept
	 * selection (the view filter's `id === selectedId` clause) holds the now-inactive row visible
	 * instead of letting it vanish like the deletion that was just refused.
	 */
	function handleDeactivateInstead(): void {
		if ( null === selectedId ) {
			return;
		}
		saveResource.mutate(
			{ id: selectedId, status: 'inactive' },
			{
				onSuccess: () => {
					addToast( __( 'Staff member deactivated. They stay listed under "Show inactive staff".', 'reservant' ) );
					setDeleteConflictId( null );
					setEditorOpen( false );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function exceptionPayload( blackout: BlackoutFormState, resourceId: number | null ): ExceptionInput {
		return {
			resourceId,
			date: blackout.date,
			start_time: blackout.closedAllDay ? undefined : blackout.startTime,
			end_time: blackout.closedAllDay ? undefined : blackout.endTime,
			reason: '' === blackout.reason.trim() ? undefined : blackout.reason,
		};
	}

	function handleAddResourceException(): void {
		if ( null === selectedId ) {
			return;
		}
		addException.mutate( exceptionPayload( exceptionForm, selectedId ), {
			onSuccess: () => {
				addToast( __( 'Blackout date added.', 'reservant' ) );
				setExceptionForm( blankBlackoutForm() );
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	function handleRemoveResourceException( exception: AvailabilityExceptionListItem ): void {
		if ( null === selectedId ) {
			return;
		}
		removeException.mutate(
			{
				resourceId: selectedId,
				date: exception.date,
				start_time: exception.start_time ?? undefined,
				end_time: exception.end_time ?? undefined,
			},
			{
				onSuccess: () => addToast( __( 'Blackout date removed.', 'reservant' ) ),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function handleAddBusinessBlackout(): void {
		addException.mutate( exceptionPayload( businessForm, null ), {
			onSuccess: () => {
				addToast( __( 'Business-wide blackout added.', 'reservant' ) );
				setBusinessForm( blankBlackoutForm() );
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	function handleRemoveBusinessBlackout( exception: AvailabilityExceptionListItem ): void {
		removeException.mutate(
			{
				resourceId: null,
				date: exception.date,
				start_time: exception.start_time ?? undefined,
				end_time: exception.end_time ?? undefined,
			},
			{
				onSuccess: () => addToast( __( 'Business-wide blackout removed.', 'reservant' ) ),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	const canSave = '' !== form.name.trim();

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
				<Modal
					title={ null === selectedId ? __( 'New staff member', 'reservant' ) : __( 'Edit staff member', 'reservant' ) }
					onRequestClose={ requestCloseEditor }
					variant="drawer"
					// Save alone is pinned - no paired "Cancel", because this drawer outlives its
					// saves (the SeatMaps rule): after the first one lands that word would promise
					// an undo it cannot deliver. The header's X and Escape are the honest ways out.
					// Delete is deliberately not pinned here either (the ServicesScreen ruling): a
					// destructive control permanently seated next to the primary invites the worst
					// misclick this screen has, and its 409-conflict answer renders inline in the
					// body where Delete itself lives, so the two halves of that flow stay adjacent.
					footer={
						<Button variant="primary" disabled={ ! canSave } isBusy={ saveResource.isPending } onClick={ handleSave }>
							{ __( 'Save staff member', 'reservant' ) }
						</Button>
					}
				>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Name', 'reservant' ) }
						value={ form.name }
						onChange={ ( value ) => setForm( ( current ) => ( { ...current, name: value } ) ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="email"
						label={ __( 'Email', 'reservant' ) }
						value={ form.email }
						onChange={ ( value ) => setForm( ( current ) => ( { ...current, email: value } ) ) }
					/>
					<WpUserLinkControl wpUserId={ wpUserId } onChange={ setWpUserId } />

					{ null !== selectedId && (
						<SelectControl
							__next40pxDefaultSize
							__nextHasNoMarginBottom
							label={ __( 'Status', 'reservant' ) }
							value={ form.status }
							options={ [
								{ label: __( 'Active', 'reservant' ), value: 'active' },
								{ label: __( 'Inactive', 'reservant' ), value: 'inactive' },
							] }
							onChange={ ( value ) => setForm( ( current ) => ( { ...current, status: value as Resource[ 'status' ] } ) ) }
						/>
					) }

					<h3>{ __( 'Services performed', 'reservant' ) }</h3>
					<ServicesChecklist services={ servicesQuery.data ?? [] } selectedIds={ serviceIds } onToggle={ toggleService } />

					<h3>{ __( 'Weekly availability', 'reservant' ) }</h3>
					<WeeklyRulesEditor rules={ rules } onAdd={ addRule } onRemove={ removeRule } onChange={ changeRule } />

					{ null !== selected && (
						<>
							<h3>{ __( 'Exceptions (this staff member)', 'reservant' ) }</h3>
							{ resourceExceptionsQuery.isError && (
								<Notice status="error" isDismissible={ false }>
									{ __( 'Could not load this staff member\'s blackout dates.', 'reservant' ) }
								</Notice>
							) }
							<ExceptionsList
								title={ __( 'Blackout dates', 'reservant' ) }
								exceptions={ resourceExceptionsQuery.data ?? [] }
								onDelete={ handleRemoveResourceException }
								isBusy={ removeException.isPending }
								isLoading={ resourceExceptionsQuery.isLoading }
							/>
							<AddExceptionForm
								form={ exceptionForm }
								onChange={ ( patch ) => setExceptionForm( ( current ) => ( { ...current, ...patch } ) ) }
								onSubmit={ handleAddResourceException }
								isBusy={ addException.isPending }
							/>
						</>
					) }

					{ null !== selectedId && (
						<Button variant="secondary" isDestructive isBusy={ deleteResource.isPending } onClick={ () => setConfirmDeleteOpen( true ) }>
							{ __( 'Delete staff member', 'reservant' ) }
						</Button>
					) }

					{ deleteConflictId === selectedId && null !== selectedId && (
						<Notice status="warning" isDismissible={ false }>
							{ __( 'This staff member is still named by existing bookings and cannot be deleted.', 'reservant' ) }
							{ ' ' }
							<Button variant="link" onClick={ handleDeactivateInstead }>
								{ __( 'Deactivate them instead.', 'reservant' ) }
							</Button>
						</Notice>
					) }
				</Modal>
			) }

			{ /* Stacking is the stylesheet's ruling, not this file's: `.rv-overlay--centre`
			     declares `z(modal)`, above the drawer's `z(drawer)`, so this confirm paints on
			     top wherever it renders - it no longer rents its place from sibling order. */ }
			{ confirmDeleteOpen && (
				<Modal title={ __( 'Delete staff member?', 'reservant' ) } onRequestClose={ () => setConfirmDeleteOpen( false ) }>
					<p>{ __( 'This cannot be undone. Their weekly hours and blackout dates are removed with them.', 'reservant' ) }</p>
					<Button variant="primary" isDestructive onClick={ handleDelete }>
						{ __( 'Delete', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setConfirmDeleteOpen( false ) }>
						{ __( 'Cancel', 'reservant' ) }
					</Button>
				</Modal>
			) }

			<div className="rv-stack rv-stack--tight" data-testid="staff-business-blackouts">
				<h2>{ __( 'Business-wide blackouts', 'reservant' ) }</h2>
				{ businessExceptionsQuery.isError && (
					<Notice status="error" isDismissible={ false }>
						{ __( 'Could not load business-wide blackout dates.', 'reservant' ) }
					</Notice>
				) }
				<ExceptionsList
					title={ __( 'Blackout dates', 'reservant' ) }
					exceptions={ businessExceptionsQuery.data ?? [] }
					onDelete={ handleRemoveBusinessBlackout }
					isBusy={ removeException.isPending }
					isLoading={ businessExceptionsQuery.isLoading }
				/>
				<AddExceptionForm
					form={ businessForm }
					onChange={ ( patch ) => setBusinessForm( ( current ) => ( { ...current, ...patch } ) ) }
					onSubmit={ handleAddBusinessBlackout }
					isBusy={ addException.isPending }
				/>
			</div>
		</div>
	);
}

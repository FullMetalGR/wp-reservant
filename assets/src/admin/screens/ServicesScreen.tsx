import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, Modal, Notice, SelectControl, Spinner, TextControl, TextareaControl } from '../components/ui';
import { bootConfig } from '../boot';
import { isReferencedConflict } from '../api/client';
import { useDeleteService, useSaveService, useSeatMaps, useServices } from '../api/queries';
import type { ApprovalTimeout, PaymentMode, Service, ServiceType } from '../api/types';
import { RowSelectButton } from '../components/RowSelectButton';
import { useToasts } from '../components/Toasts';
import { errorMessage } from '../../shared';

const TYPE_OPTIONS: { value: ServiceType; label: string }[] = [
	{ value: 'appointment', label: __( 'Appointment', 'reservant' ) },
	{ value: 'event', label: __( 'Event', 'reservant' ) },
];

const PAYMENT_MODE_OPTIONS: { value: PaymentMode; label: string }[] = [
	{ value: 'free', label: __( 'Free', 'reservant' ) },
	{ value: 'online', label: __( 'Online', 'reservant' ) },
	{ value: 'onsite', label: __( 'On-site', 'reservant' ) },
];

const APPROVAL_TIMEOUT_OPTIONS: { value: ApprovalTimeout; label: string }[] = [
	{ value: 'expire', label: __( 'Expire the booking', 'reservant' ) },
	{ value: 'auto_approve', label: __( 'Auto-approve', 'reservant' ) },
];

/** The editable form fields, string/boolean at the input layer - parsed to the wire's numeric types only on save. */
interface ServiceFormState {
	name: string;
	description: string;
	type: ServiceType;
	durationMin: string;
	processingTimeMin: string;
	bufferBeforeMin: string;
	bufferAfterMin: string;
	capacity: string;
	seatMapId: string;
	priceMinor: string;
	currency: string;
	paymentMode: PaymentMode;
	requiresApproval: boolean;
	approvalHoldHours: string;
	onApprovalTimeout: ApprovalTimeout;
	cancelWindowHours: string;
	rescheduleWindowHours: string;
	leadTimeMin: string;
	horizonDays: string;
	status: Service[ 'status' ];
}

function blankForm( currency: string ): ServiceFormState {
	return {
		name: '',
		description: '',
		type: 'appointment',
		durationMin: '30',
		processingTimeMin: '0',
		bufferBeforeMin: '0',
		bufferAfterMin: '0',
		capacity: '1',
		seatMapId: '',
		priceMinor: '0',
		currency,
		paymentMode: 'onsite',
		requiresApproval: false,
		approvalHoldHours: '48',
		onApprovalTimeout: 'expire',
		cancelWindowHours: '24',
		rescheduleWindowHours: '24',
		leadTimeMin: '0',
		horizonDays: '60',
		status: 'active',
	};
}

function formFromService( service: Service ): ServiceFormState {
	return {
		name: service.name,
		description: service.description,
		type: service.type,
		durationMin: String( service.duration_min ),
		processingTimeMin: String( service.processing_time_min ),
		bufferBeforeMin: String( service.buffer_before_min ),
		bufferAfterMin: String( service.buffer_after_min ),
		capacity: String( service.capacity ),
		seatMapId: null === service.seat_map_id ? '' : String( service.seat_map_id ),
		priceMinor: String( service.price_minor ),
		currency: service.currency,
		paymentMode: service.payment_mode,
		requiresApproval: service.requires_approval,
		approvalHoldHours: String( service.approval_hold_hours ),
		onApprovalTimeout: service.on_approval_timeout,
		cancelWindowHours: String( service.cancel_window_hours ),
		rescheduleWindowHours: String( service.reschedule_window_hours ),
		leadTimeMin: String( service.lead_time_min ),
		horizonDays: String( service.horizon_days ),
		status: service.status,
	};
}

/** `int(value)` for a control whose `onChange` only ever hands back digit-only text (`type="number"`); `''`/garbage folds to 0 rather than `NaN` leaking into the request body. */
function toInt( value: string ): number {
	const parsed = parseInt( value, 10 );
	return Number.isNaN( parsed ) ? 0 : parsed;
}

/** Everything `ServicesAdminController::FIELDS` accepts, built from the form state - `seat_map_id` folds a blank select back to `null`. */
function toPatch( form: ServiceFormState ): Record< string, unknown > {
	return {
		name: form.name,
		description: form.description,
		type: form.type,
		duration_min: toInt( form.durationMin ),
		processing_time_min: toInt( form.processingTimeMin ),
		buffer_before_min: toInt( form.bufferBeforeMin ),
		buffer_after_min: toInt( form.bufferAfterMin ),
		capacity: toInt( form.capacity ),
		seat_map_id: '' === form.seatMapId ? null : toInt( form.seatMapId ),
		price_minor: toInt( form.priceMinor ),
		currency: form.currency.toUpperCase(),
		payment_mode: form.paymentMode,
		requires_approval: form.requiresApproval,
		approval_hold_hours: toInt( form.approvalHoldHours ),
		on_approval_timeout: form.onApprovalTimeout,
		cancel_window_hours: toInt( form.cancelWindowHours ),
		reschedule_window_hours: toInt( form.rescheduleWindowHours ),
		lead_time_min: toInt( form.leadTimeMin ),
		horizon_days: toInt( form.horizonDays ),
		status: form.status,
	};
}

/**
 * Whether the editor holds input the loaded record does not - the thing a dismissed drawer would
 * throw away. Field-by-field rather than a serialized comparison, so equality never depends on the
 * two objects happening to carry their keys in the same order; every field is a string or boolean,
 * so `!==` is exact.
 */
function isDirty( form: ServiceFormState, baseline: ServiceFormState ): boolean {
	return ( Object.keys( baseline ) as ( keyof ServiceFormState )[] ).some( ( key ) => form[ key ] !== baseline[ key ] );
}

interface ServicesTableProps {
	services: Service[];
	selectedId: number | null;
	onSelect: ( service: Service ) => void;
}

function ServicesTable( { services, selectedId, onSelect }: ServicesTableProps ) {
	if ( 0 === services.length ) {
		return (
			<div className="rv-panel rv-empty">
				<p className="rv-empty__title">{ __( 'No services yet', 'reservant' ) }</p>
				<p>{ __( 'A service is the thing a customer books. Add the first one with "New service".', 'reservant' ) }</p>
			</div>
		);
	}

	return (
		<div className="rv-tablewrap">
			<table className="rv-table">
				<thead>
					<tr>
						{ /* The id is what the block's appearance panel and the shortcode's
						     service="" attribute ask for - this table is the one place an owner
						     can read it (Task 17). */ }
						<th>{ __( 'ID', 'reservant' ) }</th>
						<th>{ __( 'Name', 'reservant' ) }</th>
						<th>{ __( 'Type', 'reservant' ) }</th>
						<th>{ __( 'Duration/Capacity', 'reservant' ) }</th>
						<th>{ __( 'Status', 'reservant' ) }</th>
					</tr>
				</thead>
				<tbody>
					{ services.map( ( service ) => (
						<tr
							key={ service.id }
							className={
								service.id === selectedId ? 'rv-table__row--pick rv-table__row--selected' : 'rv-table__row--pick'
							}
							onClick={ () => onSelect( service ) }
						>
							<td className="rv-num">{ service.id }</td>
							<td>
								<RowSelectButton
									label={ service.name }
									isSelected={ service.id === selectedId }
									onSelect={ () => onSelect( service ) }
								/>
							</td>
							<td>{ 'appointment' === service.type ? __( 'Appointment', 'reservant' ) : __( 'Event', 'reservant' ) }</td>
							<td>{ 'appointment' === service.type ? `${ service.duration_min } min` : service.capacity }</td>
							<td>
								<span className={ 'active' === service.status ? 'rv-chip rv-chip--live' : 'rv-chip rv-chip--past' }>
									{ 'active' === service.status ? __( 'Active', 'reservant' ) : __( 'Inactive', 'reservant' ) }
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
 * The service catalog screen (Task 16 brief): a table plus an edit form covering every
 * `ServicesAdminController::FIELDS` column, an appointment/event conditional split (`duration_min`
 * only for an appointment, `capacity`/`seat_map_id` only for an event), a duration stepper in
 * `granularityMin` multiples (`ServicesAdminController::validateBusinessRules()`'s own rule - a
 * server-side 400 catches anything this stepper cannot prevent, e.g. a pasted value), and a
 * delete-or-deactivate flow: deleting a service the booking history still references answers 409
 * `referenced`, rendered here as an inline suggestion to deactivate instead (`PUT {status:
 * 'inactive'}`, which the guard never blocks).
 *
 * The form lives in a right-hand drawer (the `BookingDrawer` pattern), not below the table. With a
 * real catalog on screen - eight services on the pilot site - the old below-the-table form sat
 * past a full scroll of rows, so clicking a row changed nothing the admin could see, and reaching
 * Save meant scrolling past everything twice. The drawer opens where the eye already is, pins Save
 * in its footer so a long form cannot scroll the primary action away, and closes on success so the
 * list - the visible record of what the save did - is what the admin lands back on.
 *
 * "Show inactive services" is what keeps the deactivate suggestion from being a one-way door. The
 * table shows active rows by default (the working set), but the list itself is the full catalog -
 * so a deactivated service can be listed, selected, and flipped back to Active through the same
 * Status select that deactivated it. Without the toggle the row was simply gone: no filter, no
 * affordance, and the Status select is only rendered for a row that has been selected from this
 * very table.
 */
export function ServicesScreen() {
	const { currency, granularityMin } = bootConfig();
	const { addToast } = useToasts();
	const servicesQuery = useServices();
	const seatMapsQuery = useSeatMaps();
	const saveService = useSaveService();
	const deleteService = useDeleteService();

	// `selectedId` outlives the drawer deliberately: it is the list's highlight as well as the
	// editor's target, so the row just edited stays marked after the drawer closes - the lasting
	// visible feedback a form that lived below the table never gave. `editorOpen` is therefore its
	// own flag: "a row is highlighted" and "the editor is up" stopped being the same fact the
	// moment the editor could close on its own.
	const [ editorOpen, setEditorOpen ] = useState( false );
	const [ selectedId, setSelectedId ] = useState< number | null >( null );
	const [ form, setForm ] = useState< ServiceFormState >( blankForm( currency ) );
	// What the drawer opened with - the reference `isDirty` compares against before letting a
	// dismissal throw the form away.
	const [ baseline, setBaseline ] = useState< ServiceFormState >( blankForm( currency ) );
	const [ deleteConflictId, setDeleteConflictId ] = useState< number | null >( null );
	const [ confirmDeleteOpen, setConfirmDeleteOpen ] = useState( false );
	const [ showInactive, setShowInactive ] = useState( false );

	const allServices = servicesQuery.data ?? [];
	// `useServices()` returns the full catalog, inactive rows included - this is a VIEW filter, not a
	// fetch filter, which is what makes "Show inactive" instant and what makes a deactivated service
	// reachable (and so reactivatable) at all. The `id === selectedId` clause survives the move to a
	// drawer: the drawer closes the moment a save lands, and without the clause the row a deactivate
	// just touched would vanish from the list in the same instant - which reads as a deletion, when
	// the admin asked for anything but one. It also keeps the row under the open drawer while a
	// deactivation's refetch lands, same as it kept it under the old inline form.
	const services = allServices.filter(
		( service ) => showInactive || 'active' === service.status || service.id === selectedId
	);
	const inactiveCount = allServices.filter( ( service ) => 'inactive' === service.status ).length;

	function patchForm( fields: Partial< ServiceFormState > ): void {
		setForm( ( current ) => ( { ...current, ...fields } ) );
	}

	function selectService( service: Service ): void {
		setSelectedId( service.id );
		setForm( formFromService( service ) );
		setBaseline( formFromService( service ) );
		setDeleteConflictId( null );
		setEditorOpen( true );
	}

	function startNew(): void {
		setSelectedId( null );
		setForm( blankForm( currency ) );
		setBaseline( blankForm( currency ) );
		setDeleteConflictId( null );
		setEditorOpen( true );
	}

	/**
	 * Every user-initiated way out of the drawer - Escape, backdrop, the X, the footer Cancel -
	 * funnels through here. Two guards:
	 *
	 * The delete confirm is its own `Modal`, and every `Modal` listens for Escape on the document,
	 * so one keypress would otherwise dismiss the confirm AND the drawer under it - taking the form
	 * the admin was still inside along with it. While the confirm is up, the drawer ignores close
	 * requests; the confirm's own listener still runs and closes just itself.
	 *
	 * A drawer dismisses on Escape and backdrop clicks - accidents the old always-on-screen form
	 * could not have, so half-typed input must not be discarded silently. `window.confirm` rather
	 * than a third styled overlay: a styled prompt would stack another Escape listener and re-enter
	 * the exact problem the first guard exists for, and the native dialog is truly synchronous, so
	 * nothing can dismiss the drawer while the question is open.
	 */
	function requestCloseEditor(): void {
		if ( confirmDeleteOpen ) {
			return;
		}
		if ( isDirty( form, baseline ) && ! window.confirm( __( 'Discard unsaved changes to this service?', 'reservant' ) ) ) {
			return;
		}
		setEditorOpen( false );
	}

	function handleSave(): void {
		saveService.mutate(
			{ id: selectedId ?? undefined, ...toPatch( form ) },
			{
				onSuccess: ( saved ) => {
					addToast( __( 'Service saved.', 'reservant' ) );
					// The drawer closes on success: this form is a one-shot property sheet with
					// nothing to iterate on inside it, and the saved result reads in the LIST -
					// which the drawer covers. Selection moves to the saved row (a create gets a
					// real id here), so the list comes back with the touched row highlighted.
					setSelectedId( saved.id );
					setEditorOpen( false );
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
		deleteService.mutate( id, {
			onSuccess: () => {
				addToast( __( 'Service deleted.', 'reservant' ) );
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

	function handleDeactivateInstead(): void {
		if ( null === selectedId ) {
			return;
		}
		saveService.mutate(
			{ id: selectedId, status: 'inactive' },
			{
				onSuccess: () => {
					addToast( __( 'Service deactivated. It stays listed under "Show inactive services".', 'reservant' ) );
					setDeleteConflictId( null );
					// Same close-on-success rule as a plain save; the kept selection is what holds
					// the now-inactive row in the list (the filter's `id === selectedId` clause),
					// so the outcome the admin chose is visible rather than a vanished row.
					setEditorOpen( false );
				},
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	const canSave = '' !== form.name.trim();

	return (
		<div className="rv-stack">
			{ servicesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load services.', 'reservant' ) }
				</Notice>
			) }
			{ servicesQuery.isLoading && <Spinner /> }

			<Button variant="primary" onClick={ startNew }>
				{ __( 'New service', 'reservant' ) }
			</Button>

			<CheckboxControl
				__nextHasNoMarginBottom
				label={ sprintf(
					/* translators: %d: how many inactive services exist. */
					__( 'Show inactive services (%d)', 'reservant' ),
					inactiveCount
				) }
				checked={ showInactive }
				onChange={ setShowInactive }
			/>

			<ServicesTable services={ services } selectedId={ selectedId } onSelect={ selectService } />

			{ editorOpen && (
				<Modal
					title={ null === selectedId ? __( 'New service', 'reservant' ) : __( 'Edit service', 'reservant' ) }
					onRequestClose={ requestCloseEditor }
					variant="drawer"
					// Save is the one action the drawer exists for, so it is pinned; everything
					// else may scroll. Delete is deliberately NOT here: a destructive control
					// permanently seated next to the primary invites the worst misclick this
					// screen has, and its 409-conflict answer renders inline where Delete itself
					// lives, so the two halves of that flow stay adjacent.
					footer={
						<>
							<Button variant="primary" disabled={ ! canSave } isBusy={ saveService.isPending } onClick={ handleSave }>
								{ __( 'Save service', 'reservant' ) }
							</Button>
							<Button variant="tertiary" onClick={ requestCloseEditor }>
								{ __( 'Cancel', 'reservant' ) }
							</Button>
						</>
					}
				>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Name', 'reservant' ) }
						value={ form.name }
						onChange={ ( value ) => patchForm( { name: value } ) }
					/>
					<TextareaControl
						__nextHasNoMarginBottom
						label={ __( 'Description', 'reservant' ) }
						help={ __( 'Shown to customers choosing this service in the booking widget.', 'reservant' ) }
						value={ form.description }
						onChange={ ( value ) => patchForm( { description: value } ) }
					/>
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Type', 'reservant' ) }
						value={ form.type }
						options={ TYPE_OPTIONS }
						onChange={ ( value ) => patchForm( { type: value as ServiceType } ) }
					/>

					{ 'appointment' === form.type && (
						<TextControl
							__next40pxDefaultSize
							__nextHasNoMarginBottom
							type="number"
							label={ __( 'Duration (minutes)', 'reservant' ) }
							help={ __( 'Must be a multiple of the slot granularity.', 'reservant' ) }
							step={ granularityMin }
							min={ granularityMin }
							value={ form.durationMin }
							onChange={ ( value ) => patchForm( { durationMin: value } ) }
						/>
					) }

					{ 'event' === form.type && (
						<>
							<TextControl
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								type="number"
								min={ 0 }
								label={ __( 'Capacity', 'reservant' ) }
								help={ __( 'Ignored once a seat map is chosen below - capacity is then derived from the grid.', 'reservant' ) }
								value={ form.capacity }
								onChange={ ( value ) => patchForm( { capacity: value } ) }
							/>
							<SelectControl
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								label={ __( 'Seat map', 'reservant' ) }
								value={ form.seatMapId }
								options={ [
									{ label: __( 'None (plain capacity)', 'reservant' ), value: '' },
									...( seatMapsQuery.data ?? [] ).map( ( map ) => ( { label: map.name, value: String( map.id ) } ) ),
								] }
								onChange={ ( value ) => patchForm( { seatMapId: value } ) }
							/>
						</>
					) }

					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Processing time (minutes)', 'reservant' ) }
						value={ form.processingTimeMin }
						onChange={ ( value ) => patchForm( { processingTimeMin: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Buffer before (minutes)', 'reservant' ) }
						value={ form.bufferBeforeMin }
						onChange={ ( value ) => patchForm( { bufferBeforeMin: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Buffer after (minutes)', 'reservant' ) }
						value={ form.bufferAfterMin }
						onChange={ ( value ) => patchForm( { bufferAfterMin: value } ) }
					/>

					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Price (minor units)', 'reservant' ) }
						help={ __( 'e.g. 2500 for 25.00.', 'reservant' ) }
						value={ form.priceMinor }
						onChange={ ( value ) => patchForm( { priceMinor: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Currency', 'reservant' ) }
						maxLength={ 3 }
						value={ form.currency }
						onChange={ ( value ) => patchForm( { currency: value.toUpperCase() } ) }
					/>
					<SelectControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Payment mode', 'reservant' ) }
						value={ form.paymentMode }
						options={ PAYMENT_MODE_OPTIONS }
						onChange={ ( value ) => patchForm( { paymentMode: value as PaymentMode } ) }
					/>

					<CheckboxControl
						__nextHasNoMarginBottom
						label={ __( 'Requires approval', 'reservant' ) }
						checked={ form.requiresApproval }
						onChange={ ( value ) => patchForm( { requiresApproval: value } ) }
					/>

					{ form.requiresApproval && (
						<>
							<TextControl
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								type="number"
								min={ 0 }
								label={ __( 'Approval hold (hours)', 'reservant' ) }
								value={ form.approvalHoldHours }
								onChange={ ( value ) => patchForm( { approvalHoldHours: value } ) }
							/>
							<SelectControl
								__next40pxDefaultSize
								__nextHasNoMarginBottom
								label={ __( 'When the approval hold expires', 'reservant' ) }
								value={ form.onApprovalTimeout }
								options={ APPROVAL_TIMEOUT_OPTIONS }
								onChange={ ( value ) => patchForm( { onApprovalTimeout: value as ApprovalTimeout } ) }
							/>
						</>
					) }

					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Cancel window (hours)', 'reservant' ) }
						value={ form.cancelWindowHours }
						onChange={ ( value ) => patchForm( { cancelWindowHours: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Reschedule window (hours)', 'reservant' ) }
						value={ form.rescheduleWindowHours }
						onChange={ ( value ) => patchForm( { rescheduleWindowHours: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Lead time (minutes)', 'reservant' ) }
						value={ form.leadTimeMin }
						onChange={ ( value ) => patchForm( { leadTimeMin: value } ) }
					/>
					<TextControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						type="number"
						min={ 0 }
						label={ __( 'Booking horizon (days)', 'reservant' ) }
						value={ form.horizonDays }
						onChange={ ( value ) => patchForm( { horizonDays: value } ) }
					/>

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
							onChange={ ( value ) => patchForm( { status: value as Service[ 'status' ] } ) }
						/>
					) }

					{ null !== selectedId && (
						<Button variant="secondary" isDestructive isBusy={ deleteService.isPending } onClick={ () => setConfirmDeleteOpen( true ) }>
							{ __( 'Delete service', 'reservant' ) }
						</Button>
					) }

					{ deleteConflictId === selectedId && null !== selectedId && (
						<Notice status="warning" isDismissible={ false }>
							{ __( 'This service is still used by existing bookings and cannot be deleted.', 'reservant' ) }
							{ ' ' }
							<Button variant="link" onClick={ handleDeactivateInstead }>
								{ __( 'Deactivate it instead.', 'reservant' ) }
							</Button>
						</Notice>
					) }
				</Modal>
			) }

			{ /* Stacking is the stylesheet's ruling, not this file's: `.rv-overlay--centre`
			     declares `z(modal)`, above the drawer's `z(drawer)`, so this confirm paints on
			     top wherever it renders - it no longer rents its place from sibling order. */ }
			{ confirmDeleteOpen && (
				<Modal title={ __( 'Delete service?', 'reservant' ) } onRequestClose={ () => setConfirmDeleteOpen( false ) }>
					<p>{ __( 'This cannot be undone.', 'reservant' ) }</p>
					<Button variant="primary" isDestructive onClick={ handleDelete }>
						{ __( 'Delete', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setConfirmDeleteOpen( false ) }>
						{ __( 'Cancel', 'reservant' ) }
					</Button>
				</Modal>
			) }
		</div>
	);
}

import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { Button, Modal, Notice, Spinner, TextareaControl } from '../components/ui';
import type { UseMutationResult } from '@tanstack/react-query';
import { bootConfig } from '../boot';
import { formatWhen } from '../format';
import { useApprove, useBooking, useCancelBooking, useOutcome, useReject, useResources } from '../api/queries';
import type { BookingDetail, BookingStatus, BookingSummary } from '../api/types';
import { isEventItems, staffFilterShown } from './bookings/filterRules';
import { useToasts } from '../components/Toasts';
import { errorMessage, formatMoney } from '../../shared';

/** Every booking hold class plus `confirmed` - Cancel is offered on all four. */
const CANCELLABLE_STATUSES: readonly BookingStatus[] = [ 'pending', 'awaiting_approval', 'awaiting_payment', 'confirmed' ];

/**
 * Approve/reject route on `reservant_approve_bookings` ALONE (`AdminGuard::approveBookings()`,
 * `AdminRoutes.php`'s own docblock: "approve/reject only need `reservant_approve_bookings`") -
 * `reservant_manage_bookings` does NOT imply it. A caller who holds manage without approve (e.g. a
 * custom "booking manager" role built with a role editor) must not see a button that 403s.
 */
function canDecide( caps: string[], status: BookingStatus ): boolean {
	return 'awaiting_approval' === status && caps.includes( 'reservant_approve_bookings' );
}

/** Cancel is a manager override (`BookingsAdminController::cancel()` is manage-gated outright). */
function canCancel( caps: string[], status: BookingStatus ): boolean {
	return caps.includes( 'reservant_manage_bookings' ) && CANCELLABLE_STATUSES.includes( status );
}

/** Completed/No-show only make sense once the booking is confirmed AND its own start has passed. */
function canMarkOutcome( caps: string[], status: BookingStatus, started: boolean ): boolean {
	return caps.includes( 'reservant_manage_bookings' ) && 'confirmed' === status && started;
}

/**
 * `*_utc` fields are a `DATETIME` column, always `Y-m-d H:i:s` (occasionally `Y-m-dTH:i:s` on a
 * hand-built fixture) - never a bare `Date(str)` parse (the space-separated MySQL form is not part
 * of the ECMAScript-guaranteed grammar, `shared/time.ts`'s own `parseUtc` docblock explains why), but
 * once normalized to `Y-m-dTH:i:sZ` it is exactly that grammar, so every engine parses it alike.
 */
function parseUtcInstant( value: string ): number {
	return new Date( `${ value.replace( ' ', 'T' ).replace( 'Z', '' ) }Z` ).getTime();
}

/** The booking's own start is its earliest item's - chain segments run forward in time. */
function hasStarted( booking: BookingDetail, now: number = Date.now() ): boolean {
	if ( 0 === booking.items.length ) {
		return false;
	}
	return Math.min( ...booking.items.map( ( item ) => parseUtcInstant( item.start_utc ) ) ) <= now;
}

const STATUS_LABELS: Record< BookingStatus, () => string > = {
	pending: () => __( 'Pending', 'reservant' ),
	awaiting_approval: () => __( 'Awaiting approval', 'reservant' ),
	awaiting_payment: () => __( 'Awaiting payment', 'reservant' ),
	confirmed: () => __( 'Confirmed', 'reservant' ),
	completed: () => __( 'Completed', 'reservant' ),
	no_show: () => __( 'No-show', 'reservant' ),
	cancelled: () => __( 'Cancelled', 'reservant' ),
	rejected: () => __( 'Rejected', 'reservant' ),
	expired: () => __( 'Expired', 'reservant' ),
};

/**
 * The translated status label - the single source both `BookingDetailBody` (below) and
 * `BookingsScreen`'s table use, so the same value never reads translated in one place and as the
 * raw enum in the other. Falls back to the raw value for anything `STATUS_LABELS` does not
 * recognize: `status` is typed as the closed `BookingStatus` union, but the wire is not statically
 * guaranteed to match it (a backend enum addition the frontend has not caught up to yet), so an
 * unrecognized value degrades to plain text rather than throwing.
 */
export function statusLabel( status: BookingStatus ): string {
	const label = STATUS_LABELS[ status ];
	return undefined === label ? status : label();
}

/**
 * The chip a status wears.
 *
 * There are nine of these and hue alone cannot separate nine things - not for anybody, and
 * certainly not for the roughly one person in twelve who cannot tell some of them apart at all. So
 * the chip carries the state in its SHAPE first: dashed for anything provisional, a round marker
 * for settled history, a square one for anything live. Colour agrees with the shape; it never
 * carries the meaning on its own. See `_patterns.scss`.
 */
export function statusChipClass( status: BookingStatus ): string {
	switch ( status ) {
		case 'confirmed':
			return 'rv-chip rv-chip--live';
		// The only state blocked on the operator, and the only one allowed to shout.
		case 'awaiting_approval':
			return 'rv-chip rv-chip--attention';
		// Nothing is settled yet and the slot is only held, so: dashed.
		case 'pending':
		case 'awaiting_payment':
			return 'rv-chip rv-chip--provisional';
		// Somebody was turned away. Worth seeing in a list at a glance.
		case 'cancelled':
		case 'rejected':
		case 'no_show':
			return 'rv-chip rv-chip--void';
		// Settled history. It recedes.
		case 'completed':
		case 'expired':
			return 'rv-chip rv-chip--past';
		default:
			return 'rv-chip';
	}
}

/** The read-only half of the dialog: status/customer/total, the item table, the audit trail. */
function BookingDetailBody( { booking, timezone }: { booking: BookingDetail; timezone: string } ) {
	// The item table names staff only where staff is a real axis: an appointment booking, on a
	// site where the staff choice is real by `staffFilterShown`'s entitlement-or-loaded-rows
	// union - the SAME rule the staff filter runs on, so the dialog can never refuse to show a
	// name the filter offers to narrow by. A site that lost the addon keeps the names of the
	// staff it created while entitled. An event names nobody - this column used
	// to print "Any staff" once per seat there, wording a choice that does not exist for an
	// event - and on a one-member site the only name it could print is the implicit member, who
	// is never rendered while the addon is off. The query is the host screen's own catalog read
	// (one shared key), not a second request.
	const resourcesQuery = useResources();
	const staffColumn = ! isEventItems( booking.items ) && staffFilterShown( ( resourcesQuery.data ?? [] ).length );
	// The seat column exists only where a seat was sold by name - a capacity-only event's items
	// carry no claim, and an all-null column would read as data gone missing.
	const seatColumn = booking.items.some( ( item ) => null != item.seat_label && '' !== item.seat_label );
	return (
		<>
			<dl className="rv-facts">
				<dt>{ __( 'Status', 'reservant' ) }</dt>
				<dd>
					<span className={ statusChipClass( booking.status ) }>{ statusLabel( booking.status ) }</span>
				</dd>
				<dt>{ __( 'Total', 'reservant' ) }</dt>
				<dd>{ formatMoney( booking.total_minor, booking.currency ) }</dd>
				{ booking.customer_email && (
					<>
						<dt>{ __( 'Email', 'reservant' ) }</dt>
						<dd>{ booking.customer_email }</dd>
					</>
				) }
				{ booking.customer_phone && (
					<>
						<dt>{ __( 'Phone', 'reservant' ) }</dt>
						<dd>{ booking.customer_phone }</dd>
					</>
				) }
				{ booking.rejection_reason && (
					<>
						<dt>{ __( 'Rejected because', 'reservant' ) }</dt>
						<dd>{ booking.rejection_reason }</dd>
					</>
				) }
			</dl>

			<h3>{ __( 'What was booked', 'reservant' ) }</h3>
			<div className="rv-tablewrap">
				<table className="rv-table">
					<thead>
						<tr>
							<th>{ __( 'Service', 'reservant' ) }</th>
							{ staffColumn && <th>{ __( 'Staff', 'reservant' ) }</th> }
							{ seatColumn && <th>{ __( 'Seat', 'reservant' ) }</th> }
							<th>{ __( 'Start', 'reservant' ) }</th>
							<th>{ __( 'End', 'reservant' ) }</th>
							<th className="rv-table__num">{ __( 'Price', 'reservant' ) }</th>
						</tr>
					</thead>
					<tbody>
						{ booking.items.map( ( item ) => (
							<tr key={ item.id }>
								<td className="rv-table__strong">{ item.service_name ?? item.service_id }</td>
								{ staffColumn && <td>{ item.resource_name ?? __( 'Any staff', 'reservant' ) }</td> }
								{ /* "A5 - VIP" for a zoned seat: the admin cares which tier was sold;
								     the zone half stays off customer surfaces, where the name alone
								     serves. */ }
								{ seatColumn && (
									<td>
										{ null == item.zone_name || '' === item.zone_name
											? item.seat_label ?? ''
											: `${ item.seat_label ?? '' } - ${ item.zone_name }` }
									</td>
								) }
								<td className="rv-num">{ formatWhen( item.start_utc, timezone ) }</td>
								<td className="rv-num">{ formatWhen( item.end_utc, timezone ) }</td>
								<td className="rv-table__num">{ formatMoney( item.price_minor, booking.currency ) }</td>
							</tr>
						) ) }
					</tbody>
				</table>
			</div>

			<h3>{ __( 'Audit trail', 'reservant' ) }</h3>
			{ 0 === booking.audit.length ? (
				<p className="rv-faint">{ __( 'Nothing has happened to this booking yet.', 'reservant' ) }</p>
			) : (
				<ul className="rv-log">
					{ booking.audit.map( ( entry ) => (
						<li className="rv-log__entry" key={ entry.id }>
							{ /* `created_at` is `AuditLog`'s raw `gmdate('Y-m-d H:i:s')` - a UTC wire
							     string, which is what this cell used to show while the Start/End
							     cells above spoke the site's formats: one dialog, two clocks, and
							     the audit one silently hours off for any site not on UTC. */ }
							<span className="rv-log__when rv-num">{ formatWhen( entry.created_at, timezone ) }</span>
							<span className="rv-log__what">{ entry.action }</span>
							<span className="rv-log__who">{ entry.actor }</span>
						</li>
					) ) }
				</ul>
			) }
		</>
	);
}

interface BookingActionsProps {
	booking: BookingDetail;
	caps: string[];
	approve: UseMutationResult< BookingSummary, Error, string >;
	reject: UseMutationResult< BookingSummary, Error, { uuid: string; reason?: string } >;
	cancel: UseMutationResult< BookingSummary, Error, string >;
	outcome: UseMutationResult< BookingSummary, Error, { uuid: string; outcome: 'completed' | 'no_show' } >;
	onApprove: () => void;
	onReject: () => void;
	onCancel: () => void;
	onOutcome: ( value: 'completed' | 'no_show' ) => void;
}

/**
 * Whether this caller can do anything at all to this booking right now.
 *
 * Asked before the footer is built rather than inside it: a `<BookingActions>` that renders no
 * buttons is still an element, and the modal would draw a bordered action bar with nothing in it.
 */
function hasAnyAction( caps: string[], booking: BookingDetail ): boolean {
	return (
		canDecide( caps, booking.status ) ||
		canCancel( caps, booking.status ) ||
		canMarkOutcome( caps, booking.status, hasStarted( booking ) )
	);
}

/** The lifecycle action buttons, each gated by both the caller's caps and the booking's own status. */
function BookingActions( { booking, caps, approve, reject, cancel, outcome, onApprove, onReject, onCancel, onOutcome }: BookingActionsProps ) {
	return (
		<>
			{ canDecide( caps, booking.status ) && (
				<Button variant="primary" isBusy={ approve.isPending } onClick={ onApprove }>
					{ __( 'Approve', 'reservant' ) }
				</Button>
			) }
			{ canDecide( caps, booking.status ) && (
				<Button variant="secondary" isBusy={ reject.isPending } onClick={ onReject }>
					{ __( 'Reject', 'reservant' ) }
				</Button>
			) }
			{ canCancel( caps, booking.status ) && (
				<Button variant="secondary" isBusy={ cancel.isPending } onClick={ onCancel }>
					{ __( 'Cancel', 'reservant' ) }
				</Button>
			) }
			{ canMarkOutcome( caps, booking.status, hasStarted( booking ) ) && (
				<>
					<Button variant="secondary" isBusy={ outcome.isPending } onClick={ () => onOutcome( 'completed' ) }>
						{ __( 'Completed', 'reservant' ) }
					</Button>
					<Button variant="secondary" isBusy={ outcome.isPending } onClick={ () => onOutcome( 'no_show' ) }>
						{ __( 'No-show', 'reservant' ) }
					</Button>
				</>
			) }
		</>
	);
}

export interface BookingModalProps {
	uuid: string;
	onClose: () => void;
}

/**
 * The booking detail dialog (Task 15 brief): full detail (`BookingDetailBody`), the audit trail,
 * and every lifecycle action (`BookingActions`) gated by both the caller's capabilities and the
 * booking's own status. Every action is a mutation + a toast + the shared
 * `['bookings','booking','calendar']` invalidation `useBookingMutation` already performs
 * (`api/queries.ts`) - this component only adds the toast and, for Reject and Cancel, an
 * overlay of its own: a reason prompt and a confirm, both styled `Modal`s (never `window.prompt`
 * or `window.confirm` - the house rule for lifecycle actions, which `CancelOccurrenceModal` holds
 * on the occurrence side; the natives stay reserved for the editors' discard guards, where being
 * synchronous is the point).
 */
export function BookingModal( { uuid, onClose }: BookingModalProps ) {
	const { caps, timezone } = bootConfig();
	const { addToast } = useToasts();
	const bookingQuery = useBooking( uuid );
	const approve = useApprove();
	const reject = useReject();
	const cancel = useCancelBooking();
	const outcome = useOutcome();

	const [ rejectOpen, setRejectOpen ] = useState( false );
	const [ rejectReason, setRejectReason ] = useState( '' );
	const [ cancelConfirmOpen, setCancelConfirmOpen ] = useState( false );

	const booking = bookingQuery.data;

	/**
	 * Every user-initiated way out of the dialog - Escape, backdrop, the X - funnels through here.
	 * Every `Modal` listens for Escape on the document with no stack awareness (`feedback.tsx`), so
	 * while the reject prompt or the cancel confirm sits on top of this dialog, one keypress fires
	 * BOTH listeners and would dismiss the overlay AND the dialog under it. The established fix is
	 * the parent ignoring close requests while a nested overlay is up (`ServicesScreen`'s
	 * `requestCloseEditor`): the overlay's own listener still runs and closes just itself.
	 */
	function requestClose(): void {
		if ( rejectOpen || cancelConfirmOpen ) {
			return;
		}
		onClose();
	}

	function handleApprove(): void {
		approve.mutate( uuid, {
			onSuccess: () => addToast( __( 'Booking approved.', 'reservant' ) ),
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	// The reason resets on OPEN, not on close: a reason typed for one rejection must never ride
	// along into the next booking's, and resetting here also covers the overlay's three dismissal
	// paths without each needing to remember to clear it.
	function handleReject(): void {
		setRejectReason( '' );
		setRejectOpen( true );
	}

	/**
	 * Dismissing the overlay fires nothing (the old `window.prompt`'s `null`); confirming fires
	 * with whatever is in the box, INCLUDING the empty string - the reason really is optional, and
	 * an empty one must not block the rejection (the old prompt's submitted-empty behaviour).
	 */
	function handleConfirmReject(): void {
		setRejectOpen( false );
		reject.mutate(
			{ uuid, reason: rejectReason },
			{
				onSuccess: () => addToast( __( 'Booking rejected.', 'reservant' ) ),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function handleCancel(): void {
		setCancelConfirmOpen( true );
	}

	function handleConfirmCancel(): void {
		setCancelConfirmOpen( false );
		cancel.mutate( uuid, {
			onSuccess: () => addToast( __( 'Booking cancelled.', 'reservant' ) ),
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	function handleOutcome( value: 'completed' | 'no_show' ): void {
		outcome.mutate(
			{ uuid, outcome: value },
			{
				onSuccess: () =>
					addToast(
						'completed' === value
							? __( 'Booking marked completed.', 'reservant' )
							: __( 'Booking marked no-show.', 'reservant' )
					),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	return (
		<>
			<Modal
				title={ booking ? booking.customer_name : __( 'Booking', 'reservant' ) }
				onRequestClose={ requestClose }
				size="wide"
				// The actions are pinned rather than sitting under the audit trail: a booking with any
				// history at all pushes them off the bottom, and Approve is the reason the dialog was
				// opened.
				footer={
					booking && hasAnyAction( caps, booking ) ? (
						<BookingActions
							booking={ booking }
							caps={ caps }
							approve={ approve }
							reject={ reject }
							cancel={ cancel }
							outcome={ outcome }
							onApprove={ handleApprove }
							onReject={ handleReject }
							onCancel={ handleCancel }
							onOutcome={ handleOutcome }
						/>
					) : undefined
				}
			>
				{ bookingQuery.isLoading && <Spinner /> }
				{ bookingQuery.isError && (
					<Notice status="error" isDismissible={ false }>
						{ __( 'Could not load this booking.', 'reservant' ) }
					</Notice>
				) }

				{ booking && <BookingDetailBody booking={ booking } timezone={ timezone } /> }
			</Modal>

			{ /* Stacking is the stylesheet's ruling, not this file's: dialogs paint in the order
			     they open (the `.rv-overlay` comment says why), so these confirms - rendered after
			     the detail dialog - always cover it. */ }
			{ rejectOpen && (
				<Modal title={ __( 'Reject this booking?', 'reservant' ) } onRequestClose={ () => setRejectOpen( false ) }>
					<TextareaControl
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Reason for rejection', 'reservant' ) }
						help={ __( 'Optional - leave it blank to reject without giving one.', 'reservant' ) }
						rows={ 3 }
						value={ rejectReason }
						onChange={ setRejectReason }
					/>
					<Button variant="primary" isDestructive isBusy={ reject.isPending } onClick={ handleConfirmReject }>
						{ __( 'Reject booking', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setRejectOpen( false ) }>
						{ __( 'Keep it', 'reservant' ) }
					</Button>
				</Modal>
			) }

			{ cancelConfirmOpen && (
				<Modal title={ __( 'Cancel this booking?', 'reservant' ) } onRequestClose={ () => setCancelConfirmOpen( false ) }>
					<p>{ __( 'This cannot be undone.', 'reservant' ) }</p>
					<Button variant="primary" isDestructive isBusy={ cancel.isPending } onClick={ handleConfirmCancel }>
						{ __( 'Cancel booking', 'reservant' ) }
					</Button>
					<Button variant="tertiary" onClick={ () => setCancelConfirmOpen( false ) }>
						{ __( 'Keep it', 'reservant' ) }
					</Button>
				</Modal>
			) }
		</>
	);
}

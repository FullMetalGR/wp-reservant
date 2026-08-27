/**
 * The booking journey (P5 plan, Task 14): an explicit six-step state machine -
 * `service -> staff -> when -> details -> review -> done` - whose state lives in `Flow` while
 * each step renders through its own dumb, props-driven component below. Preselected
 * `serviceId`/`resourceId` from the mount node skip their steps; the staff step also skips
 * itself when no segment's service lists anyone to choose (which covers events, whose staff is
 * nobody's pick).
 *
 * Load-bearing choices, each pinned by `__tests__/bookingFlow.test.tsx`:
 *
 * - The hold fires at DETAILS SUBMIT, not at slot choice: `POST /holds` 400s any request without
 *   a customer name and valid email (`HoldsController::customer()`), and the details step is
 *   where those first exist. The countdown then covers the review step - the only stretch where
 *   a visitor can dawdle between hold and confirm.
 * - The countdown anchors on the server's `hold_expires_at` (via `parseUtc`), never on a deadline
 *   computed from `checkoutTtlMin`: the engine stamps that timestamp itself and clocks skew, so a
 *   client-derived deadline can outlive the server's and offer a confirm that is guaranteed to
 *   fail. A null `hold_expires_at` renders no countdown and never blocks confirm - expiry is the
 *   sweeper's job either way.
 * - A hold 409 is a NORMAL outcome, not an error screen: the server's own `data.detail` sentence
 *   renders verbatim in a polite status region (design section 6 - the widget does not invent its
 *   own wording) and the visitor returns to the slot step. The availability refetch is
 *   `useCreateHold()`'s 409-only invalidation; repeating it here would double-fetch and fork that
 *   policy into two places that can drift (the hook's docblock owns the why).
 * - The outcome branches on the RETURNED booking status alone, never on the catalog's
 *   `requires_approval` flag - the two can disagree and the server is authoritative. A hold that
 *   lands on anything but `pending` IS the outcome (there is nothing a visitor could confirm:
 *   `ConfirmBooking` refuses every non-pending state), so the flow goes straight to done.
 * - `manage_token` lives in `Flow`'s state and the release hook's ref, nowhere else: no storage,
 *   no cookie, no URL, no attribute, no log line. The hold 201 shows it exactly once.
 * - A HOLD THAT MUST BE PAID LEAVES FOR A CHECKOUT INSTEAD OF CONFIRMING. When `POST /holds`
 *   answers a `checkout_url`, the server has already decided this booking cannot be confirmed
 *   until it is paid, so the review step reads "Continue to payment" and goes there - the flow
 *   never sends a confirm it knows answers 402, which is exactly where this journey used to dead
 *   end. The branch is on that FIELD, never on `payment_mode`: whether an `online` booking is
 *   payable at all depends on the site's provider and its direct-confirm hatch, and the server
 *   weighed both. The hold is handed off before the navigation - leaving the page is a `pagehide`,
 *   and the release-on-hide would otherwise cancel the booking the cart is about to be handed.
 * - The when step branches on the availability RESPONSE union (`'starts' in data`), not on a
 *   local guess about the service type - the response already says whether this chain answers
 *   feasible starts or event occurrences.
 * - `same_staff` is never sent: it appears in no spec for this widget and both server paths
 *   default it false.
 * - `checkoutTtlMin` is deliberately unused: the only sanctioned use would be a pre-hold "you
 *   will have N minutes" hint, which would state the wrong class for a hold that lands on
 *   approval (~48h), so no hint is shown at all.
 * - NO CONFIRM REFUSAL IS A DEAD END: every refusal re-reads the booking with the credentials
 *   in hand (`fetchBooking`) and branches on what the server says it IS. A settled status
 *   (confirmed / awaiting_approval / awaiting_payment) renders its outcome, because the journey
 *   succeeded even though this particular request was refused (a double submit, a lost first
 *   answer); anything else keeps the visitor on review with the server's sentence AND the
 *   restart control, which renders on any refusal - not only after the countdown reaches zero.
 *   A released-then-confirmed hold answers 409 `not_confirmable`, NOT 410: the DELETE moves the
 *   row out of `pending` and `ConfirmBooking` checks status before deadline. `Errors::failure()`
 *   maps `hold_expired` to 410, `window_closed` to 403, `online_payment_required` to 402 and
 *   every other reason to 409 - so `not_confirmable` ("your hold died") and `approval_required`
 *   ("your request is already lodged") share one status code, and only the re-read can tell the
 *   dead journey from the succeeded one. The 402 and 403 arms route through the same re-read,
 *   which is right for them too: neither says anything about what the booking now IS.
 * - Both mutations carry a SYNCHRONOUS `useRef` latch set before `mutate()`: the observer
 *   notifies through a deferred scheduler, so the rendered `disabled` only stops a second click
 *   when some other render happens to land in the gap - and a second `mutate()` detaches the
 *   first mutation's callbacks. A double-fired hold conflicts against the visitor's own
 *   orphaned hold; a double-fired confirm reports a committed booking as unconfirmable. The
 *   `disabled` attribute stays as the visible affordance; the latch is the correctness guard,
 *   and Back honours the same latch so an answer cannot land on a step the visitor already left.
 * - The customer draft lives HERE, not in `CustomerForm`: a 409 unmounts the details form, and
 *   a conflict is a normal outcome that must never cost a retype.
 * - A `data-staff` preselection rides along only onto a service that lists that resource -
 *   stamped onto any other pick, the server would refuse a pairing the visitor never chose.
 * - A preselected SERVICE the catalog's first answer does not list is no preselection at all:
 *   the flow falls back to the service step and Back behaves as if the mount had named
 *   nothing. The dead id may be a deactivated, deleted or unentitled service; the
 *   widget cannot tell which and the visitor is told none of it - they simply get whatever the
 *   site still sells. The judge-once effect below owns the full reasoning.
 * - A step change the VISITOR caused moves focus to the flow container (`tabIndex={-1}`, the
 *   standard route-change landing spot): submitting a step otherwise leaves focus on a button
 *   that no longer exists, and a screen reader user never hears that anything changed. The
 *   container - never a first-in-document-order control, which on review is the Confirm button
 *   itself, leaving the whole summary being approved above the reading point - puts the reader
 *   at the top of the new step's content. A step change the STATE MACHINE caused (the staff
 *   step auto-skipping when the catalog answer arrives) moves nothing: `focus()` scrolls by
 *   default, and a network response must never scroll the page or steal focus from whatever
 *   the visitor was doing. The initial mount never steals focus from the page either.
 */
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { __ } from '@wordpress/i18n';
import { QueryClientProvider } from '@tanstack/react-query';
import {
	ApiError,
	availabilityWindow,
	errorMessage,
	parseUtc,
	siteNow,
	utcToSite,
	ymd,
} from '../shared';
import { fetchBooking, widgetBootstrap } from './api/client';
import { newQueryClient } from './api/queryClient';
import {
	useAvailability,
	useConfirm,
	useCreateHold,
	useOccurrenceSeats,
	useReleaseHold,
	useServices,
	type ManageCredentials,
} from './api/queries';
import type {
	AvailabilityResponse,
	Booking,
	HeldBooking,
	HoldInput,
	OccurrenceOption,
	OccurrenceSeats,
	PublicService,
	SlotStart,
} from './api/types';
import { ChainBuilder, toChainItems } from './components/ChainBuilder';
import type { Segment } from './components/ChainBuilder';
import { CustomerForm } from './components/CustomerForm';
import type { CustomerDraft } from './components/CustomerForm';
import { DateStrip } from './components/DateStrip';
import { HoldCountdown } from './components/HoldCountdown';
import { NoticeRegion, noticeOf } from './components/Notice';
import type { Notice } from './components/Notice';
import { OccurrencePicker } from './components/OccurrencePicker';
import { SeatPicker } from './components/SeatPicker';
import { Outcome } from './components/Outcome';
import { ReviewStep } from './components/ReviewStep';
import { ServicePicker } from './components/ServicePicker';
import { SlotGrid } from './components/SlotGrid';
import { StaffPicker } from './components/StaffPicker';
import type { WidgetConfig } from './index';

type Step = 'service' | 'staff' | 'when' | 'details' | 'review' | 'done';

function initialStep( config: WidgetConfig ): Step {
	if ( null === config.serviceId ) {
		return 'service';
	}
	return null === config.resourceId ? 'staff' : 'when';
}

function initialSegments( config: WidgetConfig ): Segment[] {
	return null === config.serviceId
		? []
		: [ { serviceId: config.serviceId, resourceId: config.resourceId } ];
}

/** Whether any segment's service lists staff to choose from - the staff step skips when none do. */
function hasStaffChoice( segments: Segment[], catalog: PublicService[] ): boolean {
	return segments.some(
		( segment ) =>
			( catalog.find( ( service ) => service.id === segment.serviceId )?.resources.length ??
				0 ) > 0
	);
}

function nextAfterService( segments: Segment[], catalog: PublicService[] | undefined ): Step {
	return undefined !== catalog && ! hasStaffChoice( segments, catalog ) ? 'when' : 'staff';
}

/** Which step "Back" returns to, mirroring the forward path's skips; null hides the control. */
function prevOf(
	step: Step,
	config: WidgetConfig,
	segments: Segment[],
	catalog: PublicService[] | undefined
): Step | null {
	if ( 'staff' === step ) {
		return null === config.serviceId ? 'service' : null;
	}
	if ( 'when' === step ) {
		if (
			null === config.resourceId &&
			undefined !== catalog &&
			hasStaffChoice( segments, catalog )
		) {
			return 'staff';
		}
		return null === config.serviceId ? 'service' : null;
	}
	if ( 'details' === step ) {
		return 'when';
	}
	return null;
}

/**
 * Whether the server's returned status means the journey already SUCCEEDED - the three states a
 * held booking settles into when things go right: confirmed outright, lodged for approval, or
 * reserved pending payment. Everything else (pending, cancelled, expired, rejected, ...) leaves
 * a confirm refusal standing.
 */
function isSettled( status: Booking[ 'status' ] ): boolean {
	return (
		'confirmed' === status || 'awaiting_approval' === status || 'awaiting_payment' === status
	);
}

function parseSeats( raw: string ): number {
	const value = Number.parseInt( raw, 10 );
	return Number.isInteger( value ) && value > 0 ? value : 1;
}

/** The server's deadline as a real instant, or null when the booking carries none. */
function expiryOf( held: HeldBooking | null ): Date | null {
	return null !== held && null !== held.hold_expires_at
		? parseUtc( held.hold_expires_at )
		: null;
}

/** A pick moves to details unless it is a mapped event's sitting - only HALF of the when answer there. */
function pickAdvances( picked: OccurrenceOption | null, seatMapped: boolean ): boolean {
	return null === picked || ! seatMapped;
}

/**
 * The judge-once preselection check, extracted whole: a preselected service the catalog's first
 * answer does not list is NO preselection (deactivated, deleted, or its module lapsed - the
 * widget cannot tell which), and `onVoid` sends the flow back to the service step. Judged
 * exactly once, on the first catalog answer, because judging every answer would let a focus
 * refetch yank a visitor off the review step mid-journey.
 */
function usePreselectionJudge(
	catalog: PublicService[] | undefined,
	serviceId: number | null,
	onVoid: () => void
): void {
	const judged = useRef( false );
	useEffect( () => {
		if ( judged.current || undefined === catalog ) {
			return;
		}
		judged.current = true;
		if ( null !== serviceId && ! catalog.some( ( service ) => service.id === serviceId ) ) {
			onVoid();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- judge-once by design; onVoid is stable enough for a ref-guarded single call.
	}, [ catalog, serviceId ] );
}

/**
 * Focus follows the VISITOR, never the state machine: every visitor-initiated transition goes
 * through `moveTo()`, which arms the ref the effect consumes to land focus on the flow
 * container; a machine-caused `setStep` leaves it unarmed and moves nothing. The Flow header's
 * focus bullet owns the full reasoning.
 */
function useVisitorFocus(
	step: Step,
	setStep: ( next: Step ) => void
): { flowRef: MutableRefObject< HTMLDivElement | null >; moveTo: ( next: Step ) => void } {
	const flowRef = useRef< HTMLDivElement | null >( null );
	const visitorMoved = useRef( false );
	const moveTo = ( next: Step ): void => {
		visitorMoved.current = true;
		setStep( next );
	};
	useEffect( () => {
		if ( ! visitorMoved.current ) {
			return;
		}
		visitorMoved.current = false;
		flowRef.current?.focus();
	}, [ step ] );
	return { flowRef, moveTo };
}

/**
 * What a hold 409 sends back to be re-chosen. A seat race keeps the SITTING: the visitor's
 * choice of day survives, the 409's invalidation redraws its grid, and the prune effect clears
 * the picks that died - only the seats are re-chosen. An open event's conflict clears the
 * sitting exactly as before: capacity is per sitting, and re-offering it unchanged would invite
 * the identical refusal.
 */
function conflictResets( seatMapped: boolean, clearPicks: () => void, clearOccurrence: () => void ): void {
	if ( seatMapped ) {
		clearPicks();
		return;
	}
	clearOccurrence();
}

/**
 * The credentials to release an abandoned hold with, or null when there is nothing the visitor
 * may release: no hold, or one already past its deadline. An EXPIRED hold is the sweeper's,
 * never released client-side - the split is on the DEADLINE, not on which control the visitor
 * pressed.
 */
function releasableHold( held: HeldBooking | null, expired: boolean, expiresAt: Date | null ): ManageCredentials | null {
	if ( null === held || expired || ( null !== expiresAt && expiresAt.getTime() <= Date.now() ) ) {
		return null;
	}
	return { uuid: held.uuid, token: held.manage_token };
}

function startsOnDay( starts: SlotStart[], day: string, timezone: string ): SlotStart[] {
	return starts.filter( ( start ) => ymd( utcToSite( start.utc, timezone ) ) === day );
}

/**
 * Exactly one of `appointment` or `event`, straight off which kind of pick exists. No
 * `same_staff`: `HoldInput` leaves it optional and both server paths default it false. A
 * seat-mapped pick states its own count through `seat_ids` - never `seatsText`, which belongs
 * to open seating alone; and a mapped pick with NO seats is no input at all, the same
 * null-guard the missing-slot case gets.
 */
function buildHoldInput(
	customer: HoldInput[ 'customer' ],
	chosen: SlotStart | null,
	occurrence: OccurrenceOption | null,
	segments: Segment[],
	seatsText: string,
	pickedSeats: number[],
	seatMapped: boolean
): HoldInput | null {
	if ( null !== chosen ) {
		return {
			customer,
			appointment: { start_utc: chosen.utc, segments: toChainItems( segments ) },
		};
	}
	if ( null !== occurrence && seatMapped ) {
		if ( 0 === pickedSeats.length ) {
			return null;
		}
		return {
			customer,
			event: { occurrence_id: occurrence.id, seats: pickedSeats.length, seat_ids: pickedSeats },
		};
	}
	if ( null !== occurrence ) {
		return {
			customer,
			event: { occurrence_id: occurrence.id, seats: parseSeats( seatsText ) },
		};
	}
	return null;
}

interface SeatSelection {
	/** The chosen event's catalog row - also the review total's base-price authority. */
	service: PublicService | undefined;
	seatMapped: boolean;
	picked: number[];
	setPicked: ( picked: number[] ) => void;
	seatsPending: boolean;
	seatsError: Error | null;
	seatsData: OccurrenceSeats | undefined;
	basePriceMinor: number;
	currency: string;
}

/**
 * The seat leg's whole state, off the catalog's own row for the chosen event: whether a grid
 * exists at all, what an unzoned seat sells at (the seats endpoint resolves ZONES only), the
 * picks, and the grid read itself. The prune lives here too: a redrawn grid may report seats
 * claimed since they were picked (another visitor's hold, a lost `seat_taken` race whose 409
 * invalidated the query), and a doomed pick must never travel forward - the claimed seats now
 * render disabled, which is the "say so".
 */
function useSeatSelection(
	catalog: PublicService[] | undefined,
	segments: Segment[],
	occurrence: OccurrenceOption | null
): SeatSelection {
	const service = catalog?.find( ( row ) => row.id === segments[ 0 ]?.serviceId );
	const seatMapped = 'event' === service?.type && true === service.seat_mapped;
	const query = useOccurrenceSeats( seatMapped && null !== occurrence ? occurrence.id : null );
	const [ picked, setPicked ] = useState< number[] >( [] );

	const claimedKey = JSON.stringify( query.data?.claimed ?? [] );
	useEffect( () => {
		const claimed = query.data?.claimed;
		if ( undefined === claimed ) {
			return;
		}
		setPicked( ( current ) => current.filter( ( id ) => ! claimed.includes( id ) ) );
		// eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the claim list's content, not the array identity a refetch mints anew.
	}, [ claimedKey ] );

	return {
		service,
		seatMapped,
		picked,
		setPicked,
		seatsPending: query.isLoading,
		seatsError: query.error,
		seatsData: query.data,
		basePriceMinor: service?.price_minor ?? 0,
		currency: service?.currency ?? 'EUR',
	};
}

interface HoldActions {
	/** A `pending` hold: the checkout continues to review. */
	onHeld: ( booking: HeldBooking ) => void;
	/** Any other status IS the outcome - `ConfirmBooking` refuses every non-pending state. */
	onOutcome: ( booking: HeldBooking ) => void;
	/** A 409: the server's own sentence; the availability refetch is the hook's, never repeated. */
	onConflict: ( sentence: string ) => void;
	onRefusal: ( notice: Notice ) => void;
}

/** How a hold answer routes the journey - the branching lives here, the state changes in Flow. */
function holdCallbacks( actions: HoldActions ): {
	onSuccess: ( booking: HeldBooking ) => void;
	onError: ( error: Error ) => void;
} {
	return {
		onSuccess: ( booking ) => {
			if ( 'pending' === booking.status ) {
				actions.onHeld( booking );
				return;
			}
			actions.onOutcome( booking );
		},
		onError: ( error ) => {
			if ( error instanceof ApiError && 409 === error.status ) {
				actions.onConflict( errorMessage( error ) );
				return;
			}
			actions.onRefusal( noticeOf( error ) );
		},
	};
}

/**
 * A confirm refusal with status 410 means the hold elapsed server-side - the countdown may
 * disagree by a skewed second, but the server is the authority, so confirm blocks too.
 */
function confirmCallbacks( actions: {
	onDone: ( booking: Booking ) => void;
	onRefusal: ( notice: Notice, holdGone: boolean ) => void;
} ): { onSuccess: ( booking: Booking ) => void; onError: ( error: Error ) => void } {
	return {
		onSuccess: actions.onDone,
		onError: ( error ) =>
			actions.onRefusal( noticeOf( error ), error instanceof ApiError && 410 === error.status ),
	};
}

/**
 * The preselected resource, kept only when the picked service lists them: a mount node's
 * `data-staff` names ONE staff member, not a promise that every service is theirs, and an
 * unusable `resource_id` on the wire is a 400, never a silent fallback (`HoldsController`).
 */
function carriedPreselection(
	serviceId: number,
	resourceId: number | null,
	catalog: PublicService[] | undefined
): number | null {
	if ( null === resourceId ) {
		return null;
	}
	const service = catalog?.find( ( entry ) => entry.id === serviceId );
	return undefined !== service &&
		service.resources.some( ( resource ) => resource.id === resourceId )
		? resourceId
		: null;
}

interface ServiceStepProps {
	segments: Segment[];
	/** A `data-staff` preselect rides along on the first segment - `carriedPreselection`. */
	preselectedResourceId: number | null;
	/** For judging whether the preselected staff performs the picked service. */
	catalog: PublicService[] | undefined;
	onSegments: ( segments: Segment[] ) => void;
	onContinue: () => void;
}

/** The catalog pick plus the chain builder - the design's "service -> [+ add another]*". */
function ServiceStep( {
	segments,
	preselectedResourceId,
	catalog,
	onSegments,
	onContinue,
}: ServiceStepProps ): JSX.Element {
	if ( 0 === segments.length ) {
		return (
			<ServicePicker
				value={ null }
				onChange={ ( id ) =>
					onSegments( [
						{
							serviceId: id,
							resourceId: carriedPreselection(
								id,
								preselectedResourceId,
								catalog
							),
						},
					] )
				}
			/>
		);
	}
	return (
		<>
			<ChainBuilder segments={ segments } onChange={ onSegments } />
			<button type="button" className="reservant-flow__continue" onClick={ onContinue }>
				{ __( 'Continue', 'reservant' ) }
			</button>
		</>
	);
}

interface StaffStepProps {
	segments: Segment[];
	catalog: PublicService[] | undefined;
	pending: boolean;
	error: Error | null;
	onSegments: ( segments: Segment[] ) => void;
	/** The visitor's own Continue click - the flow treats it as a visitor-caused step change. */
	onContinue: () => void;
	/** The self-skip, fired by the CATALOG ANSWER - the flow must not move focus for it. */
	onSkip: () => void;
}

/**
 * One `StaffPicker` per segment whose service lists staff. The preselected-service mount enters
 * this step before the catalog exists; once it arrives, a chain with nobody to pick moves on by
 * itself through the effect (the interactive path decides the same thing at click time in
 * `nextAfterService`). "No preference" is the default - a null `resourceId` reaches the wire as
 * "any staff" and `ChainResolver` assigns at hold time. The skip goes through `onSkip`, not
 * `onContinue`: it is a network response moving the step, and the flow's focus handling must be
 * able to tell it from the visitor's own click.
 */
function StaffStep( {
	segments,
	catalog,
	pending,
	error,
	onSegments,
	onContinue,
	onSkip,
}: StaffStepProps ): JSX.Element | null {
	const skip = undefined !== catalog && ! hasStaffChoice( segments, catalog );
	useEffect( () => {
		if ( skip ) {
			onSkip();
		}
	}, [ skip, onSkip ] );
	if ( skip ) {
		return null;
	}
	if ( pending ) {
		return (
			<p className="reservant-flow__status" role="status">
				{ __( 'Loading services...', 'reservant' ) }
			</p>
		);
	}
	if ( null !== error && undefined === catalog ) {
		// Through noticeOf, like every refusal in the flow: a 4xx carries a worded answer and
		// lands politely; only network/5xx earns the alert.
		return <NoticeRegion classBase="reservant-flow" notice={ noticeOf( error ) } />;
	}
	return (
		<>
			{ segments.map( ( segment, index ) => {
				const service = catalog?.find( ( entry ) => entry.id === segment.serviceId );
				if ( undefined === service || 0 === service.resources.length ) {
					return null;
				}
				return (
					// Index keys, the ChainBuilder precedent: the same service twice is a legal
					// chain, so no stable id exists.
					<div key={ index } className="reservant-flow__staff">
						<p className="reservant-flow__staff-service">{ service.name }</p>
						<StaffPicker
							serviceId={ service.id }
							resources={ service.resources }
							value={ segment.resourceId }
							onChange={ ( id ) =>
								onSegments(
									segments.map( ( entry, i ) =>
										i === index ? { ...entry, resourceId: id } : entry
									)
								)
							}
						/>
					</div>
				);
			} ) }
			<button type="button" className="reservant-flow__continue" onClick={ onContinue }>
				{ __( 'Continue', 'reservant' ) }
			</button>
		</>
	);
}

interface WhenStepProps {
	/** The 409 sentence, shown politely above the pickers for the retry. */
	conflict: string | null;
	pending: boolean;
	error: Error | null;
	data: AvailabilityResponse | undefined;
	timezone: string;
	/** The site's own today (`siteNow`) - the DateStrip contract. */
	today: Date;
	selectedDay: string | null;
	onDay: ( day: string ) => void;
	seatsText: string;
	onSeatsText: ( raw: string ) => void;
	onSlot: ( start: SlotStart ) => void;
	onOccurrence: ( occurrence: OccurrenceOption ) => void;
	/** The seat-picker leg, mapped events only: choosing a sitting reveals the grid IN this step. */
	seatMapped: boolean;
	occurrence: OccurrenceOption | null;
	seatsPending: boolean;
	seatsError: Error | null;
	seatsData: OccurrenceSeats | undefined;
	basePriceMinor: number;
	currency: string;
	pickedSeats: number[];
	onPickedSeats: ( picked: number[] ) => void;
	onSeatsContinue: () => void;
}

/**
 * The when step, branched on the RESPONSE union: feasible starts render a date strip plus the
 * chosen day's slots; occurrences render the event's fixed list - plus an open-seating places
 * count, OR, on a seat-mapped event, the seat picker that a chosen sitting reveals in place
 * (the pick is half of this step's answer, so it lives here, not on a step of its own).
 * `remaining` stays advisory either way - the hold is the only authority.
 */
function WhenStep( {
	conflict,
	pending,
	error,
	data,
	timezone,
	today,
	selectedDay,
	onDay,
	seatsText,
	onSeatsText,
	onSlot,
	onOccurrence,
	seatMapped,
	occurrence,
	seatsPending,
	seatsError,
	seatsData,
	basePriceMinor,
	currency,
	pickedSeats,
	onPickedSeats,
	onSeatsContinue,
}: WhenStepProps ): JSX.Element {
	// The primary notice: the 409 sentence when there is one (always polite - a conflict is a
	// normal outcome), else a DESTRUCTIVE query failure through noticeOf (polite for a 4xx, an
	// alert only for network/5xx) - destructive meaning there is no data at all to show.
	const notice =
		null !== conflict
			? { text: conflict, alert: false }
			: null !== error && undefined === data
				? noticeOf( error )
				: null;
	// A refetch that failed WITH a list still on hand gets its own polite region: React Query
	// keeps `data` through the failure, so the offer stays usable but may be stale - exactly
	// the shape a 409's own triggered refetch falls into when it fails, where the conflict
	// sentence above would otherwise sit over a never-refreshed list, silently (the
	// ServicePicker stale-list precedent).
	const staleNotice =
		null !== error && undefined !== data
			? {
					text: __(
						'The available times could not be refreshed and may be out of date.',
						'reservant'
					),
					alert: false,
			  }
			: null;
	return (
		<>
			<NoticeRegion classBase="reservant-flow" notice={ notice } />
			<NoticeRegion classBase="reservant-flow" notice={ staleNotice } />
			{ pending && (
				<p className="reservant-flow__status" role="status">
					{ __( 'Checking availability...', 'reservant' ) }
				</p>
			) }
			{ undefined !== data &&
				( 'starts' in data ? (
					<>
						<DateStrip from={ today } value={ selectedDay } onSelect={ onDay } />
						{ null === selectedDay ? (
							<p className="reservant-flow__hint">
								{ __( 'Pick a day to see the available times.', 'reservant' ) }
							</p>
						) : (
							<SlotGrid
								starts={ startsOnDay( data.starts, selectedDay, timezone ) }
								onSelect={ onSlot }
							/>
						) }
					</>
				) : (
					<EventLeg
						occurrences={ data.occurrences }
						seatsText={ seatsText }
						onSeatsText={ onSeatsText }
						onOccurrence={ onOccurrence }
						seatMapped={ seatMapped }
						occurrence={ occurrence }
						seatsPending={ seatsPending }
						seatsError={ seatsError }
						seatsData={ seatsData }
						basePriceMinor={ basePriceMinor }
						currency={ currency }
						pickedSeats={ pickedSeats }
						onPickedSeats={ onPickedSeats }
						onSeatsContinue={ onSeatsContinue }
					/>
				) ) }
		</>
	);
}

type EventLegProps = Pick<
	WhenStepProps,
	| 'seatsText'
	| 'onSeatsText'
	| 'onOccurrence'
	| 'seatMapped'
	| 'occurrence'
	| 'seatsPending'
	| 'seatsError'
	| 'seatsData'
	| 'basePriceMinor'
	| 'currency'
	| 'pickedSeats'
	| 'onPickedSeats'
	| 'onSeatsContinue'
> & { occurrences: OccurrenceOption[] };

/**
 * The when step's event half: the sittings, and either an open-seating places count or - on a
 * seat-mapped event - the grid a chosen sitting reveals (`SeatGridLeg`). The chosen sitting
 * stays `aria-pressed` only where the list remains on screen beside its grid.
 */
function EventLeg( {
	occurrences,
	seatsText,
	onSeatsText,
	onOccurrence,
	seatMapped,
	occurrence,
	seatsPending,
	seatsError,
	seatsData,
	basePriceMinor,
	currency,
	pickedSeats,
	onPickedSeats,
	onSeatsContinue,
}: EventLegProps ): JSX.Element {
	const seatsId = useId();
	return (
		<>
			{ ! seatMapped && (
				<div className="reservant-flow__seats">
					<label htmlFor={ seatsId }>
						{ __( 'Number of places', 'reservant' ) }
					</label>
					<input
						id={ seatsId }
						type="number"
						inputMode="numeric"
						min={ 1 }
						value={ seatsText }
						onChange={ ( event ) => onSeatsText( event.target.value ) }
					/>
				</div>
			) }
			<OccurrencePicker
				occurrences={ occurrences }
				onSelect={ onOccurrence }
				selectedId={ seatMapped ? occurrence?.id ?? null : null }
			/>
			{ seatMapped && null !== occurrence && (
				<SeatGridLeg
					seatsPending={ seatsPending }
					seatsError={ seatsError }
					seatsData={ seatsData }
					basePriceMinor={ basePriceMinor }
					currency={ currency }
					pickedSeats={ pickedSeats }
					onPickedSeats={ onPickedSeats }
					onSeatsContinue={ onSeatsContinue }
				/>
			) }
		</>
	);
}

type SeatGridLegProps = Pick<
	WhenStepProps,
	| 'seatsPending'
	| 'seatsError'
	| 'seatsData'
	| 'basePriceMinor'
	| 'currency'
	| 'pickedSeats'
	| 'onPickedSeats'
	| 'onSeatsContinue'
>;

/** The revealed grid itself: loading and failure said in place, Continue barred until a seat is picked. */
function SeatGridLeg( {
	seatsPending,
	seatsError,
	seatsData,
	basePriceMinor,
	currency,
	pickedSeats,
	onPickedSeats,
	onSeatsContinue,
}: SeatGridLegProps ): JSX.Element {
	return (
		<>
			{ seatsPending && (
				<p className="reservant-flow__status" role="status">
					{ __( 'Loading the seat map...', 'reservant' ) }
				</p>
			) }
			{ null !== seatsError && undefined === seatsData && (
				<NoticeRegion classBase="reservant-flow" notice={ noticeOf( seatsError ) } />
			) }
			{ undefined !== seatsData && (
				<>
					<SeatPicker
						data={ seatsData }
						basePriceMinor={ basePriceMinor }
						currency={ currency }
						picked={ pickedSeats }
						onChange={ onPickedSeats }
					/>
					<button
						type="button"
						className="reservant-flow__continue"
						disabled={ 0 === pickedSeats.length }
						onClick={ onSeatsContinue }
					>
						{ __( 'Continue', 'reservant' ) }
					</button>
				</>
			) }
		</>
	);
}

interface ReviewPanelProps {
	booking: HeldBooking;
	catalog: PublicService[] | undefined;
	timezone: string;
	expiresAt: Date | null;
	expired: boolean;
	confirmPending: boolean;
	/** True while a refusal's booking re-read is in flight - the restart stays reachable. */
	recovering: boolean;
	notice: Notice | null;
	onExpire: () => void;
	onConfirm: () => void;
	onStartOver: () => void;
}

/**
 * The held state: countdown (when the server gave a deadline), summary, confirm, way out. The
 * restart control renders after expiry, alongside any refusal notice, AND while a refusal's
 * booking re-read is still in flight: a refused confirm has no Back and can re-refuse forever
 * (a released hold answers 409 on every retry), and the re-read is a raw fetch with no timeout
 * - on a hold with no deadline there is no countdown to surface the way out if it hangs. So a
 * visitor with a refusal in front of them, settled or not, always has a way forward that is
 * not a page reload.
 */
function ReviewPanel( {
	booking,
	catalog,
	timezone,
	expiresAt,
	expired,
	confirmPending,
	recovering,
	notice,
	onExpire,
	onConfirm,
	onStartOver,
}: ReviewPanelProps ): JSX.Element {
	return (
		<>
			{ null !== expiresAt && <HoldCountdown expiresAt={ expiresAt } onExpire={ onExpire } /> }
			<ReviewStep
				booking={ booking }
				services={ catalog ?? [] }
				timezone={ timezone }
				onConfirm={ onConfirm }
				confirmDisabled={ expired || confirmPending }
				confirmLabel={
					// The button says what pressing it does. A hold carrying `checkout_url` is one
					// the server will not confirm until it is paid, so this one leaves for the
					// checkout - see `Flow`'s handleConfirm.
					undefined !== booking.checkout_url
						? __( 'Continue to payment', 'reservant' )
						: __( 'Confirm booking', 'reservant' )
				}
			/>
			<NoticeRegion classBase="reservant-flow" notice={ notice } />
			{ ( expired || null !== notice || recovering ) && (
				<button
					type="button"
					className="reservant-flow__restart"
					onClick={ onStartOver }
				>
					{ __( 'Pick another time', 'reservant' ) }
				</button>
			) }
		</>
	);
}

/**
 * Best-effort, fire-and-forget release on visibilitychange-to-hidden and pagehide. It must NOT
 * fire with no hold, after the journey is done (a confirmed booking is no longer a hold, and a
 * lodged approval request must survive the tab closing), after the deadline passed (the sweeper
 * owns it then), or twice for the same hold. `Application\ExpireHolds` is the real guarantee -
 * the client is never trusted to release, it only gives slots back early when it can.
 *
 * The target lives in a ref OUTSIDE the once-registered handlers so they always judge the
 * current journey; it is re-derived on every render, which is why the settled uuid is
 * remembered separately - nulling the target inside `fire()` alone would not stick past the
 * release mutation's own re-render, and a second hidden signal would DELETE twice.
 *
 * Returns the HAND-OFF, and it is not optional politeness: leaving for the WooCommerce checkout
 * IS a pagehide, so without it the very navigation that takes a paying guest to their cart would
 * DELETE the hold on the way out - and the cart would then refuse the booking it was just sent
 * (`CartBridge::boardable()` admits `pending` only), leaving the guest at a dead end with their
 * slot given away. Calling it marks this hold as no longer ours to release, through the same
 * remembered-uuid mechanism a completed release uses, so a re-render between the hand-off and the
 * pagehide cannot re-arm the target.
 */
function useReleaseOnHide( held: HeldBooking | null, journeyDone: boolean ): () => void {
	const release = useReleaseHold();
	const releaseTarget = useRef< {
		uuid: string;
		token: string;
		deadlineMs: number | null;
	} | null >( null );
	const settledUuid = useRef< string | null >( null );
	releaseTarget.current =
		null !== held && ! journeyDone && settledUuid.current !== held.uuid
			? {
					uuid: held.uuid,
					token: held.manage_token,
					deadlineMs:
						null !== held.hold_expires_at
							? parseUtc( held.hold_expires_at ).getTime()
							: null,
			  }
			: null;

	const releaseMutate = release.mutate;
	useEffect( () => {
		const fire = (): void => {
			const target = releaseTarget.current;
			if ( null === target ) {
				return;
			}
			if ( null !== target.deadlineMs && target.deadlineMs <= Date.now() ) {
				return;
			}
			settledUuid.current = target.uuid;
			releaseTarget.current = null;
			releaseMutate( { uuid: target.uuid, token: target.token } );
		};
		const onVisibility = (): void => {
			if ( 'hidden' === document.visibilityState ) {
				fire();
			}
		};
		document.addEventListener( 'visibilitychange', onVisibility );
		window.addEventListener( 'pagehide', fire );
		return () => {
			document.removeEventListener( 'visibilitychange', onVisibility );
			window.removeEventListener( 'pagehide', fire );
		};
	}, [ releaseMutate ] );

	return (): void => {
		if ( null !== held ) {
			settledUuid.current = held.uuid;
		}
		releaseTarget.current = null;
	};
}

interface FlowProps {
	config: WidgetConfig;
	/**
	 * How the journey leaves this page for a checkout that is not part of it - production uses the
	 * default, tests inject a recorder, the `Frontend\ManageRoute`/`CartBridge` `$leave` idiom on
	 * the PHP side. A real navigation cannot be observed or undone in jsdom any more than `exit`
	 * can be caught in PHPUnit, and "the visitor was sent to the cart" is the whole claim of the
	 * online path.
	 */
	navigate?: ( url: string ) => void;
}

const defaultNavigate = ( url: string ): void => window.location.assign( url );

function Flow( { config, navigate }: FlowProps ): JSX.Element {
	const { timezone } = widgetBootstrap();
	const { data: catalog, isPending: catalogPending, error: catalogError } = useServices();

	const [ step, setStep ] = useState< Step >( () => initialStep( config ) );
	const [ segments, setSegments ] = useState< Segment[] >( () => initialSegments( config ) );
	const [ selectedDay, setSelectedDay ] = useState< string | null >( null );
	const [ chosen, setChosen ] = useState< SlotStart | null >( null );
	const [ occurrence, setOccurrence ] = useState< OccurrenceOption | null >( null );
	const [ seatsText, setSeatsText ] = useState( '1' );
	const [ customer, setCustomer ] = useState< CustomerDraft >( {
		name: '',
		email: '',
		phone: '',
	} );
	const [ held, setHeld ] = useState< HeldBooking | null >( null );
	const [ outcome, setOutcome ] = useState< Booking | null >( null );
	const [ expired, setExpired ] = useState( false );
	const [ conflictNotice, setConflictNotice ] = useState< string | null >( null );
	const [ detailsNotice, setDetailsNotice ] = useState< Notice | null >( null );
	const [ reviewNotice, setReviewNotice ] = useState< Notice | null >( null );
	/** True while a refused confirm's booking re-read is in flight - Confirm stays disabled. */
	const [ recovering, setRecovering ] = useState( false );
	/** True once the catalog's first answer showed the mount's preselected service is not in it. */
	const [ preselectionVoid, setPreselectionVoid ] = useState( false );

	// A preselected service the catalog does not list is NO preselection: the mount otherwise
	// skips the service step for an id nobody can book - deactivated, deleted, or its module
	// lapsed - lands on a 404 reading "That booking is no
	// longer available." on a page where nobody booked anything, and prevOf() gives no Back
	// control. So the flow returns to the service step and whatever the site still sells, with
	// the seeded segment cleared (a live segment would render the ChainBuilder over the
	// picker). The judgment runs ONCE, on the
	// catalog's first answer, because that is the deferred version of initialStep() consulting
	// a catalog that does not exist yet at mount - and judging every answer would let a focus
	// refetch yank a visitor off the review step mid-journey. Before that first answer the
	// visitor cannot have advanced: availability 404s for a dead service, and the staff step
	// waits on the same catalog. setStep, not moveTo - a network response moved the step, so
	// focus stays wherever the visitor put it (the staff-step skip precedent).
	usePreselectionJudge( catalog, config.serviceId, () => {
		setPreselectionVoid( true );
		setSegments( [] );
		setStep( 'service' );
	} );

	// What the rest of the flow treats as the mount's wish. Only the service id is struck out:
	// a data-staff preselect names a real person and already guards itself per pick through
	// carriedPreselection.
	const activeConfig = preselectionVoid ? { ...config, serviceId: null } : config;

	const createHold = useCreateHold();
	const confirm = useConfirm();
	/** For handleStartOver's own fire-and-forget release of a live abandoned hold. */
	const release = useReleaseHold();
	const handOffHold = useReleaseOnHide( held, 'done' === step );

	// The synchronous double-submit guards (see the header): set before mutate(), cleared where
	// each answer settles. The confirm latch stays held through the refusal re-read -
	// recoverRefusedConfirm owns clearing it - so no second confirm can start mid-recovery.
	const holdBusy = useRef( false );
	const confirmBusy = useRef( false );

	// The current refusal recovery's ticket. The restart control renders DURING a recovery, so
	// a re-read can resolve after the visitor already started over - or even after a second
	// journey's own recovery began. A resolution whose ticket is no longer current applies to
	// a journey that no longer exists: it must neither render its verdict nor touch the
	// recovery flag and confirm latch, which belong to the current journey now.
	const recoveryTicket = useRef( 0 );

	// The window starts on the SITE's own today (`siteNow`, never `new Date()` - an evening
	// visitor west of the salon is often a day behind it) and spans the strip's fourteen days
	// (`availabilityWindow`, `to` exclusive). The hook stays subscribed across every step, so
	// useCreateHold's 409 invalidation refetches an ACTIVE query the moment a conflict answers -
	// the second GET the suite observes is that path working end to end.
	const today = siteNow( timezone );
	const { from: fromDay, to: toDay } = availabilityWindow( today );
	const availability = useAvailability( toChainItems( segments ), fromDay, toDay );

	const seatLeg = useSeatSelection( catalog, segments, occurrence );
	const { seatMapped } = seatLeg;

	const expiresAt = useMemo( () => expiryOf( held ), [ held ] );

	// Focus follows the VISITOR, never the state machine (the header's focus bullet): a step
	// change they caused unmounts the control they just used, which would drop focus on <body>
	// and tell a screen reader user nothing - so those changes land focus on the flow container
	// and the reader starts at the top of the new step. The ref is the distinguishing mark:
	// every visitor-initiated transition goes through moveTo(), which arms it, and the effect
	// consumes it; a machine-caused change (the staff step's catalog-answer skip) calls setStep
	// directly, leaves it unarmed, and moves nothing - focus() scrolls by default, and a
	// network response must never scroll the page or steal focus from whatever the visitor was
	// doing. The unarmed initial mount never steals focus from the page either.
	const { flowRef, moveTo } = useVisitorFocus( step, setStep );

	/**
	 * Both pick kinds land here: store the one that happened, clear the other, move to details.
	 * EXCEPT a sitting of a seat-mapped event, whose pick is only HALF of the when answer
	 * (`pickAdvances`): it stays on the when step and reveals the seat grid, and the grid's own
	 * Continue is what moves on (`onSeatsContinue`). Re-picking a sitting starts its seat
	 * choice over.
	 */
	const handlePick = ( start: SlotStart | null, picked: OccurrenceOption | null ): void => {
		setChosen( start );
		setOccurrence( picked );
		seatLeg.setPicked( [] );
		setConflictNotice( null );
		setDetailsNotice( null );
		if ( pickAdvances( picked, seatMapped ) ) {
			moveTo( 'details' );
		}
	};

	const handleDetails = ( submitted: HoldInput[ 'customer' ] ): void => {
		const input = buildHoldInput( submitted, chosen, occurrence, segments, seatsText, seatLeg.picked, seatMapped );
		if ( null === input || holdBusy.current ) {
			return;
		}
		holdBusy.current = true;
		setDetailsNotice( null );
		// Each route is the direct continuation of the visitor's own details submit, so the
		// step changes below all count as visitor-caused and go through moveTo.
		const routes = holdCallbacks( {
			onHeld: ( booking ) => {
				setHeld( booking );
				setExpired( false );
				setReviewNotice( null );
				moveTo( 'review' );
			},
			onOutcome: ( booking ) => {
				setHeld( booking );
				setOutcome( booking );
				moveTo( 'done' );
			},
			onConflict: ( sentence ) => {
				setConflictNotice( sentence );
				setChosen( null );
				conflictResets( seatMapped, () => seatLeg.setPicked( [] ), () => setOccurrence( null ) );
				moveTo( 'when' );
			},
			onRefusal: setDetailsNotice,
		} );
		createHold.mutate( input, {
			onSuccess: ( booking ) => {
				holdBusy.current = false;
				routes.onSuccess( booking );
			},
			onError: ( error ) => {
				holdBusy.current = false;
				routes.onError( error );
			},
		} );
	};

	/**
	 * Any confirm refusal asks the server what the booking actually IS before showing anything:
	 * the refusal alone cannot describe the journey (a 409 `approval_required` can follow a
	 * confirm that LANDED the request; a second click's 409 `not_confirmable` can follow one
	 * that committed). A settled status renders its outcome - the journey succeeded and a
	 * refusal screen would be a lie. Anything else, or a failed re-read, keeps the visitor on
	 * review with the server's sentence and the restart control - never a dead end. The confirm
	 * latch stays held until this settles, so no second confirm can start mid-read. Because the
	 * restart control also renders WHILE this is in flight (a raw fetch with no timeout, and a
	 * deadline-less hold has no countdown to surface the way out if it hangs), a re-read may
	 * resolve after the visitor already started over: everything past the await is gated on
	 * the recovery ticket still being current, so an abandoned recovery's late verdict renders
	 * nothing and cannot clobber the flag and latch that handleStartOver already reset - and
	 * that a second journey's own recovery may hold by then.
	 */
	const recoverRefusedConfirm = async (
		credentials: ManageCredentials,
		notice: Notice,
		holdGone: boolean
	): Promise< void > => {
		recoveryTicket.current += 1;
		const ticket = recoveryTicket.current;
		setRecovering( true );
		let booking: Booking | null = null;
		try {
			booking = await fetchBooking( credentials.uuid, credentials.token );
		} catch {
			// The re-read failed too - the refusal below stands, and the restart control is
			// the way out either way.
		}
		if ( ticket !== recoveryTicket.current ) {
			return;
		}
		setRecovering( false );
		confirmBusy.current = false;
		if ( null !== booking && isSettled( booking.status ) ) {
			setOutcome( booking );
			moveTo( 'done' );
			return;
		}
		setExpired( ( previous ) => previous || holdGone );
		setReviewNotice( notice );
	};

	/**
	 * The review step's one action, which is not always a confirm.
	 *
	 * A hold the server marked `checkout_url` MUST be paid before anything can confirm it - the
	 * server said so by emitting the link at all (`HoldsController::checkoutUrl()`, which asks
	 * `ConfirmBooking` the same question the confirm route would answer 402 to). So the visitor
	 * leaves for that checkout instead, and the widget never sends a confirm it knows will be
	 * refused. The branch is on the LINK's presence, never on `payment_mode`: whether a payment is
	 * actually collectable depends on the site's provider, its direct-confirm hatch and the
	 * booking's own status, and the server has already weighed all three.
	 *
	 * The hold is handed off before navigating. Leaving the page fires `pagehide`, which is the
	 * release trigger - so without this the guest's own trip to the cart would cancel the booking
	 * the cart is about to be handed. The busy latch stays set on the way out: the request is a
	 * navigation, and a second click during it must not start a confirm.
	 */
	const handleConfirm = (): void => {
		if ( null === held || confirmBusy.current ) {
			return;
		}
		const checkout = held.checkout_url;
		if ( undefined !== checkout ) {
			confirmBusy.current = true;
			handOffHold();
			( navigate ?? defaultNavigate )( checkout );
			return;
		}
		confirmBusy.current = true;
		const credentials = { uuid: held.uuid, token: held.manage_token };
		setReviewNotice( null );
		confirm.mutate(
			credentials,
			confirmCallbacks( {
				onDone: ( booking ) => {
					confirmBusy.current = false;
					setOutcome( booking );
					moveTo( 'done' );
				},
				onRefusal: ( notice, holdGone ) => {
					void recoverRefusedConfirm( credentials, notice, holdGone );
				},
			} )
		);
	};

	/**
	 * Taking the way out releases a hold that is still LIVE: the visitor is abandoning it, and
	 * their own orphaned `pending` hold would otherwise block the very slot they are sent back
	 * to re-pick ("That time was just taken" about their own reservation, for the full TTL -
	 * `POST /holds` has no same-customer exemption), while nulling `held` below also strips
	 * `useReleaseOnHide`'s target, so not even pagehide would release it later. An EXPIRED
	 * hold is still left to the sweeper - never released client-side past its deadline - so
	 * the split is on the DEADLINE, not on which trigger rendered the control. Any in-flight
	 * recovery is abandoned by bumping its ticket, and its flag and confirm latch reset here:
	 * a hung re-read would otherwise leave both stuck, and the next journey's confirm dead.
	 */
	const handleStartOver = (): void => {
		const abandoned = releasableHold( held, expired, expiresAt );
		if ( null !== abandoned ) {
			release.mutate( abandoned );
		}
		recoveryTicket.current += 1;
		setRecovering( false );
		confirmBusy.current = false;
		setHeld( null );
		setExpired( false );
		setChosen( null );
		setOccurrence( null );
		seatLeg.setPicked( [] );
		setReviewNotice( null );
		moveTo( 'when' );
	};

	const prev = prevOf( step, activeConfig, segments, catalog );

	return (
		<div ref={ flowRef } tabIndex={ -1 } className="reservant-flow" data-step={ step }>
			{ 'service' === step && (
				<ServiceStep
					segments={ segments }
					preselectedResourceId={ config.resourceId }
					catalog={ catalog }
					onSegments={ setSegments }
					onContinue={ () => moveTo( nextAfterService( segments, catalog ) ) }
				/>
			) }
			{ 'staff' === step && (
				<StaffStep
					segments={ segments }
					catalog={ catalog }
					pending={ catalogPending }
					error={ catalogError }
					onSegments={ setSegments }
					onContinue={ () => moveTo( 'when' ) }
					onSkip={ () => setStep( 'when' ) }
				/>
			) }
			{ 'when' === step && (
				<WhenStep
					conflict={ conflictNotice }
					pending={ availability.isPending }
					error={ availability.error }
					data={ availability.data }
					timezone={ timezone }
					today={ today }
					selectedDay={ selectedDay }
					onDay={ setSelectedDay }
					seatsText={ seatsText }
					onSeatsText={ setSeatsText }
					onSlot={ ( start ) => handlePick( start, null ) }
					onOccurrence={ ( picked ) => handlePick( null, picked ) }
					seatMapped={ seatMapped }
					occurrence={ occurrence }
					seatsPending={ seatLeg.seatsPending }
					seatsError={ seatLeg.seatsError }
					seatsData={ seatLeg.seatsData }
					basePriceMinor={ seatLeg.basePriceMinor }
					currency={ seatLeg.currency }
					pickedSeats={ seatLeg.picked }
					onPickedSeats={ seatLeg.setPicked }
					onSeatsContinue={ () => {
						setDetailsNotice( null );
						moveTo( 'details' );
					} }
				/>
			) }
			{ 'details' === step && (
				<>
					<CustomerForm
						value={ customer }
						onChange={ setCustomer }
						onSubmit={ handleDetails }
						busy={ createHold.isPending }
					/>
					<NoticeRegion classBase="reservant-flow" notice={ detailsNotice } />
				</>
			) }
			{ 'review' === step && null !== held && (
				<ReviewPanel
					booking={ held }
					catalog={ catalog }
					timezone={ timezone }
					expiresAt={ expiresAt }
					expired={ expired }
					confirmPending={ confirm.isPending || recovering }
					recovering={ recovering }
					notice={ reviewNotice }
					onExpire={ () => setExpired( true ) }
					onConfirm={ handleConfirm }
					onStartOver={ handleStartOver }
				/>
			) }
			{ 'done' === step && null !== outcome && <Outcome booking={ outcome } /> }
			{ null !== prev && (
				// Held still while the hold is in flight: a mid-request Back would let the
				// answer land on whatever step the visitor reached. `disabled` is the visible
				// affordance; the latch check is the guard the scheduler cannot outrun. Only the
				// hold latch matters here - no step that renders Back can have a confirm going.
				<button
					type="button"
					className="reservant-flow__back"
					disabled={ createHold.isPending }
					onClick={ () => {
						if ( holdBusy.current ) {
							return;
						}
						moveTo( prev );
					} }
				>
					{ __( 'Back', 'reservant' ) }
				</button>
			) }
		</div>
	);
}

export function BookingFlow( { config, navigate }: FlowProps ): JSX.Element {
	// Created ONCE per mount - `newQueryClient`'s docblock owns the retry and staleTime policy.
	const [ client ] = useState( newQueryClient );
	return (
		<QueryClientProvider client={ client }>
			<Flow config={ config } navigate={ navigate } />
		</QueryClientProvider>
	);
}

/**
 * The manual-booking wizard's one state: every answer the owner gives, and every rule about
 * which answers die when an earlier one changes. The wizard used to hold eleven `useState`
 * atoms whose staleness rules lived in three separate effects; here the answers are one
 * reducer whose transitions ARE the rules, so "a sitting dies with its day" is a branch of
 * `wizardReducer` a test can pin directly instead of a coincidence of effect wiring.
 *
 * The module owns the ANSWERS, never the reads: services, availability, occurrences and the
 * seat grid stay TanStack queries in the modal, which passes their data in where a transition
 * needs it (`updateSegment` reads the catalog to apply the event fork).
 */
import { useEffect, useMemo, useReducer, useRef } from '@wordpress/element';
import type { AvailabilityStart, Service } from '../../api/types';
import { siteToday } from '../../calendar/navigation';
import type { ToastContextValue } from '../../components/Toasts';
import { __ } from '@wordpress/i18n';

export interface SegmentState {
	serviceId: number;
	resourceId: number | undefined;
}

/** The server's own per-booking ceiling (`BookingsAdminController::MAX_SEATS`), enforced at the picker too. */
export const MAX_EVENT_SEATS = 20;

export interface WizardCustomer {
	name: string;
	email: string;
	phone: string;
}

export interface WizardState {
	step: number;
	/** The when step's day (`yyyy-MM-dd`), always answered - the site's today, or the prefill. */
	date: string;
	segments: SegmentState[];
	sameStaff: boolean;
	/** The appointment branch's pick: one of the availability endpoint's own starts, verbatim. */
	selectedStart: AvailabilityStart | null;
	/** The event branch's picks: the sitting, then its places - by seat on a mapped event. */
	occurrenceId: number | null;
	pickedSeats: number[];
	places: string;
	customer: WizardCustomer;
}

export type WizardAction =
	| { type: 'visit'; step: number }
	| { type: 'pick_date'; date: string }
	| { type: 'update_segment'; index: number; patch: Partial< SegmentState >; services: Service[] }
	| { type: 'add_segment' }
	| { type: 'remove_segment'; index: number }
	| { type: 'set_same_staff'; value: boolean }
	| { type: 'pick_start'; start: AvailabilityStart }
	| { type: 'pick_occurrence'; id: number }
	| { type: 'toggle_seat'; seatId: number }
	| { type: 'set_places'; value: string }
	| { type: 'patch_customer'; patch: Partial< WizardCustomer > }
	| { type: 'default_service'; serviceId: number }
	| { type: 'claims_changed'; claimed: number[] };

export interface InitialWizardArgs {
	timezone: string;
	/** Prefill from a calendar slot click (`yyyy-MM-dd`); defaults to the SITE's today when omitted. */
	initialDate?: string;
	/** Prefill the first segment's staff pin from the calendar's own staff filter. */
	initialResourceId?: number;
}

export function initialWizardState( args: InitialWizardArgs ): WizardState {
	return {
		step: 0,
		// The site's today, never the admin's laptop's - see `shared/time.ts`'s `siteNow` docblock.
		date: args.initialDate ?? siteToday( args.timezone ),
		segments: [ { serviceId: 0, resourceId: args.initialResourceId } ],
		sameStaff: false,
		selectedStart: null,
		occurrenceId: null,
		pickedSeats: [],
		places: '1',
		customer: { name: '', email: '', phone: '' },
	};
}

/**
 * The chain's identity for staleness: a previously-chosen slot or sitting is only valid for the
 * exact segments it was offered under, so a transition compares this key before and after.
 */
function chainKey( segments: SegmentState[] ): string {
	return JSON.stringify( segments.map( ( segment ) => [ segment.serviceId, segment.resourceId ?? null ] ) );
}

/** Everything chosen under the old chain or day dies with it - the when answers, both branches. */
function withWhenCleared( state: WizardState ): WizardState {
	return { ...state, selectedStart: null, occurrenceId: null, pickedSeats: [], places: '1' };
}

/** A segments change applied with the staleness rule: an unchanged chain keeps its when answers. */
function withSegments( state: WizardState, segments: SegmentState[] ): WizardState {
	if ( chainKey( segments ) === chainKey( state.segments ) ) {
		return { ...state, segments };
	}
	return withWhenCleared( { ...state, segments } );
}

/**
 * One segment edited, with the fork applied: choosing an event in the FIRST select collapses
 * the chain to that one segment with no staff pin - the API books exactly one of appointment or
 * event, so trailing segments would be a promise the submit cannot keep.
 */
function segmentsAfterUpdate(
	current: SegmentState[],
	index: number,
	patch: Partial< SegmentState >,
	services: Service[]
): SegmentState[] {
	const next = current.map( ( segment, i ) => ( i === index ? { ...segment, ...patch } : segment ) );
	if ( 0 === index && undefined !== patch.serviceId ) {
		const picked = services.find( ( service ) => service.id === patch.serviceId );
		if ( 'event' === picked?.type ) {
			const first = next[ 0 ];
			return undefined === first ? next : [ { ...first, resourceId: undefined } ];
		}
	}
	return next;
}

/** A pick toggled against the cap: off if present, on if the ceiling allows, unchanged otherwise. */
function toggleSeat( current: number[], seatId: number ): number[] {
	if ( current.includes( seatId ) ) {
		return current.filter( ( id ) => id !== seatId );
	}
	return current.length >= MAX_EVENT_SEATS ? current : [ ...current, seatId ];
}

/**
 * Every transition, and every staleness rule as part of the transition that triggers it:
 * a changed day or chain clears both branches' when answers, a changed staff preference clears
 * only the slot (the preference means nothing to a sitting), and a changed sitting clears the
 * seats picked under the old one. An answer re-given unchanged clears nothing.
 */
export function wizardReducer( state: WizardState, action: WizardAction ): WizardState {
	switch ( action.type ) {
		case 'visit':
			return { ...state, step: action.step };
		case 'pick_date':
			return action.date === state.date ? state : withWhenCleared( { ...state, date: action.date } );
		case 'update_segment':
			return withSegments( state, segmentsAfterUpdate( state.segments, action.index, action.patch, action.services ) );
		case 'add_segment':
			return withSegments( state, [ ...state.segments, { serviceId: 0, resourceId: undefined } ] );
		case 'remove_segment':
			return state.segments.length > 1
				? withSegments(
						state,
						state.segments.filter( ( _segment, i ) => i !== action.index )
				  )
				: state;
		case 'set_same_staff':
			return { ...state, sameStaff: action.value, selectedStart: null };
		case 'pick_start':
			return { ...state, selectedStart: action.start };
		case 'pick_occurrence':
			return action.id === state.occurrenceId
				? state
				: { ...state, occurrenceId: action.id, pickedSeats: [], places: '1' };
		case 'toggle_seat':
			return { ...state, pickedSeats: toggleSeat( state.pickedSeats, action.seatId ) };
		case 'set_places':
			return { ...state, places: action.value };
		case 'patch_customer':
			return { ...state, customer: { ...state.customer, ...action.patch } };
		case 'default_service': {
			const first = state.segments[ 0 ];
			if ( undefined === first || 0 !== first.serviceId ) {
				return state;
			}
			return withSegments( state, [ { ...first, serviceId: action.serviceId }, ...state.segments.slice( 1 ) ] );
		}
		case 'claims_changed': {
			const kept = state.pickedSeats.filter( ( id ) => ! action.claimed.includes( id ) );
			return kept.length === state.pickedSeats.length ? state : { ...state, pickedSeats: kept };
		}
	}
}

/** Which wizard the first segment's service makes this, and the facts every branch reads off it. */
export interface WizardFork {
	chosenService: Service | undefined;
	mode: 'appointment' | 'event';
	mapped: boolean;
	firstServiceId: number;
}

export function wizardFork( services: Service[], segments: SegmentState[] ): WizardFork {
	const firstServiceId = segments[ 0 ]?.serviceId ?? 0;
	const chosenService = services.find( ( service ) => service.id === firstServiceId );
	const mode: 'appointment' | 'event' = 'event' === chosenService?.type ? 'event' : 'appointment';
	return {
		chosenService,
		mode,
		mapped: 'event' === mode && null !== ( chosenService?.seat_map_id ?? null ),
		firstServiceId,
	};
}

/** The places field as the number the submit will send - never negative, never `NaN`. */
export function placesCount( state: WizardState ): number {
	return Math.max( parseInt( state.places, 10 ) || 0, 0 );
}

/**
 * What lets `Continue` leave the when step: a slot on the appointment branch; a sitting plus its
 * places (by seat name on a mapped event) on the event branch - which is also what forces a
 * fresh pick after an edit invalidated the old.
 */
export function whenStepComplete( fork: WizardFork, state: WizardState ): boolean {
	if ( 'event' === fork.mode ) {
		return null !== state.occurrenceId && ( fork.mapped ? state.pickedSeats.length > 0 : placesCount( state ) >= 1 );
	}
	return null !== state.selectedStart;
}

export interface WizardActions {
	visit( step: number ): void;
	pickDate( date: string ): void;
	updateSegment( index: number, patch: Partial< SegmentState > ): void;
	addSegment(): void;
	removeSegment( index: number ): void;
	setSameStaff( value: boolean ): void;
	pickStart( start: AvailabilityStart ): void;
	pickOccurrence( id: number ): void;
	toggleSeat( seatId: number ): void;
	setPlaces( value: string ): void;
	patchCustomer( patch: Partial< WizardCustomer > ): void;
	pruneClaimed( claimed: number[] ): void;
}

/**
 * The reducer wired for the modal: `{ state, actions }`, plus the default-service courtesy -
 * the first segment fills with the first bookable appointment service once the catalog loads,
 * so a single-service business never has to touch the select at all.
 */
export function useWizardState( args: InitialWizardArgs & { services: Service[] } ): {
	state: WizardState;
	actions: WizardActions;
} {
	const [ state, dispatch ] = useReducer( wizardReducer, args, initialWizardState );
	const { services } = args;

	useEffect( () => {
		const firstService = services.find( ( service ) => 'appointment' === service.type && 'active' === service.status );
		if ( undefined !== firstService ) {
			dispatch( { type: 'default_service', serviceId: firstService.id } );
		}
	}, [ services ] );

	const actions = useMemo< WizardActions >(
		() => ( {
			visit: ( step ) => dispatch( { type: 'visit', step } ),
			pickDate: ( date ) => dispatch( { type: 'pick_date', date } ),
			updateSegment: ( index, patch ) => dispatch( { type: 'update_segment', index, patch, services } ),
			addSegment: () => dispatch( { type: 'add_segment' } ),
			removeSegment: ( index ) => dispatch( { type: 'remove_segment', index } ),
			setSameStaff: ( value ) => dispatch( { type: 'set_same_staff', value } ),
			pickStart: ( start ) => dispatch( { type: 'pick_start', start } ),
			pickOccurrence: ( id ) => dispatch( { type: 'pick_occurrence', id } ),
			toggleSeat: ( seatId ) => dispatch( { type: 'toggle_seat', seatId } ),
			setPlaces: ( value ) => dispatch( { type: 'set_places', value } ),
			patchCustomer: ( patch ) => dispatch( { type: 'patch_customer', patch } ),
			pruneClaimed: ( claimed ) => dispatch( { type: 'claims_changed', claimed } ),
		} ),
		[ services ]
	);

	return { state, actions };
}

/**
 * A refetched grid may report seats claimed since they were picked (another phone, the widget, a
 * lost `seat_taken` race) - prune them rather than submit a doomed pick, and say so. Lives apart
 * from `useWizardState` because the claims arrive on the seats query, which itself reads the
 * wizard's chosen sitting: the modal wires the two together.
 */
export function usePruneClaimed(
	claimed: number[] | undefined,
	picked: number[],
	prune: WizardActions[ 'pruneClaimed' ],
	addToast: ToastContextValue[ 'addToast' ]
): void {
	const pickedRef = useRef( picked );
	pickedRef.current = picked;
	// Keyed by the claim list's CONTENT, not the array identity a refetch mints anew.
	const claimedKey = JSON.stringify( claimed ?? [] );
	useEffect( () => {
		if ( undefined === claimed ) {
			return;
		}
		if ( pickedRef.current.some( ( id ) => claimed.includes( id ) ) ) {
			addToast( __( 'A picked seat was just taken by someone else - pick another.', 'reservant' ), 'error' );
		}
		prune( claimed );
		// eslint-disable-next-line react-hooks/exhaustive-deps -- see claimedKey above.
	}, [ claimedKey ] );
}

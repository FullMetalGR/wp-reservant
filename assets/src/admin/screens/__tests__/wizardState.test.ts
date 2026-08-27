import type { AvailabilityStart, Service } from '../../api/types';
import {
	initialWizardState,
	placesCount,
	whenStepComplete,
	wizardFork,
	wizardReducer,
	type WizardState,
} from '../manualbooking/wizardState';

function serviceFixture( overrides: Partial< Service > = {} ): Service {
	return {
		id: 1,
		name: 'Haircut',
		description: '',
		type: 'appointment',
		duration_min: 30,
		processing_time_min: 0,
		buffer_before_min: 0,
		buffer_after_min: 0,
		capacity: 1,
		seat_map_id: null,
		price_minor: 5000,
		currency: 'EUR',
		payment_mode: 'onsite',
		requires_approval: false,
		approval_hold_hours: 48,
		on_approval_timeout: 'expire',
		cancel_window_hours: 24,
		reschedule_window_hours: 24,
		lead_time_min: 0,
		horizon_days: 60,
		wc_product_id: null,
		has_active_bookings: false,
		status: 'active',
		created_at: '2026-01-01 00:00:00',
		updated_at: '2026-01-01 00:00:00',
		...overrides,
	};
}

const CATALOG = [
	serviceFixture(),
	serviceFixture( { id: 2, name: 'Colour' } ),
	serviceFixture( { id: 5, name: 'Seminar', type: 'event', seat_map_id: 9 } ),
	serviceFixture( { id: 6, name: 'Open day', type: 'event' } ),
];

const START: AvailabilityStart = { utc: '2026-09-03 08:00:00', local: '2026-09-03T11:00:00+03:00' };

function fresh(): WizardState {
	return initialWizardState( { timezone: 'Europe/Athens', initialDate: '2026-09-03' } );
}

/** A state mid-walk on the appointment branch: chain chosen, slot picked. */
function withSlot(): WizardState {
	let state = fresh();
	state = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 1 }, services: CATALOG } );
	return wizardReducer( state, { type: 'pick_start', start: START } );
}

/** A state mid-walk on the event branch: occurrence chosen, two seats picked. */
function withSeats(): WizardState {
	let state = fresh();
	state = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 5 }, services: CATALOG } );
	state = wizardReducer( state, { type: 'pick_occurrence', id: 40 } );
	state = wizardReducer( state, { type: 'toggle_seat', seatId: 101 } );
	return wizardReducer( state, { type: 'toggle_seat', seatId: 102 } );
}

describe( 'wizardReducer - the staleness transitions', () => {
	it( 'a new day kills both branches: the slot, the occurrence, the seats, the places', () => {
		const seated = wizardReducer( withSeats(), { type: 'set_places', value: '4' } );
		const moved = wizardReducer( seated, { type: 'pick_date', date: '2026-09-04' } );
		expect( moved.selectedStart ).toBeNull();
		expect( moved.occurrenceId ).toBeNull();
		expect( moved.pickedSeats ).toEqual( [] );
		expect( moved.places ).toBe( '1' );
	} );

	it( 're-picking the same day changes nothing at all', () => {
		const state = withSlot();
		expect( wizardReducer( state, { type: 'pick_date', date: '2026-09-03' } ) ).toBe( state );
	} );

	it( 'a changed chain kills the slot; an identical edit keeps it', () => {
		const state = withSlot();
		const rechosen = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 1 }, services: CATALOG } );
		expect( rechosen.selectedStart ).toEqual( START );
		const changed = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 2 }, services: CATALOG } );
		expect( changed.selectedStart ).toBeNull();
	} );

	it( 'choosing an event in the first select collapses the chain and drops the pin', () => {
		let state = fresh();
		state = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 1, resourceId: 3 }, services: CATALOG } );
		state = wizardReducer( state, { type: 'add_segment' } );
		state = wizardReducer( state, { type: 'update_segment', index: 0, patch: { serviceId: 5 }, services: CATALOG } );
		expect( state.segments ).toEqual( [ { serviceId: 5, resourceId: undefined } ] );
	} );

	it( 'adding a segment invalidates the slot; removing the only segment is refused', () => {
		const state = withSlot();
		expect( wizardReducer( state, { type: 'add_segment' } ).selectedStart ).toBeNull();
		expect( wizardReducer( state, { type: 'remove_segment', index: 0 } ) ).toBe( state );
	} );

	it( 'a changed staff preference kills the slot and nothing else', () => {
		const state = wizardReducer( withSlot(), { type: 'set_same_staff', value: true } );
		expect( state.selectedStart ).toBeNull();
		expect( state.sameStaff ).toBe( true );
		expect( state.segments[ 0 ]?.serviceId ).toBe( 1 );
	} );

	it( 'a new occurrence clears the seats picked under the old one; the same occurrence keeps them', () => {
		const state = withSeats();
		expect( wizardReducer( state, { type: 'pick_occurrence', id: 40 } ) ).toBe( state );
		const moved = wizardReducer( state, { type: 'pick_occurrence', id: 41 } );
		expect( moved.pickedSeats ).toEqual( [] );
		expect( moved.places ).toBe( '1' );
	} );

	it( 'toggle adds, removes, and refuses past the twenty-seat ceiling', () => {
		let state = withSeats();
		expect( state.pickedSeats ).toEqual( [ 101, 102 ] );
		state = wizardReducer( state, { type: 'toggle_seat', seatId: 101 } );
		expect( state.pickedSeats ).toEqual( [ 102 ] );
		for ( let seat = 200; seat < 230; seat++ ) {
			state = wizardReducer( state, { type: 'toggle_seat', seatId: seat } );
		}
		expect( state.pickedSeats ).toHaveLength( 20 );
	} );

	it( 'claims prune exactly the taken picks, and an untouched pick set is the same state', () => {
		const state = withSeats();
		expect( wizardReducer( state, { type: 'claims_changed', claimed: [ 103 ] } ) ).toBe( state );
		expect( wizardReducer( state, { type: 'claims_changed', claimed: [ 101, 103 ] } ).pickedSeats ).toEqual( [ 102 ] );
	} );

	it( 'the default service fills only a first segment nobody has answered', () => {
		const filled = wizardReducer( fresh(), { type: 'default_service', serviceId: 2 } );
		expect( filled.segments[ 0 ]?.serviceId ).toBe( 2 );
		expect( wizardReducer( withSlot(), { type: 'default_service', serviceId: 2 } ).segments[ 0 ]?.serviceId ).toBe( 1 );
	} );
} );

describe( 'the gate and the fork read one state', () => {
	it( 'whenStepComplete: a slot for a chain, seats for a mapped event, places for an open one', () => {
		const chain = withSlot();
		expect( whenStepComplete( wizardFork( CATALOG, chain.segments ), chain ) ).toBe( true );

		const mapped = withSeats();
		expect( whenStepComplete( wizardFork( CATALOG, mapped.segments ), mapped ) ).toBe( true );
		const unpicked = { ...mapped, pickedSeats: [] };
		expect( whenStepComplete( wizardFork( CATALOG, unpicked.segments ), unpicked ) ).toBe( false );

		let open = fresh();
		open = wizardReducer( open, { type: 'update_segment', index: 0, patch: { serviceId: 6 }, services: CATALOG } );
		open = wizardReducer( open, { type: 'pick_occurrence', id: 50 } );
		expect( whenStepComplete( wizardFork( CATALOG, open.segments ), open ) ).toBe( true );
		const zeroPlaces = { ...open, places: '0' };
		expect( whenStepComplete( wizardFork( CATALOG, zeroPlaces.segments ), zeroPlaces ) ).toBe( false );
	} );

	it( 'placesCount never goes below zero and never NaNs', () => {
		expect( placesCount( { ...fresh(), places: '3' } ) ).toBe( 3 );
		expect( placesCount( { ...fresh(), places: '' } ) ).toBe( 0 );
		expect( placesCount( { ...fresh(), places: '-2' } ) ).toBe( 0 );
	} );
} );

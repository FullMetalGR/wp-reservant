import { render } from '@testing-library/react';
import { ApiError } from '../errors';
import {
	isSeatTaken,
	MAX_SEATS_PER_BOOKING,
	seatPrice,
	toggleSeat,
	useClaimPrune,
	type OccurrenceSeats,
} from '../seating';

/** A two-seat room: seat 1 in a +25% zone priced at 50.00, seat 2 unzoned. */
function room(): OccurrenceSeats {
	return {
		occurrence_id: 40,
		seat_map_id: 9,
		capacity: 2,
		grid: { rows: 1, cols: 2 },
		zones: [ { id: 71, name: 'VIP', palette_slot: 1, kind: 'percent', amount: 25, surcharge_minor: 1000, price_minor: 5000 } ],
		seats: [
			{ id: 1, row: 0, col: 0, label: 'A1', zone_id: 71 },
			{ id: 2, row: 0, col: 1, label: 'A2', zone_id: null },
		],
		claimed: [],
	};
}

describe( 'seatPrice - the server-resolved price, never a client re-derivation', () => {
	it( 'a zoned seat sells at its zone price, an unzoned one at base, an unknown one at base', () => {
		expect( seatPrice( room(), 4000, 1 ) ).toBe( 5000 );
		expect( seatPrice( room(), 4000, 2 ) ).toBe( 4000 );
		expect( seatPrice( room(), 4000, 99 ) ).toBe( 4000 );
	} );

	it( 'a seat whose zone vanished from the response falls back to base rather than throwing', () => {
		const data = room();
		data.zones = [];
		expect( seatPrice( data, 4000, 1 ) ).toBe( 4000 );
	} );
} );

describe( 'toggleSeat - the toggle-with-ceiling rule', () => {
	it( 'adds, removes, and refuses past the server ceiling', () => {
		expect( toggleSeat( [ 1 ], 2 ) ).toEqual( [ 1, 2 ] );
		expect( toggleSeat( [ 1, 2 ], 1 ) ).toEqual( [ 2 ] );
		const full = Array.from( { length: MAX_SEATS_PER_BOOKING }, ( _v, i ) => i + 100 );
		expect( toggleSeat( full, 1 ) ).toBe( full );
	} );
} );

describe( 'isSeatTaken - the reason whose recovery redraws the grid', () => {
	it( 'names only the seat_taken machine reason', () => {
		expect( isSeatTaken( new ApiError( 'reservant_conflict', 'seat_taken', 409, 'That seat was just taken.' ) ) ).toBe( true );
		expect( isSeatTaken( new ApiError( 'reservant_conflict', 'overlap', 409, 'That time was just taken.' ) ) ).toBe( false );
		expect( isSeatTaken( new Error( 'seat_taken' ) ) ).toBe( false );
	} );
} );

describe( 'useClaimPrune - keyed by the claim list content, never its identity', () => {
	function Probe( { claimed, prune }: { claimed: number[] | undefined; prune: ( claimed: number[] ) => void } ) {
		useClaimPrune( claimed, prune );
		return null;
	}

	it( 'fires on arrival and on a content change, not on a refetch minting an equal array', () => {
		const prune = jest.fn();
		const { rerender } = render( <Probe claimed={ undefined } prune={ prune } /> );
		expect( prune ).not.toHaveBeenCalled();

		rerender( <Probe claimed={ [ 3 ] } prune={ prune } /> );
		expect( prune ).toHaveBeenCalledTimes( 1 );

		rerender( <Probe claimed={ [ 3 ] } prune={ prune } /> );
		expect( prune ).toHaveBeenCalledTimes( 1 );

		rerender( <Probe claimed={ [ 3, 5 ] } prune={ prune } /> );
		expect( prune ).toHaveBeenCalledTimes( 2 );
		expect( prune ).toHaveBeenLastCalledWith( [ 3, 5 ] );
	} );
} );

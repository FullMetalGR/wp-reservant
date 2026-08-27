/**
 * The seat-selection cluster both bundles consume against `GET /occurrences/{id}/seats`
 * (`AvailabilityController::seats()`): the wire types, what one seat sells at, the
 * toggle-with-ceiling rule, and the prune that follows a redrawn grid. The admin wizard's
 * `SeatGrid` and the widget's `SeatPicker` are two adapters over this one module - each keeps
 * its own stylesheet vocabulary, neither its own rules - so a change to the server's ceiling,
 * the response shape or the race recovery is one edit both surfaces compile against, instead of
 * two copies a grep has to find.
 */
import { useEffect, useRef } from 'react';
import { ApiError } from './errors';

/** A zone's one price modifier: a flat minor-unit amount, or a percent of the service's base. */
export type ZoneKind = 'flat' | 'percent';

/**
 * Zones arrive with their prices RESOLVED against this occurrence's service (`surcharge_minor`,
 * `price_minor`), so no client ever re-implements the percent maths; `palette_slot` indexes the
 * fixed eight-colour house palette.
 */
export interface OccurrenceSeatsZone {
	id: number;
	name: string;
	palette_slot: number;
	kind: ZoneKind;
	amount: number;
	surcharge_minor: number;
	price_minor: number;
}

/** A seat in grid coordinates - an aisle or a blocked cell is an absent (row, col). */
export interface OccurrenceSeat {
	id: number;
	row: number;
	col: number;
	label: string;
	zone_id: number | null;
}

/**
 * The whole response: the room's canvas, the priced zones, the seats, and `claimed` - the seat
 * ids currently blocking, advisory exactly as availability is (the hold is the only authority).
 */
export interface OccurrenceSeats {
	occurrence_id: number;
	seat_map_id: number;
	capacity: number;
	grid: {
		rows: number;
		cols: number;
	};
	zones: OccurrenceSeatsZone[];
	seats: OccurrenceSeat[];
	claimed: number[];
}

/** The server's per-booking ceiling (`Rest\Admin\BookingsAdminController::MAX_SEATS`), enforced at both pickers too. */
export const MAX_SEATS_PER_BOOKING = 20;

/** The TanStack key family both bundles read the grid through - also what a lost seat race invalidates. */
export const OCCURRENCE_SEATS_KEY = 'occurrence-seats';

/** What one seat sells at on this occurrence: its zone's resolved price, or the base. */
export function seatPrice( data: OccurrenceSeats, basePriceMinor: number, seatId: number ): number {
	const seat = data.seats.find( ( row ) => row.id === seatId );
	if ( undefined === seat || null === seat.zone_id ) {
		return basePriceMinor;
	}
	return data.zones.find( ( zone ) => zone.id === seat.zone_id )?.price_minor ?? basePriceMinor;
}

/** A pick toggled against the ceiling: off if present, on if the ceiling allows, unchanged otherwise. */
export function toggleSeat( current: number[], seatId: number, cap: number = MAX_SEATS_PER_BOOKING ): number[] {
	if ( current.includes( seatId ) ) {
		return current.filter( ( id ) => id !== seatId );
	}
	return current.length >= cap ? current : [ ...current, seatId ];
}

/** Whether a refused hold names a lost seat race - the reason whose recovery redraws the grid. */
export function isSeatTaken( error: unknown ): boolean {
	return error instanceof ApiError && 'seat_taken' === error.message;
}

/**
 * A refetched grid may report seats claimed since they were picked (another buyer's hold, a lost
 * `seat_taken` race whose 409 invalidated the query) - a doomed pick must never travel forward.
 * Calls `prune` with the claim list whenever its CONTENT changes (never the array identity a
 * refetch mints anew); the caller decides what a dying pick means - the widget silently drops
 * it, the wizard also says so in a toast.
 */
export function useClaimPrune( claimed: number[] | undefined, prune: ( claimed: number[] ) => void ): void {
	const pruneRef = useRef( prune );
	pruneRef.current = prune;
	const claimedKey = JSON.stringify( claimed ?? [] );
	useEffect( () => {
		if ( undefined !== claimed ) {
			pruneRef.current( claimed );
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the claim list's content; see the docblock.
	}, [ claimedKey ] );
}

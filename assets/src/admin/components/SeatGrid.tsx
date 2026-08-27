import type { CSSProperties } from 'react';
import { __ } from '@wordpress/i18n';
import type { OccurrenceSeatsResponse } from '../api/types';
import { formatMoney } from '../../shared';

export interface SeatGridProps {
	/** `GET /occurrences/{id}/seats` verbatim - zones arrive price-resolved, claims listed. */
	data: OccurrenceSeatsResponse;
	/** The service's own base price - what an unzoned seat sells at; the response resolves zones only. */
	basePriceMinor: number;
	currency: string;
	picked: number[];
	onToggle: ( seatId: number ) => void;
}

/** What one seat sells at on this occurrence: its zone's resolved price, or the base. */
export function seatPrice( data: OccurrenceSeatsResponse, basePriceMinor: number, seatId: number ): number {
	const seat = data.seats.find( ( row ) => row.id === seatId );
	if ( undefined === seat || null === seat.zone_id ) {
		return basePriceMinor;
	}
	return data.zones.find( ( zone ) => zone.id === seat.zone_id )?.price_minor ?? basePriceMinor;
}

/**
 * The wizard's seat picker: seats only, placed into the same `.rv-seatgrid` CSS the editor
 * paints on, by coordinate - the floor draws itself as absence. A claimed seat stays rendered
 * (the room's shape must not change with its sales) but disabled; a picked seat wins over its
 * zone tint. The legend prices each zone as resolved MONEY for this occurrence, not as the
 * abstract modifier - the operator on the phone is quoting a price, not a formula.
 */
export function SeatGrid( { data, basePriceMinor, currency, picked, onToggle }: SeatGridProps ) {
	const slotByZone = new Map( data.zones.map( ( zone ) => [ zone.id, zone.palette_slot ] ) );
	const claimed = new Set( data.claimed );
	const chosen = new Set( picked );

	return (
		<div className="rv-stack rv-stack--tight">
			<div className="rv-seatgrid-wrap">
				<div className="rv-seatgrid" style={ { '--rv-seatgrid-cols': data.grid.cols } as CSSProperties }>
					{ data.seats.map( ( seat ) => {
						const slot = null === seat.zone_id ? null : slotByZone.get( seat.zone_id ) ?? null;
						const taken = claimed.has( seat.id );
						const isPicked = chosen.has( seat.id );
						return (
							<button
								key={ seat.id }
								type="button"
								className={ [
									'rv-seat',
									null === slot ? '' : `rv-seat--zone-${ slot }`,
									taken ? 'rv-seat--taken' : '',
									isPicked ? 'rv-seat--picked' : '',
								]
									.filter( Boolean )
									.join( ' ' ) }
								style={ { gridColumn: seat.col + 1, gridRow: seat.row + 1 } }
								aria-label={ seat.label }
								aria-pressed={ isPicked }
								disabled={ taken }
								onClick={ () => onToggle( seat.id ) }
							>
								{ seat.label }
							</button>
						);
					} ) }
				</div>
			</div>
			<div className="rv-zonelegend">
				<span className="rv-zonelegend__chip">
					<span className="rv-zonelegend__dot" aria-hidden="true" style={ { background: 'var(--rv-line-strong)' } } />
					{ __( 'Standard', 'reservant' ) } { formatMoney( basePriceMinor, currency ) }
				</span>
				{ data.zones.map( ( zone ) => (
					<span className="rv-zonelegend__chip" key={ zone.id }>
						<span className={ `rv-zonelegend__dot rv-zonelegend__dot--${ zone.palette_slot }` } aria-hidden="true" />
						{ zone.name } { formatMoney( zone.price_minor, currency ) }
					</span>
				) ) }
			</div>
		</div>
	);
}

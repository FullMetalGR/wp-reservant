/**
 * The customer's seat picker for one occurrence of a seat-mapped event - the reason zones can
 * charge more at all: a surcharge is only honest when the person paying it chose the seat that
 * carries it.
 *
 * The room draws as a CSS grid of real `<button>`s, seats placed by coordinate so an absent tile
 * (an aisle, the mouth of a U) is simply empty space. A claimed seat stays rendered - the room's
 * shape must not change with its sales - but disabled and struck; a picked seat is `aria-pressed`
 * with the accent behind it. The legend prices every zone as resolved MONEY for this occurrence
 * (the server's own `price_minor`, never a client re-derivation of the percent maths), and the
 * running line under the grid keeps count and total as picks toggle - the total the hold will
 * price identically under its lock.
 *
 * The picker enforces only what the SERVER enforces: the 20-seat per-booking ceiling
 * (`HoldsController`'s own cap). Capacity, contention and price are the hold's alone -
 * `claimed` here is advisory exactly as availability is, and a lost race lands as the ordinary
 * 409 whose recovery refetches this grid.
 */
import { __, _n, sprintf } from '@wordpress/i18n';
import { formatMoney } from '../../shared';
import type { OccurrenceSeats } from '../api/types';

/** The server's per-booking ceiling (`Rest\Admin\BookingsAdminController::MAX_SEATS`' public twin). */
const MAX_SEATS = 20;

interface SeatPickerProps {
	data: OccurrenceSeats;
	/** The service's own base price - what an unzoned seat sells at. */
	basePriceMinor: number;
	currency: string;
	picked: number[];
	onChange: ( picked: number[] ) => void;
}

/** What one seat sells at on this occurrence: its zone's resolved price, or the base. */
function seatPrice( data: OccurrenceSeats, basePriceMinor: number, seatId: number ): number {
	const seat = data.seats.find( ( row ) => row.id === seatId );
	if ( undefined === seat || null === seat.zone_id ) {
		return basePriceMinor;
	}
	return data.zones.find( ( zone ) => zone.id === seat.zone_id )?.price_minor ?? basePriceMinor;
}

export function SeatPicker( { data, basePriceMinor, currency, picked, onChange }: SeatPickerProps ): JSX.Element {
	const slotByZone = new Map( data.zones.map( ( zone ) => [ zone.id, zone.palette_slot ] ) );
	const claimed = new Set( data.claimed );
	const chosen = new Set( picked );
	const total = picked.reduce( ( sum, id ) => sum + seatPrice( data, basePriceMinor, id ), 0 );

	const toggle = ( seatId: number ): void => {
		if ( chosen.has( seatId ) ) {
			onChange( picked.filter( ( id ) => id !== seatId ) );
			return;
		}
		if ( picked.length >= MAX_SEATS ) {
			return;
		}
		onChange( [ ...picked, seatId ] );
	};

	return (
		<div className="reservant-seat-picker">
			<div className="reservant-seat-grid-wrap">
				<div
					className="reservant-seat-grid"
					role="group"
					aria-label={ __( 'Pick your seats', 'reservant' ) }
					style={ { '--reservant-seat-cols': data.grid.cols } as React.CSSProperties }
				>
					{ data.seats.map( ( seat ) => {
						const slot = null === seat.zone_id ? null : slotByZone.get( seat.zone_id ) ?? null;
						const taken = claimed.has( seat.id );
						const isPicked = chosen.has( seat.id );
						return (
							<button
								key={ seat.id }
								type="button"
								className={ [
									'reservant-seat',
									null === slot ? '' : `reservant-seat--zone-${ slot }`,
									taken ? 'reservant-seat--taken' : '',
									isPicked ? 'reservant-seat--picked' : '',
								]
									.filter( Boolean )
									.join( ' ' ) }
								style={ { gridColumn: seat.col + 1, gridRow: seat.row + 1 } }
								aria-label={ seat.label }
								aria-pressed={ isPicked }
								disabled={ taken }
								onClick={ () => toggle( seat.id ) }
							>
								{ seat.label }
							</button>
						);
					} ) }
				</div>
			</div>
			<ul className="reservant-seat-legend">
				<li className="reservant-seat-legend__entry">
					<span className="reservant-seat-legend__dot" aria-hidden="true" />
					{ __( 'Standard', 'reservant' ) } { formatMoney( basePriceMinor, currency ) }
				</li>
				{ data.zones.map( ( zone ) => (
					<li className="reservant-seat-legend__entry" key={ zone.id }>
						<span
							className={ `reservant-seat-legend__dot reservant-seat-legend__dot--zone-${ zone.palette_slot }` }
							aria-hidden="true"
						/>
						{ zone.name } { formatMoney( zone.price_minor, currency ) }
					</li>
				) ) }
			</ul>
			{ /* role="status", the widget's polite live-region convention: the count and total
			     answer the visitor's own click. */ }
			<p className="reservant-seat-picker__summary" role="status">
				{ 0 === picked.length
					? __( 'Pick at least one seat.', 'reservant' )
					: sprintf(
						/* translators: 1: how many seats are picked. 2: their formatted total price. */
						_n( '%1$d seat - %2$s', '%1$d seats - %2$s', picked.length, 'reservant' ),
						picked.length,
						formatMoney( total, currency )
					) }
			</p>
		</div>
	);
}

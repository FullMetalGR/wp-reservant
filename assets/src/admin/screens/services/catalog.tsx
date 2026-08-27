import type { ReactNode } from 'react';
import { __, _n, sprintf } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { formatMoney } from '../../../shared';
import { formatWhen } from '../../format';
import type { SeatMap, Service, ServiceType } from '../../api/types';
import { RowSelectButton } from '../../components/RowSelectButton';

/**
 * Which slice of the catalog the table shows: everything, or one service type. The tab strip
 * chooses it on a two-module site; a one-module site has no strip and reads its single type here
 * (a filter with one possible value hides itself - the charting rule the tab strip inherits).
 */
export type CatalogView = 'all' | 'appointment' | 'event';

const TAB_ORDER: readonly CatalogView[] = [ 'all', 'appointment', 'event' ];

const STORAGE_KEY = 'reservant-services-tab';

/**
 * The tab the owner had open, or All. Session-scoped on purpose: the choice should survive the
 * round trip through a drawer or a reload, not become configuration - the same ruling that put
 * the booking filters in `sessionStorage`. Storage access is guarded because
 * a browser set to block site data throws on the accessor itself.
 */
export function recallTab(): CatalogView {
	try {
		const stored = window.sessionStorage.getItem( STORAGE_KEY );
		return TAB_ORDER.find( ( tab ) => tab === stored ) ?? 'all';
	} catch {
		return 'all';
	}
}

export function rememberTab( tab: CatalogView ): void {
	try {
		window.sessionStorage.setItem( STORAGE_KEY, tab );
	} catch {
		// The next load starts on All, which is where a fresh session starts anyway.
	}
}

/**
 * An event's dates summarised as a COUNT, never a span or an inferred cadence - there is no
 * stored rule to render, only the filed occurrences.
 * Three states, told apart by the payload alone: nothing filed, a finished or called-off season,
 * and the normal case where "of 24" disambiguates.
 */
function dateSummary( service: Service ): string {
	const total = service.occurrences_total ?? 0;
	if ( 0 === total ) {
		return __( 'No dates yet', 'reservant' );
	}
	return sprintf(
		/* translators: 1: count of upcoming dates, 2: count of all filed dates. */
		__( '%1$d upcoming of %2$d', 'reservant' ),
		service.occurrences_upcoming ?? 0,
		total
	);
}

/** The date under the count - null when nothing lies ahead, and the line simply is not drawn. */
function nextDate( service: Service ): string | null {
	const next = service.next_start_utc;
	if ( null === next || undefined === next ) {
		return null;
	}
	return formatWhen( next, bootConfig().timezone );
}

/** The Type cell as a chip, matching the header chip on the detail page the row routes to. */
function typeChip( type: ServiceType ): ReactNode {
	if ( 'appointment' === type ) {
		return <span className="rv-chip rv-chip--appointment">{ __( 'Appointment', 'reservant' ) }</span>;
	}
	return <span className="rv-chip rv-chip--event">{ __( 'Event', 'reservant' ) }</span>;
}

/**
 * The grey line under an APPOINTMENT's name: how it books, from stored fields alone - the
 * duration, the processing gap when there is one, and how many it takes at once. An event row
 * gets no sub-line at all: the only honest summary of its dates is
 * a count, that count already lives in the Schedule/Dates cell, and inferring a cadence back
 * out of the occurrences was rejected as fragile.
 */
function subLine( service: Service ): string | null {
	if ( 'appointment' !== service.type ) {
		return null;
	}
	const parts = [
		sprintf(
			/* translators: %d: appointment length in minutes. */
			__( '%d min', 'reservant' ),
			service.duration_min
		),
	];
	if ( 0 < service.processing_time_min ) {
		parts.push(
			sprintf(
				/* translators: %d: the processing gap in minutes. */
				__( '%d min gap', 'reservant' ),
				service.processing_time_min
			)
		);
	}
	parts.push(
		sprintf(
			/* translators: %d: how many customers one slot takes at once. */
			__( '%d at a time', 'reservant' ),
			service.capacity
		)
	);
	return parts.join( ', ' );
}

function durationCell( service: Service ): ReactNode {
	return sprintf(
		/* translators: %d: appointment length in minutes. */
		__( '%d min', 'reservant' ),
		service.duration_min
	);
}

/** All's one Schedule column, formatted per type - the reason the tabbed split beat one wide table. */
function scheduleCell( service: Service ): ReactNode {
	if ( 'appointment' === service.type ) {
		return durationCell( service );
	}
	const next = nextDate( service );
	return (
		<>
			{ dateSummary( service ) }
			{ null !== next && (
				<span className="rv-faint" style={ { display: 'block' } }>
					{ sprintf(
						/* translators: %s: the event's next date, in the site's display format. */
						__( 'next %s', 'reservant' ),
						next
					) }
				</span>
			) }
		</>
	);
}

function priceCell( service: Service ): ReactNode {
	return 0 === service.price_minor ? __( 'Free', 'reservant' ) : formatMoney( service.price_minor, service.currency );
}

function paymentCell( service: Service ): ReactNode {
	switch ( service.payment_mode ) {
		case 'free':
			return __( 'Free', 'reservant' );
		case 'online':
			return __( 'Online', 'reservant' );
		default:
			return __( 'On-site', 'reservant' );
	}
}

function statusCell( service: Service ): ReactNode {
	return (
		<span className={ 'active' === service.status ? 'rv-chip rv-chip--live' : 'rv-chip rv-chip--past' }>
			{ 'active' === service.status ? __( 'Active', 'reservant' ) : __( 'Inactive', 'reservant' ) }
		</span>
	);
}

interface Column {
	header: string;
	cell: ( service: Service, seatMaps: SeatMap[] ) => ReactNode;
	numeric?: boolean;
}

/**
 * Seats reads the seat map's name when one is set - "which events sell against a grid" is the
 * question this column answers. The row's own `seat_map_name` comes first because the map LIST is
 * a seat-maps-owned route: on a lapsed packaging it never loads, while the shared services route
 * still has to name what was sold.
 */
function seatsCell( service: Service, seatMaps: SeatMap[] ): ReactNode {
	if ( null === service.seat_map_id ) {
		return service.capacity;
	}
	return (
		service.seat_map_name ??
		seatMaps.find( ( map ) => map.id === service.seat_map_id )?.name ??
		__( 'Seat map', 'reservant' )
	);
}

/**
 * The three column sets: All carries the one Schedule column that means
 * something for both types; the per-type tabs carry their natural columns; Seats appears ONLY on
 * the Events tab, because on All it would sit empty on every appointment row - the exact fault
 * the tabbed split was chosen over one wide table to avoid.
 */
function columnsFor( view: CatalogView ): Column[] {
	const id: Column = { header: __( 'ID', 'reservant' ), cell: ( service ) => service.id, numeric: true };
	const price: Column = { header: __( 'Price', 'reservant' ), cell: priceCell };
	const status: Column = { header: __( 'Status', 'reservant' ), cell: statusCell };

	if ( 'appointment' === view ) {
		return [
			id,
			{ header: __( 'Duration', 'reservant' ), cell: durationCell },
			price,
			{ header: __( 'Payment', 'reservant' ), cell: paymentCell },
			status,
		];
	}
	if ( 'event' === view ) {
		return [
			id,
			{ header: __( 'Dates', 'reservant' ), cell: dateSummary },
			{ header: __( 'Next', 'reservant' ), cell: ( service ) => nextDate( service ) ?? '-' },
			{ header: __( 'Seats', 'reservant' ), cell: seatsCell },
			price,
			status,
		];
	}
	return [
		id,
		{ header: __( 'Type', 'reservant' ), cell: ( service ) => typeChip( service.type ) },
		{ header: __( 'Schedule', 'reservant' ), cell: scheduleCell },
		price,
		status,
	];
}

/** The panel head's title names the slice on show, so the count beside it has a subject. */
function viewTitle( view: CatalogView ): string {
	if ( 'appointment' === view ) {
		return __( 'Appointments', 'reservant' );
	}
	if ( 'event' === view ) {
		return __( 'Events', 'reservant' );
	}
	return __( 'All services', 'reservant' );
}

export interface CatalogTableProps {
	view: CatalogView;
	services: Service[];
	seatMaps: SeatMap[];
	selectedId: number | null;
	onSelect: ( service: Service ) => void;
}

/** One catalog table at a time, its columns chosen by the view. The Name column stays second whatever the view - it is the row's handle. */
export function CatalogTable( { view, services, seatMaps, selectedId, onSelect }: CatalogTableProps ) {
	if ( 0 === services.length ) {
		return (
			<div className="rv-panel rv-empty">
				<p className="rv-empty__title">{ __( 'No services yet', 'reservant' ) }</p>
				<p>{ __( 'A service is the thing a customer books. Add the first one from the button above.', 'reservant' ) }</p>
			</div>
		);
	}

	const columns = columnsFor( view );

	// One card, not a panel holding a second table card: `.rv-panel` and `.rv-tablewrap` paint
	// the same border and surface, so both classes on one element gives the head and the table a
	// single shared edge while keeping the wrap's own overflow scrolling.
	return (
		<div className="rv-panel rv-tablewrap">
			<div className="rv-panel__head">
				<h3 className="rv-panel__title">{ viewTitle( view ) }</h3>
				<span className="rv-panel__meta">
					{ sprintf(
						/* translators: %d: how many services the table below shows. */
						_n( '%d service', '%d services', services.length, 'reservant' ),
						services.length
					) }
				</span>
			</div>
			<table className="rv-table">
				<thead>
					<tr>
						{ /* The id is what the block's appearance panel and the shortcode's
						     service="" attribute ask for - this table is the one place an owner
						     can read it (Task 17). */ }
						<th>{ columns[ 0 ]?.header }</th>
						<th>{ __( 'Name', 'reservant' ) }</th>
						{ columns.slice( 1 ).map( ( column ) => (
							<th key={ column.header }>{ column.header }</th>
						) ) }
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
							<td className="rv-num">{ columns[ 0 ]?.cell( service, seatMaps ) }</td>
							<td>
								<RowSelectButton
									label={ service.name }
									isSelected={ service.id === selectedId }
									onSelect={ () => onSelect( service ) }
								/>
								{ null !== subLine( service ) && (
									<span className="rv-faint" style={ { display: 'block' } }>
										{ subLine( service ) }
									</span>
								) }
							</td>
							{ columns.slice( 1 ).map( ( column ) => (
								<td key={ column.header }>{ column.cell( service, seatMaps ) }</td>
							) ) }
						</tr>
					) ) }
				</tbody>
			</table>
		</div>
	);
}

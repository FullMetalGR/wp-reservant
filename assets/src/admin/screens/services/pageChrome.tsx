import type { ReactNode } from 'react';
import { __ } from '@wordpress/i18n';
import type { Service, ServiceType } from '../../api/types';
import { rememberTab } from './catalog';

/**
 * The page furniture every service detail page shares: the breadcrumb trail, the header chips,
 * and the panel shell each named section renders as. One module because the appointment page,
 * the event page and the create pages must stay the same page KIND to an owner walking between
 * them - same way in, same way back, same chips meaning the same things - while deliberately
 * not sharing a body (the two detail pages compose the same field groups into different shells,
 * and that split is settled).
 */

/** Returns to the catalog, parked on `tab` when one is named - the crumb's own way back. */
function toCatalog( event: React.MouseEvent, tab?: ServiceType ): void {
	// The anchor's own `#/` navigation would also land on the catalog; it is intercepted so the
	// hash ends up `''`, which is the value the rest of the admin writes for "no detail open"
	// and the one the tests and `App.parseHash` treat as canonical.
	event.preventDefault();
	if ( undefined !== tab ) {
		rememberTab( tab );
	}
	window.location.hash = '';
}

export interface ServiceCrumbsProps {
	type: ServiceType;
	/** The trail's last item: the service's name, or "New appointment"/"New event" while creating. */
	name: string;
}

/**
 * "Services / Appointments / Colour and toner". The first two crumbs are links back to the
 * catalog; the typed one also parks the tab strip on its type, so the list an owner lands on is
 * the list this page belongs to. The last item is the page itself and is not a link - the trail
 * always ends where the operator already stands.
 */
export function ServiceCrumbs( { type, name }: ServiceCrumbsProps ) {
	const typeCrumb = 'appointment' === type ? __( 'Appointments', 'reservant' ) : __( 'Events', 'reservant' );
	return (
		<nav className="rv-crumbs" aria-label={ __( 'Breadcrumb', 'reservant' ) }>
			<a href="#/" onClick={ ( event ) => toCatalog( event ) }>
				{ __( 'Services', 'reservant' ) }
			</a>
			<span aria-hidden="true">/</span>
			<a href="#/" onClick={ ( event ) => toCatalog( event, type ) }>
				{ typeCrumb }
			</a>
			<span aria-hidden="true">/</span>
			<span>{ name }</span>
		</nav>
	);
}

/** The type as a chip, never a control: the choice was which create button got pressed, and a booked service refuses a change with 409 `type_locked` anyway. */
export function TypeChip( { type }: { type: ServiceType } ) {
	if ( 'appointment' === type ) {
		return <span className="rv-chip rv-chip--appointment">{ __( 'Appointment', 'reservant' ) }</span>;
	}
	return <span className="rv-chip rv-chip--event">{ __( 'Event', 'reservant' ) }</span>;
}

/** Active is the live state and reads as such; Inactive recedes the way a past date does. */
export function StatusChip( { status }: { status: Service[ 'status' ] } ) {
	return (
		<span className={ 'active' === status ? 'rv-chip rv-chip--live' : 'rv-chip rv-chip--past' }>
			{ 'active' === status ? __( 'Active', 'reservant' ) : __( 'Inactive', 'reservant' ) }
		</span>
	);
}

export interface PanelSectionProps {
	title: string;
	/** The head's right-hand note - "Appointment only" on Timing, "2 of 4 selected" on Staff. */
	meta?: string;
	/** The red tint for the one section an operator should hesitate over. */
	danger?: boolean;
	children: ReactNode;
}

/**
 * One named section of a detail page: a `.rv-panel` with the head and body the pattern demands.
 * A bare panel around a heading gives zero padding and the heading collides with the border -
 * that was the shipped appointment page - so the head/body split is not optional here.
 */
export function PanelSection( { title, meta, danger = false, children }: PanelSectionProps ) {
	return (
		<section className={ danger ? 'rv-panel rv-panel--danger' : 'rv-panel' }>
			<div className="rv-panel__head">
				<h3 className="rv-panel__title">{ title }</h3>
				{ undefined !== meta && <span className="rv-panel__meta">{ meta }</span> }
			</div>
			<div className="rv-panel__body rv-stack">{ children }</div>
		</section>
	);
}

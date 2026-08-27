import { useState } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { Button, CheckboxControl, Notice, SegmentedControl, Spinner } from '../components/ui';
import { entitled } from '../entitlements';
import { useSeatMaps, useServices } from '../api/queries';
import type { Service, ServiceType } from '../api/types';
import { CatalogTable, recallTab, rememberTab, type CatalogView } from './services/catalog';
import { NewServiceButton } from './services/NewServiceButton';
import { AppointmentDetailPage } from './services/AppointmentDetailPage';
import { NewServicePage } from './services/NewServicePage';
import { EventDetailPage } from './events/EventDetailPage';

/**
 * The service types this catalog can hold MORE of (the licence's answer) unioned with the types
 * already in the list. The union is what keeps a record reachable after its module lapses: losing
 * `events` removes the ability to file more events, never the sold ones from the table - so the
 * tab strip stays if rows of both types exist, while creation follows the entitlement alone.
 * Reading only the rows was rejected because it flickers with the fetch and hides the events
 * tab on a brand new two-module site - exactly when an owner is looking for it.
 */
function availableTypes( services: Service[] ): ServiceType[] {
	const types: ServiceType[] = [ 'appointment', 'event' ];
	return types.filter(
		( type ) => creatableTypes().includes( type ) || services.some( ( service ) => service.type === type )
	);
}

/** The types this site's licence lets it create - what the New service menu offers and the tab union starts from. */
function creatableTypes(): ServiceType[] {
	const types: ServiceType[] = [ 'appointment', 'event' ];
	return types.filter( ( type ) => entitled( 'appointment' === type ? 'appointments' : 'events' ) );
}

export interface ServicesScreenProps {
	/** The detail hash's id, from `App.parseHash` - absent on the bare catalog URL. */
	id?: string;
}

/**
 * The hash id resolved to its page: the two typed create forms, an event's page, an appointment's
 * page, or the not-found notice. A service's editor is a PAGE, not a dialog,
 * so the catalog and the detail views share this screen the way `BookingsScreen` shares its list
 * with the booking dialog: the wp-admin page stays `reservant-services` and the hash carries only
 * the service id.
 */
function ServiceDetailRoute( { id }: { id: string } ) {
	const servicesQuery = useServices();

	// The two create hashes need no catalog: the type is in the hash, decided by which button was
	// pressed. An unentitled type falls through to not-found - the create buttons for it do not
	// exist, so this hash was typed, and a form here would offer a save the server refuses with
	// 403 feature_required.
	if ( 'new-appointment' === id && entitled( 'appointments' ) ) {
		return <NewServicePage type="appointment" />;
	}
	if ( 'new-event' === id && entitled( 'events' ) ) {
		return <NewServicePage type="event" />;
	}

	if ( servicesQuery.isLoading ) {
		return <Spinner />;
	}
	if ( servicesQuery.isError ) {
		return (
			<Notice status="error" isDismissible={ false }>
				{ __( 'Could not load services.', 'reservant' ) }
			</Notice>
		);
	}

	const service = ( servicesQuery.data ?? [] ).find( ( row ) => row.id === Number( id ) );
	if ( undefined === service ) {
		return (
			<div className="rv-stack">
				<div>
					<Button variant="link" onClick={ () => ( window.location.hash = '' ) }>
						{ __( 'Back to the list', 'reservant' ) }
					</Button>
				</div>
				<Notice status="warning" isDismissible={ false }>
					{ __( 'No service with this id.', 'reservant' ) }
				</Notice>
			</div>
		);
	}

	if ( 'event' === service.type ) {
		return <EventDetailPage service={ service } />;
	}
	return <AppointmentDetailPage service={ service } />;
}

export function ServicesScreen( { id }: ServicesScreenProps ) {
	// Branch before any hook: the catalog and a detail page each own their own hook set, and the
	// route key App puts on the error boundary remounts this component when the hash id changes.
	if ( undefined !== id ) {
		return <ServiceDetailRoute id={ id } />;
	}
	return <ServiceCatalog />;
}

/**
 * The service catalog: ONE list for both service types, tabbed All / Appointments / Events with
 * counts on a two-module site, plus the one New service menu button (`NewServiceButton`) and the
 * per-view column sets (`CatalogTable`). The Events menu entry is gone; this
 * screen is where an owner meets their events now, under whatever label the licence gives it
 * (`AdminPage::labelFor()`).
 *
 * The catalog holds no editor of its own any more: a row routes to the service's page, where the
 * form, the status flip and the delete flow live. "Show inactive services" is what keeps
 * deactivation a two-way door - the list is the full catalog, so a resting row can be listed,
 * opened and flipped back to Active from its own page.
 */
function ServiceCatalog() {
	const servicesQuery = useServices();
	const seatMapsQuery = useSeatMaps( entitled( 'seat-maps' ) );
	const [ showInactive, setShowInactive ] = useState( false );

	const allServices = servicesQuery.data ?? [];
	// A VIEW filter, not a fetch filter - `useServices()` returns the full catalog, inactive rows
	// included, which is what makes the toggle instant and a deactivated service reachable at all.
	const services = allServices.filter( ( service ) => showInactive || 'active' === service.status );
	const inactiveCount = allServices.filter( ( service ) => 'inactive' === service.status ).length;

	// One tab strip over one panel (the tabbed split): All, Appointments and
	// Events, each counting what the table under it would show - the counts follow the inactive
	// toggle, because a count that disagrees with the rows on screen reads as a bug and whoever
	// investigates will be right. A single-type catalog has no strip at all: a filter with one
	// possible value hides itself, and the page title already carries the one type's name.
	const available = availableTypes( allServices );
	const tabbed = 2 === available.length;
	// Seeded from sessionStorage and written back on every change: the tab the owner left open is
	// the tab they come back to after a booking or a reload, for this browser tab only. This
	// memory is what replaced the owner-facing module toggle - a mature site
	// living on one type parks the strip there once, and entitlement stays the only real switch.
	const [ tab, setTab ] = useState< CatalogView >( recallTab );
	const view: CatalogView = tabbed ? tab : available[ 0 ] ?? 'all';

	function changeTab( next: CatalogView ): void {
		setTab( next );
		rememberTab( next );
	}
	const visibleServices = 'all' === view ? services : services.filter( ( service ) => service.type === view );
	const typeCount = ( type: ServiceType ): number => services.filter( ( service ) => service.type === type ).length;
	const creatable = creatableTypes();

	return (
		<div className="rv-stack">
			{ servicesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load services.', 'reservant' ) }
				</Notice>
			) }
			{ servicesQuery.isLoading && <Spinner /> }

			{ /* One row holds the whole-catalog gestures, the way the bookings filter bar does:
			     the New service menu on the left, the type strip against the right edge. The left
			     slot is a div so the strip keeps its seat even when a lapsed licence leaves
			     nothing to create and `NewServiceButton` renders null. */ }
			{ ( 0 < creatable.length || tabbed ) && (
				<div className="rv-row rv-row--spread">
					<div>
						<NewServiceButton
							creatable={ creatable }
							onCreate={ ( type ) => {
								// The type arrives decided - it is which menu entry got pressed - and the
								// blank form is the detail page in create mode (`NewServicePage`).
								window.location.hash = 'event' === type ? '#/new-event' : '#/new-appointment';
							} }
						/>
					</div>
					{ tabbed && (
						<SegmentedControl
							label={ __( 'Service type', 'reservant' ) }
							value={ view }
							options={ [
								{
									value: 'all',
									/* translators: %d: how many services the list shows. */
									label: sprintf( __( 'All (%d)', 'reservant' ), services.length ),
								},
								{
									value: 'appointment',
									/* translators: %d: how many appointment services the list shows. */
									label: sprintf( __( 'Appointments (%d)', 'reservant' ), typeCount( 'appointment' ) ),
								},
								{
									value: 'event',
									/* translators: %d: how many event services the list shows. */
									label: sprintf( __( 'Events (%d)', 'reservant' ), typeCount( 'event' ) ),
								},
							] }
							onChange={ changeTab }
						/>
					) }
				</div>
			) }

			<CheckboxControl
				__nextHasNoMarginBottom
				label={ sprintf(
					/* translators: %d: how many inactive services exist. */
					__( 'Show inactive services (%d)', 'reservant' ),
					inactiveCount
				) }
				checked={ showInactive }
				onChange={ setShowInactive }
			/>

			<CatalogTable
				view={ view }
				services={ visibleServices }
				seatMaps={ seatMapsQuery.data ?? [] }
				selectedId={ null }
				onSelect={ ( service ) => {
					// The row routes to the service's own page - the detail-only hash convention
					// (`App.parseHash`), exactly as a bookings row routes to its booking.
					window.location.hash = `#/${ service.id }`;
				} }
			/>
		</div>
	);
}

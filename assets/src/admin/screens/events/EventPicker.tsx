import { __, sprintf } from '@wordpress/i18n';
import { Notice, SelectControl } from '../../components/ui';
import type { Service } from '../../api/types';

/**
 * Event services only - an occurrence has no meaning for an appointment service. Inactive event
 * services are offered too, marked as such: their existing occurrences still exist and may still
 * need cancelling, which the events screen is the only place to do.
 */
function eventServiceOptions( services: Service[] ): { label: string; value: string }[] {
	return [
		{ label: __( 'Select an event', 'reservant' ), value: '0' },
		...services
			.filter( ( service ) => 'event' === service.type )
			.map( ( service ) => ( {
				label:
					'inactive' === service.status
						? sprintf(
								/* translators: %s: service name. */
								__( '%s (inactive)', 'reservant' ),
								service.name
						  )
						: service.name,
				value: String( service.id ),
			} ) ),
	];
}

interface EventPickerProps {
	services: Service[];
	isLoading: boolean;
	isError: boolean;
	serviceId: number;
	onChange: ( serviceId: number ) => void;
}

/**
 * The screen's header block: choose the event whose schedule the rest of the screen shows. It
 * carries its own two off-states - the services catalog failed to load, and nothing picked yet,
 * the latter worded by whether any event service even exists to pick.
 */
export function EventPicker( { services, isLoading, isError, serviceId, onChange }: EventPickerProps ) {
	const hasEventService = services.some( ( service ) => 'event' === service.type );

	return (
		<>
			{ isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load services.', 'reservant' ) }
				</Notice>
			) }

			<SelectControl
				__next40pxDefaultSize
				__nextHasNoMarginBottom
				label={ __( 'Event', 'reservant' ) }
				value={ String( serviceId ) }
				options={ eventServiceOptions( services ) }
				onChange={ ( value ) => onChange( Number( value ) ) }
			/>

			{ 0 === serviceId && ! isLoading && (
				<div className="rv-panel rv-empty">
					<p className="rv-empty__title">{ __( 'Pick an event', 'reservant' ) }</p>
					<p>
						{ hasEventService
							? __( 'Its scheduled dates, and how full each one is, appear here.', 'reservant' )
							: __( 'There are no event services yet. Create one under Services first.', 'reservant' ) }
					</p>
				</div>
			) }
		</>
	);
}

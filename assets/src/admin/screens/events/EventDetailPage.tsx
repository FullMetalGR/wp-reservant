import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { bootConfig } from '../../boot';
import { entitled } from '../../entitlements';
import { Notice, Spinner } from '../../components/ui';
import { useCancelOccurrence, useCreateOccurrences, useOccurrences, useSaveOccurrence, useSeatMaps } from '../../api/queries';
import type { Occurrence, Service } from '../../api/types';
import { ServiceCrumbs, StatusChip, TypeChip } from '../services/pageChrome';
import { CancelOccurrenceModal } from './CancelOccurrenceModal';
import { DatesPanel } from './DatesPanel';
import { EditOccurrenceModal } from './EditOccurrenceModal';
import { EventSettings } from './EventSettings';

interface EventDetailPageProps {
	service: Service;
}

/**
 * One event, on its own page: `admin.php?page=reservant-services#/{id}` (the catalog row routes
 * here, and the old Events screen is gone). The page is its dates; the event's own fields
 * ride in a strip above them. The "N filed, N upcoming" summary lives on the dates panel's own
 * head (`DatesPanel` derives it), where the count and the rows it counts share one card.
 */
export function EventDetailPage( { service }: EventDetailPageProps ) {
	const { timezone } = bootConfig();
	const occurrencesQuery = useOccurrences( service.id );
	// The route exists only where the addon does; on any other packaging the names come off the
	// service row itself (`seat_map_name`).
	const seatMapsQuery = useSeatMaps( entitled( 'seat-maps' ) );
	const occurrences = occurrencesQuery.data ?? [];

	// The per-row overlays and their pipes, owned here for the reasons the old Events screen
	// spelled out: `isPending` is per-hook-instance, and the cancel confirm closes before its
	// answer lands, so its toast and 409 notice must ride on a hook that outlives it.
	const saveOccurrence = useSaveOccurrence();
	const createOccurrences = useCreateOccurrences();
	const cancelOccurrence = useCancelOccurrence();
	const [ editTarget, setEditTarget ] = useState< Occurrence | null >( null );
	const [ cancelTarget, setCancelTarget ] = useState< Occurrence | null >( null );
	const [ cancelConflict, setCancelConflict ] = useState< number | null >( null );

	// A seat-mapped event derives every date's capacity from its grid; a plain one takes the
	// typed number. Same split the occurrence form fields key on.
	const needsCapacity = null === service.seat_map_id;
	const showSeatMapNote = null !== service.seat_map_id;

	return (
		<div className="rv-stack">
			<ServiceCrumbs type="event" name={ service.name } />

			<header className="rv-titlerow">
				<h2 className="rv-titlerow__name">{ service.name }</h2>
				<TypeChip type="event" />
				<StatusChip status={ service.status } />
			</header>

			{ occurrencesQuery.isError && (
				<Notice status="error" isDismissible={ false }>
					{ __( 'Could not load occurrences.', 'reservant' ) }
				</Notice>
			) }
			{ occurrencesQuery.isLoading && <Spinner /> }

			{ /* Mounted after the dates settle because whether the strip STARTS expanded is their
			     answer: a dateless event opens on its form, a running one on its list. */ }
			{ occurrencesQuery.isSuccess && (
				<EventSettings service={ service } seatMaps={ seatMapsQuery.data ?? [] } startOpen={ 0 === occurrences.length } />
			) }

			{ cancelConflict !== null && (
				<Notice status="warning" isDismissible={ false } onRemove={ () => setCancelConflict( null ) }>
					{ __( 'This occurrence still has active bookings and cannot be cancelled.', 'reservant' ) }
				</Notice>
			) }

			{ occurrencesQuery.isSuccess && (
				<DatesPanel
					service={ service }
					occurrences={ occurrences }
					timezone={ timezone }
					needsCapacity={ needsCapacity }
					showSeatMapNote={ showSeatMapNote }
					onEdit={ setEditTarget }
					onCancel={ setCancelTarget }
					saveOccurrence={ saveOccurrence }
					createOccurrences={ createOccurrences }
				/>
			) }

			{ null !== editTarget && (
				<EditOccurrenceModal
					key={ editTarget.id }
					occurrence={ editTarget }
					needsCapacity={ needsCapacity }
					showSeatMapNote={ showSeatMapNote }
					timezone={ timezone }
					saveOccurrence={ saveOccurrence }
					onClose={ () => setEditTarget( null ) }
				/>
			) }

			{ null !== cancelTarget && (
				<CancelOccurrenceModal
					occurrence={ cancelTarget }
					cancelOccurrence={ cancelOccurrence }
					onClose={ () => setCancelTarget( null ) }
					onConflict={ setCancelConflict }
				/>
			) }
		</div>
	);
}

import { useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import type { UseQueryResult } from '@tanstack/react-query';
import { Button, CheckboxControl, DateField, Notice, Spinner, TextControl, TimeField } from '../../components/ui';
import { useAddException, useExceptions, useRemoveException, type ExceptionInput } from '../../api/queries';
import type { AvailabilityExceptionListItem } from '../../api/types';
import { useToasts } from '../../components/Toasts';
import { formatClock, formatDay } from '../../format';
import { errorMessage } from '../../../shared';

export interface BlackoutFormState {
	date: string;
	closedAllDay: boolean;
	startTime: string;
	endTime: string;
	reason: string;
}

function blankBlackoutForm(): BlackoutFormState {
	return { date: '', closedAllDay: true, startTime: '09:00', endTime: '17:00', reason: '' };
}

interface ExceptionsListProps {
	exceptions: AvailabilityExceptionListItem[];
	onDelete: ( exception: AvailabilityExceptionListItem ) => void;
	isBusy: boolean;
	isLoading: boolean;
}

/**
 * Backed by `useExceptions()` (`GET /admin/exceptions`, Task 16b) - a null `start_time` marks an
 * all-day closure, matching `AvailabilityExceptionListItem`'s shape. The rows spell the wire's
 * `date` and times through `formatDay`/`formatClock`, never `formatWhen`: these are site-local
 * wall-clock values with no instant in them, and a timezone conversion applied here would shift
 * a closure onto the wrong day for any site whose timezone is not the reader's machine's.
 *
 * The list carries no heading of its own: both places it renders already name it - the panel head
 * on the Staff screen, the "Exceptions" heading in the drawer - and a second title directly under
 * either was saying the same thing twice. Each row spreads the date against its Delete so the
 * action sits on the line it removes rather than trailing the text at whatever width the date
 * happens to end.
 */
function ExceptionsList( { exceptions, onDelete, isBusy, isLoading }: ExceptionsListProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			{ isLoading && <Spinner /> }
			{ ! isLoading && 0 === exceptions.length && <p className="rv-faint">{ __( 'No dates on record.', 'reservant' ) }</p> }
			{ 0 < exceptions.length && (
				<ul className="rv-stack rv-stack--tight">
					{ exceptions.map( ( exception ) => (
						<li key={ exception.id } className="rv-row rv-row--spread">
							<span>
								{ null === exception.start_time
									? formatDay( exception.date )
									: `${ formatDay( exception.date ) } (${ formatClock( exception.start_time ) }-${ formatClock( exception.end_time ?? '' ) })` }
							</span>
							<Button variant="link" isBusy={ isBusy } onClick={ () => onDelete( exception ) }>
								{ __( 'Delete', 'reservant' ) }
							</Button>
						</li>
					) ) }
				</ul>
			) }
		</div>
	);
}

interface AddExceptionFormProps {
	form: BlackoutFormState;
	onChange: ( patch: Partial< BlackoutFormState > ) => void;
	onSubmit: () => void;
	isBusy: boolean;
}

/**
 * The blackout add form. `DateField`/`TimeField` here since the drawer move: the wire wants
 * `date` as `YYYY-MM-DD` and the two times as `HH:mm` (`ResourcesAdminController::
 * sanitizeException()` - a regex on each), which is exactly what both fields emit; the native
 * inputs they replace rendered the READER's locale, so the same site showed two admins two
 * different date orders.
 *
 * Laid out as the house pair grid rather than the single `.rv-row` it used to be: that row
 * centre-aligned labelled fields, a bare checkbox and a button, three controls of three different
 * heights, so nothing in it lined up with anything else. The grid ranks like with like - two
 * labelled fields per row, the checkbox and the button on lines of their own - and it is the same
 * shape at the panel's width on the Staff screen and at the drawer's inside the editor.
 */
function AddExceptionForm( { form, onChange, onSubmit, isBusy }: AddExceptionFormProps ) {
	return (
		<div className="rv-stack rv-stack--tight">
			<div className="rv-grid--pair">
				<DateField
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Date', 'reservant' ) }
					value={ form.date }
					onChange={ ( value ) => onChange( { date: value } ) }
				/>
				<TextControl
					__next40pxDefaultSize
					__nextHasNoMarginBottom
					label={ __( 'Reason (note only, not stored)', 'reservant' ) }
					value={ form.reason }
					onChange={ ( value ) => onChange( { reason: value } ) }
				/>
			</div>
			<CheckboxControl
				__nextHasNoMarginBottom
				label={ __( 'Closed all day', 'reservant' ) }
				checked={ form.closedAllDay }
				onChange={ ( value ) => onChange( { closedAllDay: value } ) }
			/>
			{ ! form.closedAllDay && (
				<div className="rv-grid--pair">
					<TimeField
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'Start', 'reservant' ) }
						value={ form.startTime }
						onChange={ ( value ) => onChange( { startTime: value } ) }
					/>
					<TimeField
						__next40pxDefaultSize
						__nextHasNoMarginBottom
						label={ __( 'End', 'reservant' ) }
						value={ form.endTime }
						onChange={ ( value ) => onChange( { endTime: value } ) }
					/>
				</div>
			) }
			<Button variant="secondary" disabled={ '' === form.date.trim() } isBusy={ isBusy } onClick={ onSubmit }>
				{ __( 'Add date', 'reservant' ) }
			</Button>
		</div>
	);
}

interface BlackoutPanelProps {
	errorText: string;
	query: UseQueryResult< AvailabilityExceptionListItem[], Error >;
	form: BlackoutFormState;
	onChangeForm: ( patch: Partial< BlackoutFormState > ) => void;
	onSubmit: () => void;
	onDelete: ( exception: AvailabilityExceptionListItem ) => void;
	addBusy: boolean;
	removeBusy: boolean;
}

/**
 * One blackout panel: load-error notice, the dates on record, and the add row. Rendered twice -
 * business-wide under the table, per-resource inside the drawer - with only the backing query,
 * form and handlers differing (all handed out by `useBlackouts()`).
 */
export function BlackoutPanel( { errorText, query, form, onChangeForm, onSubmit, onDelete, addBusy, removeBusy }: BlackoutPanelProps ) {
	return (
		<>
			{ query.isError && (
				<Notice status="error" isDismissible={ false }>
					{ errorText }
				</Notice>
			) }
			<ExceptionsList
				exceptions={ query.data ?? [] }
				onDelete={ onDelete }
				isBusy={ removeBusy }
				isLoading={ query.isLoading }
			/>
			<AddExceptionForm form={ form } onChange={ onChangeForm } onSubmit={ onSubmit } isBusy={ addBusy } />
		</>
	);
}

function exceptionPayload( blackout: BlackoutFormState, resourceId: number | null ): ExceptionInput {
	return {
		resourceId,
		date: blackout.date,
		start_time: blackout.closedAllDay ? undefined : blackout.startTime,
		end_time: blackout.closedAllDay ? undefined : blackout.endTime,
		reason: '' === blackout.reason.trim() ? undefined : blackout.reason,
	};
}

/** Everything the two blackout panels run on: their forms, their queries, and their add/remove handlers. */
export interface BlackoutsController {
	resourceForm: BlackoutFormState;
	patchResourceForm: ( patch: Partial< BlackoutFormState > ) => void;
	addResourceException: () => void;
	removeResourceException: ( exception: AvailabilityExceptionListItem ) => void;
	resourceQuery: UseQueryResult< AvailabilityExceptionListItem[], Error >;
	businessForm: BlackoutFormState;
	patchBusinessForm: ( patch: Partial< BlackoutFormState > ) => void;
	addBusinessBlackout: () => void;
	removeBusinessBlackout: ( exception: AvailabilityExceptionListItem ) => void;
	businessQuery: UseQueryResult< AvailabilityExceptionListItem[], Error >;
	addPending: boolean;
	removePending: boolean;
}

/**
 * Both exceptions panels are backed by `useExceptions()` (`GET /admin/exceptions`, Task 16b
 * gap-filler): the business-wide panel calls it with no `resourceId` (business-wide rows only), the
 * per-resource panel calls it with the selected resource's id. Neither keeps its own
 * session-tracking state any more - `useAddException`/`useRemoveException` invalidate the matching
 * `useExceptions()` cache entry on success, so a reload (or another admin's edit, on next refetch)
 * is always reflected rather than only what THIS screen session has added or removed.
 *
 * One `useAddException` and one `useRemoveException` instance serve BOTH panels, so either panel's
 * in-flight mutation shows as busy on the other too - exactly the shared-instance behaviour the
 * screen had before this hook existed.
 */
export function useBlackouts( selectedId: number | null ): BlackoutsController {
	const { addToast } = useToasts();
	const addException = useAddException();
	const removeException = useRemoveException();
	const [ resourceForm, setResourceForm ] = useState< BlackoutFormState >( blankBlackoutForm() );
	const [ businessForm, setBusinessForm ] = useState< BlackoutFormState >( blankBlackoutForm() );

	const businessQuery = useExceptions();
	// `selectedId ?? undefined` falls back to the business-wide query when nothing is selected - the
	// per-resource panel that consumes this is only rendered once `selected` is non-null, so that
	// fallback result is fetched (react-query dedupes it against `businessQuery`'s own identical
	// key) but never actually displayed.
	const resourceQuery = useExceptions( selectedId ?? undefined );

	function patchResourceForm( patch: Partial< BlackoutFormState > ): void {
		setResourceForm( ( current ) => ( { ...current, ...patch } ) );
	}

	function patchBusinessForm( patch: Partial< BlackoutFormState > ): void {
		setBusinessForm( ( current ) => ( { ...current, ...patch } ) );
	}

	function addResourceException(): void {
		if ( null === selectedId ) {
			return;
		}
		addException.mutate( exceptionPayload( resourceForm, selectedId ), {
			onSuccess: () => {
				addToast( __( 'Blackout date added.', 'reservant' ) );
				setResourceForm( blankBlackoutForm() );
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	function removeResourceException( exception: AvailabilityExceptionListItem ): void {
		if ( null === selectedId ) {
			return;
		}
		removeException.mutate(
			{
				resourceId: selectedId,
				date: exception.date,
				start_time: exception.start_time ?? undefined,
				end_time: exception.end_time ?? undefined,
			},
			{
				onSuccess: () => addToast( __( 'Blackout date removed.', 'reservant' ) ),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	function addBusinessBlackout(): void {
		addException.mutate( exceptionPayload( businessForm, null ), {
			onSuccess: () => {
				addToast( __( 'Business-wide blackout added.', 'reservant' ) );
				setBusinessForm( blankBlackoutForm() );
			},
			onError: ( error ) => addToast( errorMessage( error ), 'error' ),
		} );
	}

	function removeBusinessBlackout( exception: AvailabilityExceptionListItem ): void {
		removeException.mutate(
			{
				resourceId: null,
				date: exception.date,
				start_time: exception.start_time ?? undefined,
				end_time: exception.end_time ?? undefined,
			},
			{
				onSuccess: () => addToast( __( 'Business-wide blackout removed.', 'reservant' ) ),
				onError: ( error ) => addToast( errorMessage( error ), 'error' ),
			}
		);
	}

	return {
		resourceForm,
		patchResourceForm,
		addResourceException,
		removeResourceException,
		resourceQuery,
		businessForm,
		patchBusinessForm,
		addBusinessBlackout,
		removeBusinessBlackout,
		businessQuery,
		addPending: addException.isPending,
		removePending: removeException.isPending,
	};
}

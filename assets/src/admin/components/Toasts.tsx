import { createContext, useCallback, useContext, useEffect, useMemo, useState } from '@wordpress/element';
import type { ReactNode } from 'react';
import { __ } from '@wordpress/i18n';
import { CloseIcon } from './ui/feedback';

export type ToastStatus = 'success' | 'error' | 'info';

interface Toast {
	id: string;
	content: string;
	status: ToastStatus;
}

export interface ToastContextValue {
	/** Queues a toast; an `error` status prefixes the message so it reads distinctly in the list. */
	addToast: ( message: string, status?: ToastStatus ) => void;
}

const ToastContext = createContext< ToastContextValue | null >( null );

let nextToastId = 0;

/** How long a toast stays up before it takes itself away. */
const DISMISS_AFTER_MS = 6000;

/**
 * The admin's toast queue. Every booking mutation reports its result through `useToasts()` rather
 * than each screen rolling its own.
 *
 * A failure stays until it is dismissed. Everything else clears itself after
 * `DISMISS_AFTER_MS` - an operator who has just been told a booking could not be cancelled needs
 * that on screen until they have read it, and a timer does not know when that is.
 */
export function ToastProvider( { children }: { children: ReactNode } ) {
	const [ toasts, setToasts ] = useState< Toast[] >( [] );

	const removeToast = useCallback( ( id: string ): void => {
		setToasts( ( current ) => current.filter( ( toast ) => toast.id !== id ) );
	}, [] );

	const addToast = useCallback( ( message: string, status: ToastStatus = 'success' ): void => {
		nextToastId += 1;
		const id = String( nextToastId );
		const content = 'error' === status ? `${ __( 'Error', 'reservant' ) }: ${ message }` : message;
		setToasts( ( current ) => [ ...current, { id, content, status } ] );
	}, [] );

	const value = useMemo< ToastContextValue >( () => ( { addToast } ), [ addToast ] );

	return (
		<ToastContext.Provider value={ value }>
			{ children }
			<ToastList toasts={ toasts } onRemove={ removeToast } />
		</ToastContext.Provider>
	);
}

function ToastList( { toasts, onRemove }: { toasts: Toast[]; onRemove: ( id: string ) => void } ) {
	if ( 0 === toasts.length ) {
		return null;
	}
	return (
		<div className="rv-toasts">
			{ toasts.map( ( toast ) => (
				<ToastItem key={ toast.id } toast={ toast } onRemove={ onRemove } />
			) ) }
		</div>
	);
}

function ToastItem( { toast, onRemove }: { toast: Toast; onRemove: ( id: string ) => void } ) {
	useEffect( () => {
		if ( 'error' === toast.status ) {
			return;
		}
		const timer = window.setTimeout( () => onRemove( toast.id ), DISMISS_AFTER_MS );
		return () => window.clearTimeout( timer );
	}, [ toast.id, toast.status, onRemove ] );

	return (
		<div
			className={ `rv-toast${ 'error' === toast.status ? ' rv-toast--error' : '' }` }
			data-testid="snackbar"
			// A result the operator did not ask to see has to reach them wherever they are looking;
			// a failure interrupts, a confirmation waits its turn.
			role={ 'error' === toast.status ? 'alert' : 'status' }
		>
			<span>{ toast.content }</span>
			<button
				type="button"
				className="rv-btn rv-btn--quiet rv-btn--sm rv-spacer"
				aria-label={ __( 'Dismiss', 'reservant' ) }
				onClick={ () => onRemove( toast.id ) }
			>
				<CloseIcon />
			</button>
		</div>
	);
}

export function useToasts(): ToastContextValue {
	const context = useContext( ToastContext );
	if ( null === context ) {
		throw new Error( 'useToasts must be used within a ToastProvider' );
	}
	return context;
}

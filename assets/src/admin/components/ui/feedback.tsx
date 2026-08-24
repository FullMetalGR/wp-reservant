import { useEffect, useRef } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import type { ReactNode } from 'react';
import { Button } from './controls';

/**
 * The things the admin says back: notices, the busy indicator, and the modal.
 *
 * Same contract as `controls.tsx` - prop names match what these replace, and every one of them
 * renders a class from `_patterns.scss` rather than styling itself.
 */

/**
 * The dismiss cross, drawn rather than typed.
 *
 * A multiplication sign would be the obvious character and it is not ASCII, which this repository
 * does not allow in tracked files. Two lines cost less than the argument, render identically at any
 * size, and do not depend on the font having the glyph.
 */
export function CloseIcon() {
	return (
		<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
			<path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
		</svg>
	);
}

// -----------------------------------------------------------------------------
// Notice
// -----------------------------------------------------------------------------

export type NoticeStatus = 'info' | 'warning' | 'error' | 'success';

export interface NoticeProps {
	children: ReactNode;
	status?: NoticeStatus;
	isDismissible?: boolean;
	onRemove?: () => void;
	className?: string;
}

export function Notice( {
	children,
	status = 'info',
	isDismissible = false,
	onRemove,
	className = '',
}: NoticeProps ) {
	return (
		<div
			className={ [ 'rv-notice', `rv-notice--${ status }`, className ].filter( Boolean ).join( ' ' ) }
			// A failure has to reach somebody who is not looking at this part of the screen; the
			// others are there to be found when the eye arrives.
			role={ 'error' === status ? 'alert' : 'status' }
		>
			<div>{ children }</div>
			{ isDismissible && onRemove && (
				<Button
					variant="tertiary"
					className="rv-btn--sm rv-spacer"
					aria-label={ __( 'Dismiss', 'reservant' ) }
					onClick={ onRemove }
				>
					<CloseIcon />
				</Button>
			) }
		</div>
	);
}

// -----------------------------------------------------------------------------
// Spinner
// -----------------------------------------------------------------------------

export function Spinner() {
	return <span className="rv-spinner" role="status" aria-label={ __( 'Loading', 'reservant' ) } />;
}

// -----------------------------------------------------------------------------
// Modal
// -----------------------------------------------------------------------------

export interface ModalProps {
	title: string;
	onRequestClose: () => void;
	children: ReactNode;
	className?: string;
	/** Slides in from the right instead of sitting in the middle. Used for booking detail. */
	variant?: 'centre' | 'drawer';
	/**
	 * The actions, pinned to the bottom instead of scrolling away with the content.
	 *
	 * A dialog whose confirm button sits below a long body hides the one thing the operator opened
	 * it to do. Anything passed here stays put while the body scrolls under it.
	 */
	footer?: ReactNode;
}

export function Modal( { title, onRequestClose, children, className = '', variant = 'centre', footer }: ModalProps ) {
	const frame = useRef< HTMLDivElement >( null );

	useEffect( () => {
		const onKeyDown = ( event: KeyboardEvent ): void => {
			if ( 'Escape' === event.key ) {
				onRequestClose();
			}
		};
		document.addEventListener( 'keydown', onKeyDown );
		return () => document.removeEventListener( 'keydown', onKeyDown );
	}, [ onRequestClose ] );

	// Focus moves into the dialog on open, so a keyboard user is not left behind on the page
	// underneath with no way to reach the thing that just appeared.
	useEffect( () => {
		frame.current?.focus();
	}, [] );

	return (
		<div
			className={ `rv-overlay rv-overlay--${ 'drawer' === variant ? 'right' : 'centre' }` }
			onMouseDown={ ( event ) => {
				// Only a press that both starts and ends on the backdrop closes it. Without the
				// check, releasing a text selection outside the dialog would dismiss it and throw
				// away whatever had been typed.
				if ( event.target === event.currentTarget ) {
					onRequestClose();
				}
			} }
		>
			<div
				ref={ frame }
				className={ [ 'drawer' === variant ? 'rv-drawer' : 'rv-modal', className ]
					.filter( Boolean )
					.join( ' ' ) }
				role="dialog"
				aria-modal="true"
				aria-label={ title }
				tabIndex={ -1 }
			>
				<div className="rv-overlay__head">
					<span className="rv-overlay__title">{ title }</span>
					<Button
						variant="tertiary"
						className="rv-btn--icon rv-spacer"
						aria-label={ __( 'Close', 'reservant' ) }
						onClick={ onRequestClose }
					>
						<CloseIcon />
					</Button>
				</div>
				<div className="rv-overlay__body">{ children }</div>
				{ footer && <div className="rv-overlay__foot">{ footer }</div> }
			</div>
		</div>
	);
}

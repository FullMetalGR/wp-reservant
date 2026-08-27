import { useEffect, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import type { ServiceType } from '../../api/types';
import { Button } from '../../components/ui';
import { CaretIcon, useAnchoredPopover } from '../../components/ui/popover';

export interface NewServiceButtonProps {
	/**
	 * The types this site may create MORE of - the licence's answer, never the loaded rows'. A
	 * lapsed module keeps its rows in the table but loses its entry here.
	 */
	creatable: ServiceType[];
	onCreate: ( type: ServiceType ) => void;
}

function label( type: ServiceType ): string {
	return 'appointment' === type ? __( 'New appointment', 'reservant' ) : __( 'New event', 'reservant' );
}

function blurb( type: ServiceType ): string {
	return 'appointment' === type
		? __( 'Generated slots, one customer at a time', 'reservant' )
		: __( 'Fixed dates, capacity or a seat map', 'reservant' );
}

/**
 * How a service gets created: the type decides which fields exist and cannot be changed once the
 * service has bookings, so it is chosen BEFORE any form opens - the choice is which menu entry
 * you press, never a modal that explains itself first.
 *
 * On a two-module site this is ONE button, "New service", whose only job is to open the menu of
 * the two typed choices. It replaced the tab-following split button: two adjacent teal controls
 * read as two buttons doing two things, and a primary that renamed itself with the active tab
 * made the control feel like it moved under the hand. One button, one menu, both types always
 * one click deep. On a one-module site the menu would hold one entry, so the button collapses to
 * that entry itself - a plain typed button with no menu step at all - and a site entitled to
 * nothing has nothing to press.
 *
 * Local to this screen by design for this wave; the menu borrows the combobox's dropdown classes
 * (`.rv-pop` frame, `.rv-combo__option` entries) and the shared `useAnchoredPopover` plumbing
 * rather than adding CSS of its own.
 */
export function NewServiceButton( { creatable, onCreate }: NewServiceButtonProps ) {
	const [ open, setOpen ] = useState( false );
	const root = useRef< HTMLDivElement >( null );
	const trigger = useRef< HTMLButtonElement >( null );
	const popover = useRef< HTMLDivElement >( null );
	useAnchoredPopover( open, trigger, popover );

	// Outside clicks close the menu; entries handle themselves on mousedown before this runs.
	useEffect( () => {
		if ( ! open ) {
			return;
		}
		const onDocMouseDown = ( event: MouseEvent ): void => {
			if ( root.current && ! root.current.contains( event.target as Node ) ) {
				setOpen( false );
			}
		};
		document.addEventListener( 'mousedown', onDocMouseDown );
		return () => document.removeEventListener( 'mousedown', onDocMouseDown );
	}, [ open ] );

	if ( 0 === creatable.length ) {
		return null;
	}

	if ( 1 === creatable.length ) {
		const only = creatable[ 0 ] as ServiceType;
		return (
			<div>
				<Button variant="primary" onClick={ () => onCreate( only ) }>
					{ label( only ) }
				</Button>
			</div>
		);
	}

	// The menu lists the types in the tab strip's own order, so the two surfaces agree.
	const ordered: ServiceType[] = [ 'appointment', 'event' ];

	return (
		<div className="rv-row" ref={ root }>
			<button
				type="button"
				ref={ trigger }
				className="rv-btn rv-btn--primary"
				aria-haspopup="menu"
				aria-expanded={ open }
				onClick={ () => setOpen( ( current ) => ! current ) }
			>
				{ __( 'New service', 'reservant' ) }
				<CaretIcon />
			</button>
			{ open && (
				<div className="rv-pop" ref={ popover }>
					<ul className="rv-pop__list" role="menu" aria-label={ __( 'New service', 'reservant' ) }>
						{ ordered.map( ( type ) => (
							<li key={ type } role="none">
								<button
									type="button"
									role="menuitem"
									className="rv-combo__option"
									// `mousedown` so the outside-click listener above cannot race
									// the choice (the combobox rule).
									onMouseDown={ ( event ) => {
										event.preventDefault();
										setOpen( false );
										onCreate( type );
									} }
									onClick={ () => {
										setOpen( false );
										onCreate( type );
									} }
								>
									{ label( type ) }
									<span className="rv-faint" style={ { display: 'block' } }>
										{ blurb( type ) }
									</span>
								</button>
							</li>
						) ) }
					</ul>
				</div>
			) }
		</div>
	);
}

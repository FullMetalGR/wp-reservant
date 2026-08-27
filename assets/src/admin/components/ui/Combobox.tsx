import { useEffect, useMemo, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import type { ReactNode } from 'react';
import { useAnchoredPopover } from './popover';

/**
 * A text box that filters a list and returns the value of what was chosen.
 *
 * The one control here that is not a thin wrapper over a native element, because no native element
 * does this: `<datalist>` shows and returns the same string, and this has to show a person's name
 * while returning their user id.
 *
 * The rule it is built around: **the value only ever changes when somebody picks an option.**
 * Typing filters the list and nothing more. A combobox that guesses from a partial match will
 * eventually link the wrong WordPress account to a staff member, and nothing downstream would
 * notice.
 *
 * The suggestion list is pinned to the input with viewport coordinates (`useAnchoredPopover`,
 * the same plumbing the date and time pickers use) rather than absolutely positioned under it.
 * The Staff edit form this field lives on is moving into a drawer, and a drawer's body scrolls
 * (`.rv-overlay__body { overflow: auto }`): an absolutely-positioned list inside a scrolling
 * body is clipped at its edge - a couple of suggestions and a cut, the rest reachable only by
 * scrolling the form away from the field being filled in.
 */

interface Option {
	label: string;
	value: string;
}

export interface ComboboxControlProps {
	label?: string;
	/** The chosen option's value, or `null` for nothing chosen. */
	value: string | null;
	options: Option[];
	onChange: ( value: string | null ) => void;
	/** Fired as the query changes, for callers that filter server-side. */
	onFilterValueChange?: ( query: string ) => void;
	help?: ReactNode;
	disabled?: boolean;
	__next40pxDefaultSize?: boolean;
	__nextHasNoMarginBottom?: boolean;
}

export function ComboboxControl( {
	label,
	value,
	options,
	onChange,
	onFilterValueChange,
	help,
	disabled = false,
}: ComboboxControlProps ) {
	const [ query, setQuery ] = useState( '' );
	const [ open, setOpen ] = useState( false );
	const [ active, setActive ] = useState( 0 );
	const root = useRef< HTMLDivElement >( null );
	const input = useRef< HTMLInputElement >( null );
	const listbox = useRef< HTMLUListElement >( null );

	const selected = useMemo(
		() => options.find( ( option ) => option.value === value ) ?? null,
		[ options, value ]
	);

	// Closed, the box shows what is chosen. Open, it shows what is being typed.
	const shown = open ? query : selected?.label ?? '';

	const matches = useMemo( () => {
		const needle = query.trim().toLowerCase();
		if ( '' === needle ) {
			return options;
		}
		return options.filter( ( option ) => option.label.toLowerCase().includes( needle ) );
	}, [ options, query ] );

	// Positioning only: the query, the matches and the keyboard all behave exactly as they did
	// when the list was absolutely positioned.
	useAnchoredPopover( open, input, listbox );

	// A click anywhere else is an abandoned search, not a choice: close and show what is still
	// selected. Without this the box would sit open showing a stale query.
	useEffect( () => {
		if ( ! open ) {
			return;
		}
		const onPointerDown = ( event: MouseEvent ): void => {
			if ( root.current && ! root.current.contains( event.target as Node ) ) {
				setOpen( false );
				setQuery( '' );
			}
		};
		document.addEventListener( 'mousedown', onPointerDown );
		return () => document.removeEventListener( 'mousedown', onPointerDown );
	}, [ open ] );

	function choose( option: Option | undefined ): void {
		if ( ! option ) {
			return;
		}
		onChange( option.value );
		setOpen( false );
		setQuery( '' );
	}

	function onKeyDown( event: React.KeyboardEvent< HTMLInputElement > ): void {
		if ( 'ArrowDown' === event.key || 'ArrowUp' === event.key ) {
			event.preventDefault();
			if ( ! open ) {
				setOpen( true );
				return;
			}
			const step = 'ArrowDown' === event.key ? 1 : -1;
			setActive( ( current ) => {
				if ( 0 === matches.length ) {
					return 0;
				}
				return ( current + step + matches.length ) % matches.length;
			} );
			return;
		}
		if ( 'Enter' === event.key && open ) {
			event.preventDefault();
			choose( matches[ active ] );
			return;
		}
		if ( 'Escape' === event.key && open ) {
			event.preventDefault();
			setOpen( false );
			setQuery( '' );
		}
	}

	return (
		<div className="rv-field" ref={ root }>
			{ label && <span className="rv-field__label">{ label }</span> }

			<div className="rv-combo">
				<input
					ref={ input }
					type="text"
					className="rv-control"
					role="combobox"
					aria-expanded={ open }
					aria-autocomplete="list"
					disabled={ disabled }
					value={ shown }
					placeholder={ __( 'Search', 'reservant' ) }
					onFocus={ () => setOpen( true ) }
					onKeyDown={ onKeyDown }
					onChange={ ( event ) => {
						setQuery( event.target.value );
						setActive( 0 );
						setOpen( true );
						onFilterValueChange?.( event.target.value );
					} }
				/>

				{ open && (
					<ul className="rv-combo__list" role="listbox" ref={ listbox }>
						{ 0 === matches.length && (
							<li className="rv-combo__empty">{ __( 'Nothing matches', 'reservant' ) }</li>
						) }
						{ matches.map( ( option, index ) => (
							<li key={ option.value }>
								<button
									type="button"
									className="rv-combo__option"
									role="option"
									aria-selected={ option.value === value }
									data-active={ index === active ? 'true' : undefined }
									onMouseEnter={ () => setActive( index ) }
									// `mousedown` rather than `click`: the input's blur would
									// otherwise close the list before the click could land.
									onMouseDown={ ( event ) => {
										event.preventDefault();
										choose( option );
									} }
								>
									{ option.label }
								</button>
							</li>
						) ) }
					</ul>
				) }
			</div>

			{ selected && (
				<button
					type="button"
					className="rv-btn rv-btn--quiet rv-btn--sm"
					onClick={ () => {
						onChange( null );
						setQuery( '' );
					} }
				>
					{ __( 'Clear', 'reservant' ) }
				</button>
			) }

			{ help && <span className="rv-field__help">{ help }</span> }
		</div>
	);
}

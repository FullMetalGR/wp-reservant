import { useEffect, useId, useMemo, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { format } from 'date-fns';
import type { ReactNode } from 'react';
import { bootConfig, siteFormats } from '../../boot';
import { CaretIcon, useAnchoredPopover } from './popover';

/**
 * A time-of-day field: a trigger showing the stored time and a keyboard-driven list of every time
 * in the 24-hour day, stepped at the site's booking granularity (`bootConfig().granularityMin` -
 * the same value the calendar grids by; zero or less falls back to 30, as `ReservantCalendar`
 * does).
 *
 * Value in and out is `HH:mm`: the shape the REST write side demands
 * (`ResourcesAdminController::timeOrThrow()`), the shape the read side trims DB times back to,
 * and what `siteToUtc()` takes directly. The DISPLAY is the site's own `time_format`
 * (`siteFormats().time` - the Settings > General option), exactly `DateField`'s split: this field
 * sits beside calendar gutters and slot lists that already speak `time_format`, and a fixed
 * 24-hour face here put an `HH:mm` list on the same screen as a `2:00 pm` gutter on any 12-hour
 * site. The trigger also wears the machine `HH:mm` as its DOM `value` (buttons are labelable form
 * elements and carry one natively), so a test or tool that needs the stored time back never has
 * to re-parse a display string whose shape is the owner's to change.
 *
 * **A stored value OFF the granularity grid is displayed and kept, never snapped.** Staff hours
 * and event times are supposed to land on the granularity, but the write side checks only the
 * `HH:mm` shape, not the grid, so legacy and hand-edited rows can carry `09:37`. Snapping that on
 * render would turn "rename the staff member, press save" into a silent edit of a time nobody
 * touched. So the trigger keeps the stored minute intact (rendered through the site format like
 * every other entry - the split above changes the spelling, never the value), and the list
 * carries it as one extra entry in its chronological place, marked selected, so the keyboard can
 * reach it and re-picking it is a no-op. The value moves onto the grid only when a person picks
 * a different time.
 *
 * This is deliberately not `ComboboxControl` with 288 options: that control FILTERS - typing
 * hides everything that does not match, which is right for finding one name among staff and
 * wrong for a clock, where a time's neighbours are exactly what the eye needs to keep. Here
 * typing JUMPS the highlight and the whole day stays on screen. The keyboard conventions are
 * `Combobox.tsx`'s, kept identical on purpose: wrap-around arrows, the highlight following
 * pointer and keys through one `data-active` attribute, and choose on mousedown so the pick
 * lands before blur can close the list.
 *
 * Prop names mirror `TextControl`, `__next*` no-op flags included, so adopting this at a call
 * site is an import change and dropping `type="time"` - nothing else.
 */

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function pad( n: number ): string {
	return String( n ).padStart( 2, '0' );
}

/**
 * One machine `HH:mm` spelled the way the SITE spells a time of day (`siteFormats().time`). The
 * `Date` built here is a plain carrier for the two digits, packed with the LOCAL constructor
 * because `format()` only ever reads a `Date` back through the host's local getters (the
 * `shared/time.ts` caveat) - the digits round-trip on any runner in any timezone precisely
 * because no instant and no conversion is involved; a time of day has neither. A value that is
 * not `HH:mm` renders verbatim: this field never rewrites a stored value it did not produce.
 */
function timeLabel( value: string ): string {
	if ( ! TIME_RE.test( value ) ) {
		return value;
	}
	const [ hour, minute ] = value.split( ':' ).map( Number );
	return format( new Date( 1970, 0, 1, hour ?? 0, minute ?? 0 ), siteFormats().time );
}

/**
 * Every `HH:mm` of the day at `step` minutes, plus `stored` spliced into its chronological place
 * when it is not already on the grid. Chronological order IS lexicographic order for zero-padded
 * `HH:mm` strings, which is what lets the splice compare strings directly.
 */
function timeOptions( step: number, stored: string | null ): string[] {
	const options: string[] = [];
	for ( let minute = 0; minute < 1440; minute += step ) {
		options.push( `${ pad( Math.floor( minute / 60 ) ) }:${ pad( minute % 60 ) }` );
	}
	if ( null !== stored && ! options.includes( stored ) ) {
		const at = options.findIndex( ( option ) => option > stored );
		options.splice( -1 === at ? options.length : at, 0, stored );
	}
	return options;
}

export interface TimeFieldProps {
	label?: string;
	/** `HH:mm`, or the empty string for "no time". */
	value: string;
	onChange: ( value: string ) => void;
	help?: ReactNode;
	error?: string;
	placeholder?: string;
	disabled?: boolean;
	className?: string;
	__next40pxDefaultSize?: boolean;
	__nextHasNoMarginBottom?: boolean;
}

export function TimeField( {
	label,
	value,
	onChange,
	help,
	error,
	placeholder,
	disabled = false,
	className,
}: TimeFieldProps ) {
	const id = useId();
	const describedBy = error || help ? `${ id }-note` : undefined;
	const [ open, setOpen ] = useState( false );
	const [ active, setActive ] = useState( 0 );
	const trigger = useRef< HTMLButtonElement >( null );
	const popover = useRef< HTMLDivElement >( null );
	const list = useRef< HTMLUListElement >( null );
	const root = useRef< HTMLDivElement >( null );

	const { granularityMin } = bootConfig();
	const step = granularityMin > 0 ? granularityMin : 30;
	const stored = TIME_RE.test( value ) ? value : null;
	const options = useMemo( () => timeOptions( step, stored ), [ step, stored ] );
	const labels = useMemo( () => options.map( timeLabel ), [ options ] );

	useAnchoredPopover( open, trigger, popover );

	// The list is the focused element while open, so its keydown handler drives everything and
	// `aria-activedescendant` tells assistive tech which entry the highlight is on.
	useEffect( () => {
		if ( open ) {
			list.current?.focus();
		}
	}, [ open ] );

	// Keep the highlighted entry in view as arrows and type-ahead move it. jsdom has no
	// `scrollIntoView`, hence the guard rather than a bare call.
	useEffect( () => {
		if ( ! open ) {
			return;
		}
		const entry = list.current?.querySelector( '[data-active="true"]' );
		if ( entry && 'function' === typeof entry.scrollIntoView ) {
			entry.scrollIntoView( { block: 'nearest' } );
		}
	}, [ open, active ] );

	// A click anywhere else abandons the pick: close without changing the value or moving focus.
	useEffect( () => {
		if ( ! open ) {
			return;
		}
		const onPointerDown = ( event: MouseEvent ): void => {
			if ( root.current && ! root.current.contains( event.target as Node ) ) {
				setOpen( false );
			}
		};
		document.addEventListener( 'mousedown', onPointerDown );
		return () => document.removeEventListener( 'mousedown', onPointerDown );
	}, [ open ] );

	// Typing jumps the highlight to the first time starting with what was typed. The buffer lives
	// in a ref, not state: letting it lapse repaints nothing, so the reset timer can fire after
	// unmount without upsetting anyone. The DISPLAY labels are searched before the machine
	// `HH:mm` values because what was typed is chasing what the eye is reading - on a 12-hour
	// site "9" must land on "9:00 am", not on nothing - while the machine fallback keeps "14"
	// landing on 14:00 there too. A lone digit also tries its zero-padded form, so "9" finds
	// 09:00 even under a padded format where no label starts with a bare 9.
	const buffer = useRef( '' );
	const bufferTimer = useRef< number | undefined >( undefined );
	useEffect( () => () => window.clearTimeout( bufferTimer.current ), [] );

	function typeAhead( char: string ): void {
		buffer.current += char;
		window.clearTimeout( bufferTimer.current );
		bufferTimer.current = window.setTimeout( () => {
			buffer.current = '';
		}, 900 );
		const needle = buffer.current;
		const needles = /^\d$/.test( needle ) ? [ needle, `0${ needle }` ] : [ needle ];
		for ( const texts of [ labels, options ] ) {
			for ( const candidate of needles ) {
				const index = texts.findIndex( ( text ) => text.startsWith( candidate ) );
				if ( -1 !== index ) {
					setActive( index );
					return;
				}
			}
		}
	}

	function openList(): void {
		const current = null === stored ? -1 : options.indexOf( stored );
		setActive( -1 === current ? 0 : current );
		buffer.current = '';
		setOpen( true );
	}

	function close( returnFocus: boolean ): void {
		setOpen( false );
		buffer.current = '';
		if ( returnFocus ) {
			trigger.current?.focus();
		}
	}

	function choose( option: string | undefined ): void {
		if ( undefined === option ) {
			return;
		}
		onChange( option );
		close( true );
	}

	// Escape closes the popover and nothing else - `stopPropagation` keeps the drawer or modal
	// this field sits inside from also closing on the same press, since `Modal` listens on the
	// document. One press peels back one layer.
	function onRootKeyDown( event: React.KeyboardEvent< HTMLDivElement > ): void {
		if ( 'Escape' === event.key && open ) {
			event.preventDefault();
			event.stopPropagation();
			close( true );
		}
	}

	function onTriggerKeyDown( event: React.KeyboardEvent< HTMLButtonElement > ): void {
		if ( ( 'ArrowDown' === event.key || 'ArrowUp' === event.key ) && ! open ) {
			event.preventDefault();
			openList();
		}
	}

	function onListKeyDown( event: React.KeyboardEvent< HTMLUListElement > ): void {
		if ( 'ArrowDown' === event.key || 'ArrowUp' === event.key ) {
			event.preventDefault();
			const move = 'ArrowDown' === event.key ? 1 : -1;
			setActive( ( current ) => ( current + move + options.length ) % options.length );
			return;
		}
		if ( 'Home' === event.key || 'End' === event.key ) {
			event.preventDefault();
			setActive( 'Home' === event.key ? 0 : options.length - 1 );
			return;
		}
		if ( 'Enter' === event.key ) {
			event.preventDefault();
			choose( options[ active ] );
			return;
		}
		if ( 'Tab' === event.key ) {
			// Focus is leaving of its own accord; close without pulling it back.
			setOpen( false );
			return;
		}
		if ( /^[0-9:]$/.test( event.key ) ) {
			event.preventDefault();
			typeAhead( event.key );
		}
	}

	return (
		<div className={ [ 'rv-field', className ].filter( Boolean ).join( ' ' ) } ref={ root } onKeyDown={ onRootKeyDown }>
			{ label && (
				<label className="rv-field__label" htmlFor={ id }>
					{ label }
				</label>
			) }

			<button
				id={ id }
				type="button"
				value={ value }
				ref={ trigger }
				className={ [ 'rv-control', 'rv-control--time', 'rv-control--picker', error ? 'rv-control--invalid' : '' ]
					.filter( Boolean )
					.join( ' ' ) }
				aria-haspopup="listbox"
				aria-expanded={ open }
				aria-invalid={ error ? true : undefined }
				aria-describedby={ describedBy }
				disabled={ disabled }
				onClick={ () => ( open ? close( true ) : openList() ) }
				onKeyDown={ onTriggerKeyDown }
			>
				<span className={ '' === value ? 'rv-picker__value rv-picker__value--empty' : 'rv-picker__value' }>
					{ '' === value ? placeholder ?? __( 'Choose a time', 'reservant' ) : timeLabel( value ) }
				</span>
				<CaretIcon />
			</button>

			{ open && (
				<div className="rv-pop" ref={ popover }>
					<ul
						ref={ list }
						className="rv-pop__list"
						role="listbox"
						tabIndex={ -1 }
						aria-label={ label ?? __( 'Choose a time', 'reservant' ) }
						aria-activedescendant={ `${ id }-opt-${ active }` }
						onKeyDown={ onListKeyDown }
					>
						{ options.map( ( option, index ) => (
							<li
								key={ option }
								id={ `${ id }-opt-${ index }` }
								className="rv-pop__option"
								role="option"
								aria-selected={ option === value }
								data-active={ index === active ? 'true' : undefined }
								onMouseEnter={ () => setActive( index ) }
								// `mousedown` rather than `click`: the list's blur would otherwise
								// close it before the click could land (the Combobox rule).
								onMouseDown={ ( event ) => {
									event.preventDefault();
									choose( option );
								} }
							>
								{ labels[ index ] }
							</li>
						) ) }
					</ul>
				</div>
			) }

			{ error && (
				<span className="rv-field__error" id={ `${ id }-note` }>
					{ error }
				</span>
			) }
			{ ! error && help && (
				<span className="rv-field__help" id={ `${ id }-note` }>
					{ help }
				</span>
			) }
		</div>
	);
}

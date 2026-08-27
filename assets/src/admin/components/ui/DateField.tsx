import { useEffect, useId, useRef, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { format } from 'date-fns';
import { DayPicker } from 'react-day-picker';
import type { ReactNode } from 'react';
import { bootConfig, siteFormats } from '../../boot';
import { CaretIcon, useAnchoredPopover } from './popover';

/**
 * A date field that renders the SITE's date convention, not the reader's.
 *
 * `<input type="date">` displays its value in whatever locale the READER's browser carries: the
 * same Europe/Athens site reads `08/24/2026` from one chair and `24/08/2026` from the next, and
 * the one convention never applied is the business's own. This control renders the site's own
 * `date_format` option instead (`siteFormats().date` - the Settings > General value, converted
 * once, in one place), so the date on this trigger reads exactly like the same date in the
 * Bookings list, the dialogs, and wp-admin's own list tables. It opens a react-day-picker month
 * grid instead of the browser's own sheet, styled entirely through the library's `classNames`
 * prop onto `_patterns.scss` classes. Its stylesheet is never imported: restyling shipped CSS
 * from the outside is the specificity fight `controls.tsx` exists to avoid.
 *
 * The month grid starts its weeks on the site's `start_of_week` option
 * (`bootConfig().startOfWeek`): this picker opens right beside the calendar in the manual booking
 * flow, and a grid whose rows start on a different day than the calendar's columns shows the same
 * date in two different weeks at once. `date_format` is the same kind of promise - one Settings >
 * General option, spent identically by every surface that renders a date.
 *
 * Value in and out is `yyyy-MM-dd` - the shape `siteToUtc()` demands and every screen already
 * stores - and the EMPTY string is a legal value meaning "no date". The Bookings From/To filters
 * start empty, where empty means unbounded, so the field must also be clearable back to empty:
 * a picker that traps the first choice forever would silently change that screen's semantics.
 * The trigger also wears that machine value as its DOM `value` (buttons are labelable form
 * elements and carry one natively): the visible text is a site-formatted RENDERING, and a test or
 * tool that needs the stored date back would otherwise have to re-parse a display string whose
 * shape is the owner's to change.
 *
 * Prop names mirror `TextControl`, `__next*` no-op flags included, so adopting this at a call
 * site is an import change and dropping `type="date"` - nothing else.
 */

/**
 * react-day-picker's internals, mapped onto this admin's own classes so the grid is styled by
 * `_patterns.scss` alongside every other pattern. Keys not named here keep the library's inert
 * `rdp-*` defaults, which style nothing because its stylesheet is not loaded. Exported for the
 * one other place a month grid renders - the booking wizard's inline date step - so both grids
 * are the same grid.
 */
export const CAL_CLASSNAMES = {
	root: 'rv-cal',
	months: 'rv-cal__months',
	month: 'rv-cal__month',
	nav: 'rv-cal__nav',
	button_previous: 'rv-cal__navbtn',
	button_next: 'rv-cal__navbtn',
	chevron: 'rv-cal__chevron',
	month_caption: 'rv-cal__caption',
	caption_label: 'rv-cal__caption-label',
	month_grid: 'rv-cal__grid',
	weekdays: 'rv-cal__weekdays',
	weekday: 'rv-cal__weekday',
	weeks: 'rv-cal__weeks',
	week: 'rv-cal__week',
	day: 'rv-cal__day',
	day_button: 'rv-cal__daybtn',
	today: 'rv-cal__day--today',
	selected: 'rv-cal__day--selected',
	outside: 'rv-cal__day--outside',
	disabled: 'rv-cal__day--disabled',
};

/**
 * Parses a `yyyy-MM-dd` value into the calendar date it names, or `null` for anything else -
 * including shapes like `2026-02-31` that a bare `new Date()` would silently roll into March.
 * A value this cannot parse still renders verbatim on the trigger rather than crashing: the
 * field never rewrites a stored value it did not produce. Exported alongside `CAL_CLASSNAMES`
 * for the booking wizard's inline grid - one parser for the one value shape.
 */
export function parseYmd( value: string ): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec( value );
	if ( null === match ) {
		return null;
	}
	const [ , year, month, day ] = match;
	const date = new Date( Number( year ), Number( month ) - 1, Number( day ) );
	if (
		date.getFullYear() !== Number( year ) ||
		date.getMonth() !== Number( month ) - 1 ||
		date.getDate() !== Number( day )
	) {
		return null;
	}
	return date;
}

export interface DateFieldProps {
	label?: string;
	/** `yyyy-MM-dd`, or the empty string for "no date". */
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

export function DateField( {
	label,
	value,
	onChange,
	help,
	error,
	placeholder,
	disabled = false,
	className,
}: DateFieldProps ) {
	const id = useId();
	const { startOfWeek } = bootConfig();
	const describedBy = error || help ? `${ id }-note` : undefined;
	const [ open, setOpen ] = useState( false );
	const trigger = useRef< HTMLButtonElement >( null );
	const popover = useRef< HTMLDivElement >( null );
	const root = useRef< HTMLDivElement >( null );

	const selected = parseYmd( value );
	const shown = null !== selected ? format( selected, siteFormats().date ) : value;

	useAnchoredPopover( open, trigger, popover );

	// A click anywhere else is an abandoned pick, not a choice: close without touching the value
	// and without stealing focus from wherever the click landed.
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

	function close( returnFocus: boolean ): void {
		setOpen( false );
		if ( returnFocus ) {
			trigger.current?.focus();
		}
	}

	// Escape closes the popover and nothing else. `stopPropagation` is what keeps the modal or
	// modal this field sits inside from also closing on the same press: `Modal` listens for
	// Escape on the document, and one press must peel back one layer.
	function onKeyDown( event: React.KeyboardEvent< HTMLDivElement > ): void {
		if ( 'Escape' === event.key && open ) {
			event.preventDefault();
			event.stopPropagation();
			close( true );
		}
	}

	return (
		<div className={ [ 'rv-field', className ].filter( Boolean ).join( ' ' ) } ref={ root } onKeyDown={ onKeyDown }>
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
				className={ [ 'rv-control', 'rv-control--picker', error ? 'rv-control--invalid' : '' ]
					.filter( Boolean )
					.join( ' ' ) }
				aria-haspopup="dialog"
				aria-expanded={ open }
				aria-invalid={ error ? true : undefined }
				aria-describedby={ describedBy }
				disabled={ disabled }
				onClick={ () => ( open ? close( true ) : setOpen( true ) ) }
			>
				<span className={ '' === value ? 'rv-picker__value rv-picker__value--empty' : 'rv-picker__value' }>
					{ '' === value ? placeholder ?? __( 'Choose a date', 'reservant' ) : shown }
				</span>
				<CaretIcon />
			</button>

			{ open && (
				<div className="rv-pop" ref={ popover } role="dialog" aria-label={ label ?? __( 'Choose a date', 'reservant' ) }>
					<DayPicker
						mode="single"
						required
						// Focus moves onto the selected day (today, when nothing is selected), so a
						// keyboard user lands inside the grid the library's own arrow-key handling
						// already drives; `close( true )` hands focus back to the trigger.
						autoFocus
						selected={ selected ?? undefined }
						defaultMonth={ selected ?? undefined }
						weekStartsOn={ startOfWeek }
						classNames={ CAL_CLASSNAMES }
						labels={ {
							labelPrevious: () => __( 'Previous month', 'reservant' ),
							labelNext: () => __( 'Next month', 'reservant' ),
						} }
						onSelect={ ( day ) => {
							onChange( format( day, 'yyyy-MM-dd' ) );
							close( true );
						} }
					/>
				</div>
			) }

			{ '' !== value && ! disabled && (
				<button type="button" className="rv-btn rv-btn--quiet rv-btn--sm" onClick={ () => onChange( '' ) }>
					{ __( 'Clear', 'reservant' ) }
				</button>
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

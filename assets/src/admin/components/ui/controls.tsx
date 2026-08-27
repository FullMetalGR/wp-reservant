import { useId } from '@wordpress/element';
import type { ReactNode } from 'react';

/**
 * Reservant's own controls, standing in for `@wordpress/components`.
 *
 * They exist for two reasons. The admin is meant to stop looking like WordPress, and restyling
 * somebody else's DOM from the outside is a specificity fight that never ends. And every one of
 * these renders a class from `_patterns.scss` and carries no styling of its own, so the look of the
 * whole admin is still decided in one stylesheet rather than in eleven components.
 *
 * The prop names deliberately match the components these replace, so adopting them in a screen is
 * an import change and nothing else. That includes accepting WordPress's `__next*` opt-in flags and
 * doing nothing with them: they exist there to stage a breaking change, and here the change has
 * already happened.
 */

/** WordPress's forward-compatibility flags, accepted so callers do not have to be edited. */
interface NextFlags {
	__next40pxDefaultSize?: boolean;
	__nextHasNoMarginBottom?: boolean;
}

interface Option {
	label: string;
	value: string;
}

// -----------------------------------------------------------------------------
// Button
// -----------------------------------------------------------------------------

export interface ButtonProps {
	children: ReactNode;
	/**
	 * `primary` fills, `secondary` outlines, `tertiary` is borderless, and `link` drops the button
	 * chrome entirely so the control sits inline in a sentence or a table cell.
	 */
	variant?: 'primary' | 'secondary' | 'tertiary' | 'link';
	isDestructive?: boolean;
	/** Shows a spinner in place of nothing and disables the control, as WordPress's does. */
	isBusy?: boolean;
	disabled?: boolean;
	type?: 'button' | 'submit';
	className?: string;
	'aria-label'?: string;
	/** The event is passed through for callers that need to stop propagation on a row click. */
	onClick?: ( event: React.MouseEvent< HTMLButtonElement > ) => void;
}

export function Button( {
	children,
	variant = 'secondary',
	isDestructive = false,
	isBusy = false,
	disabled = false,
	type = 'button',
	className = '',
	onClick,
	...rest
}: ButtonProps ) {
	const modifier = isDestructive
		? 'rv-btn--danger'
		: 'primary' === variant
			? 'rv-btn--primary'
			: 'tertiary' === variant
				? 'rv-btn--quiet'
				: 'link' === variant
					? 'rv-btn--link'
					: '';

	return (
		<button
			type={ type }
			className={ [ 'rv-btn', modifier, className ].filter( Boolean ).join( ' ' ) }
			disabled={ disabled || isBusy }
			onClick={ onClick }
			aria-busy={ isBusy || undefined }
			{ ...rest }
		>
			{ isBusy && <span className="rv-spinner" aria-hidden="true" /> }
			{ children }
		</button>
	);
}

export function ButtonGroup( { children }: { children: ReactNode } ) {
	return <div className="rv-row">{ children }</div>;
}

// -----------------------------------------------------------------------------
// Segmented control
// -----------------------------------------------------------------------------

export interface SegmentedControlProps< T extends string > {
	/** Names what is being chosen. Read out on the group, since the options carry only their own label. */
	label: string;
	value: T;
	options: readonly { label: string; value: T }[];
	onChange: ( value: T ) => void;
}

/**
 * One choice out of a few, shown as a single joined control.
 *
 * A row of buttons where one happens to be filled says "here are some things you can press"; this
 * says "this is one setting, and it is currently on that". The state lives in `aria-pressed` rather
 * than in the fill, so the choice survives for anyone who cannot see the fill at all.
 *
 * For two or three short, mutually exclusive options. Anything longer is a select.
 */
export function SegmentedControl< T extends string >( { label, value, options, onChange }: SegmentedControlProps< T > ) {
	return (
		<div className="rv-seg" role="group" aria-label={ label }>
			{ options.map( ( option ) => (
				<button
					key={ option.value }
					type="button"
					className="rv-seg__option"
					aria-pressed={ option.value === value }
					onClick={ () => onChange( option.value ) }
				>
					{ option.label }
				</button>
			) ) }
		</div>
	);
}

// -----------------------------------------------------------------------------
// Fields
//
// One shape for all of them: a label, the control, and an optional line underneath. The wrapper is
// a `<label>`, so the text and the control are associated without an id to generate or collide.
// -----------------------------------------------------------------------------

interface FieldShellProps {
	/** The control's id. The label points at it and the note is announced through it. */
	id: string;
	label?: string;
	help?: ReactNode;
	error?: string;
	className?: string;
	children: ReactNode;
}

/**
 * The label points at the control by id rather than wrapping it.
 *
 * A wrapping `<label>` would take its accessible name from everything inside it, so a field with a
 * line of help underneath would announce as "Payment hold (hours) how long an unpaid booking is
 * held for" - the label and its explanation run together as one name. Pointing at the control by id
 * and hanging the note off `aria-describedby` keeps the name short and the note separate, which is
 * how a screen reader is meant to read a form.
 */
function FieldShell( { id, label, help, error, className = '', children }: FieldShellProps ) {
	return (
		<div className={ [ 'rv-field', className ].filter( Boolean ).join( ' ' ) }>
			{ label && (
				<label className="rv-field__label" htmlFor={ id }>
					{ label }
				</label>
			) }
			{ children }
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

/** The id the label points at, and the note id when there is a note to point at. */
function useFieldIds( help: ReactNode, error?: string ): { id: string; describedBy?: string } {
	const id = useId();
	return { id, describedBy: error || help ? `${ id }-note` : undefined };
}

export interface TextControlProps extends NextFlags {
	label?: string;
	value: string;
	onChange: ( value: string ) => void;
	type?: 'text' | 'date' | 'time' | 'datetime-local' | 'number' | 'email' | 'url' | 'search';
	help?: ReactNode;
	error?: string;
	placeholder?: string;
	disabled?: boolean;
	readOnly?: boolean;
	required?: boolean;
	min?: string | number;
	max?: string | number;
	step?: string | number;
	maxLength?: number;
	autoComplete?: string;
	spellCheck?: boolean;
	className?: string;
}

export function TextControl( {
	label,
	value,
	onChange,
	type = 'text',
	help,
	error,
	className,
	...rest
}: TextControlProps ) {
	// Dates, times and numbers are figures in columns like every other figure in this admin, so
	// they are set in the mono face and line up with the ones in the tables beside them.
	const isFigure = 'date' === type || 'time' === type || 'datetime-local' === type || 'number' === type;
	const { id, describedBy } = useFieldIds( help, error );

	return (
		<FieldShell id={ id } label={ label } help={ help } error={ error } className={ className }>
			<input
				id={ id }
				type={ type }
				className={ [
					'rv-control',
					isFigure ? 'rv-control--time' : '',
					error ? 'rv-control--invalid' : '',
				].filter( Boolean ).join( ' ' ) }
				value={ value }
				aria-invalid={ error ? true : undefined }
				aria-describedby={ describedBy }
				onChange={ ( event ) => onChange( event.target.value ) }
				{ ...stripFlags( rest ) }
			/>
		</FieldShell>
	);
}

export interface TextareaControlProps extends NextFlags {
	label?: string;
	value: string;
	onChange: ( value: string ) => void;
	help?: ReactNode;
	error?: string;
	placeholder?: string;
	disabled?: boolean;
	rows?: number;
	className?: string;
}

export function TextareaControl( { label, value, onChange, help, error, className, ...rest }: TextareaControlProps ) {
	const { id, describedBy } = useFieldIds( help, error );

	return (
		<FieldShell id={ id } label={ label } help={ help } error={ error } className={ className }>
			<textarea
				id={ id }
				className={ [ 'rv-control', 'rv-control--area', error ? 'rv-control--invalid' : '' ]
					.filter( Boolean )
					.join( ' ' ) }
				value={ value }
				aria-invalid={ error ? true : undefined }
				aria-describedby={ describedBy }
				onChange={ ( event ) => onChange( event.target.value ) }
				{ ...stripFlags( rest ) }
			/>
		</FieldShell>
	);
}

export interface SelectControlProps extends NextFlags {
	label?: string;
	value: string;
	options: Option[];
	/**
	 * Labelled `<optgroup>`s rendered AFTER the flat options - for a select whose choices come in
	 * kinds (the wizard's service pick: Appointments, then Events). Flat `options` stay the
	 * placeholder row's home; a group with no options renders nothing rather than an empty label.
	 */
	groups?: { label: string; options: Option[] }[];
	onChange: ( value: string ) => void;
	help?: ReactNode;
	disabled?: boolean;
	className?: string;
}

export function SelectControl( { label, value, options, groups = [], onChange, help, className, ...rest }: SelectControlProps ) {
	const { id, describedBy } = useFieldIds( help );

	return (
		<FieldShell id={ id } label={ label } help={ help } className={ className }>
			<select
				id={ id }
				className="rv-control rv-control--select"
				value={ value }
				aria-describedby={ describedBy }
				onChange={ ( event ) => onChange( event.target.value ) }
				{ ...stripFlags( rest ) }
			>
				{ options.map( ( option ) => (
					<option key={ option.value } value={ option.value }>
						{ option.label }
					</option>
				) ) }
				{ groups
					.filter( ( group ) => group.options.length > 0 )
					.map( ( group ) => (
						<optgroup key={ group.label } label={ group.label }>
							{ group.options.map( ( option ) => (
								<option key={ option.value } value={ option.value }>
									{ option.label }
								</option>
							) ) }
						</optgroup>
					) ) }
			</select>
		</FieldShell>
	);
}

export interface CheckboxControlProps extends NextFlags {
	label: string;
	checked: boolean;
	onChange: ( checked: boolean ) => void;
	help?: ReactNode;
	disabled?: boolean;
	className?: string;
}

export function CheckboxControl( { label, checked, onChange, help, className, ...rest }: CheckboxControlProps ) {
	const { id, describedBy } = useFieldIds( help );

	return (
		<div className={ [ 'rv-check', className ].filter( Boolean ).join( ' ' ) }>
			<input
				id={ id }
				type="checkbox"
				checked={ checked }
				aria-describedby={ describedBy }
				onChange={ ( event ) => onChange( event.target.checked ) }
				{ ...stripFlags( rest ) }
			/>
			<span className="rv-check__body">
				<label className="rv-check__text" htmlFor={ id }>
					{ label }
				</label>
				{ help && (
					<span className="rv-field__help" id={ `${ id }-note` }>
						{ help }
					</span>
				) }
			</span>
		</div>
	);
}

/**
 * Drops WordPress's opt-in flags before the rest of the props reach a DOM element, which would
 * otherwise warn about unknown attributes on every render.
 */
function stripFlags< T extends NextFlags >( props: T ): Omit< T, keyof NextFlags > {
	const { __next40pxDefaultSize, __nextHasNoMarginBottom, ...rest } = props;
	return rest;
}

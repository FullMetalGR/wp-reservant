import { __ } from '@wordpress/i18n';

/**
 * Light, dark, or follow the operating system.
 *
 * The choice is a property of the screen somebody is occurrence at, not of the site or the user
 * account, so it lives in `localStorage` rather than in an option row. A front desk machine and a
 * laptop in the back office can want different answers, and neither of them wants the other's.
 *
 * `_tokens.scss` reads the value straight off `data-rv-theme` on the app root, which `App` renders.
 * `auto` is the only setting under which `prefers-color-scheme` is consulted at all - see that file
 * for why matching the system silently would be the wrong default inside a wp-admin that has no
 * dark mode of its own.
 *
 * The state lives in `App` so the attribute and the control can never disagree; this file owns only
 * the control and the storage.
 */

export type Theme = 'light' | 'dark' | 'auto';

const STORAGE_KEY = 'reservant.theme';

const OPTIONS: { value: Theme; label: () => string }[] = [
	{ value: 'light', label: () => __( 'Light', 'reservant' ) },
	{ value: 'dark', label: () => __( 'Dark', 'reservant' ) },
	{ value: 'auto', label: () => __( 'Match system', 'reservant' ) },
];

/**
 * Reading `localStorage` throws outright in a browser set to block site data, which is a setting
 * somebody may well have on a shared machine. A display preference is not worth a broken admin, so
 * an unreadable store just means the default.
 */
export function storedTheme(): Theme {
	try {
		const raw = window.localStorage.getItem( STORAGE_KEY );
		return 'light' === raw || 'dark' === raw || 'auto' === raw ? raw : 'light';
	} catch {
		return 'light';
	}
}

export function rememberTheme( theme: Theme ): void {
	try {
		window.localStorage.setItem( STORAGE_KEY, theme );
	} catch {
		// Nothing to do, and nothing worth telling the operator about: the choice still applies for
		// this session, it just will not survive a reload.
	}
}

export interface ThemeToggleProps {
	value: Theme;
	onChange: ( theme: Theme ) => void;
}

export function ThemeToggle( { value, onChange }: ThemeToggleProps ) {
	return (
		<label className="rv-field">
			<span className="rv-field__label">{ __( 'Appearance', 'reservant' ) }</span>
			<select
				className="rv-control rv-control--select"
				value={ value }
				onChange={ ( event ) => onChange( event.target.value as Theme ) }
			>
				{ OPTIONS.map( ( option ) => (
					<option key={ option.value } value={ option.value }>
						{ option.label() }
					</option>
				) ) }
			</select>
		</label>
	);
}

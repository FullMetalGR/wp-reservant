import { __ } from '@wordpress/i18n';
import type { NavEntry } from '../boot';
import { ThemeToggle, type Theme } from './ThemeToggle';

/**
 * The navigation rail: Reservant's own menu, standing in for the WordPress one that `_base.scss`
 * switches off on these pages.
 *
 * It renders whatever `Admin\AdminPage::navigation()` sent and nothing else. There is no list of
 * screens in this file, no capability check, and no ordering - all three already happened in PHP,
 * next to the code that registers the pages, so the rail cannot offer a screen wp-admin would
 * refuse to render.
 *
 * Every entry is a real `<a href>` pointing at its real wp-admin URL. `onNavigate` intercepts the
 * click to switch screens without a page load, but the href is what makes an entry openable in a
 * new tab, copyable, and still correct if the JavaScript never runs.
 */

/** One 15px stroke icon per screen. Anything unrecognised falls back to the calendar mark. */
const ICONS: Record< string, JSX.Element > = {
	calendar: (
		<>
			<rect x="2" y="3" width="12" height="11" rx="1.5" />
			<path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
		</>
	),
	'my-calendar': (
		<>
			<rect x="2" y="3" width="12" height="11" rx="1.5" />
			<path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
		</>
	),
	bookings: <path d="M3 2.5h10v11l-5-2.5L3 13.5z" />,
	services: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h7" />,
	staff: (
		<>
			<circle cx="6" cy="5.5" r="2.5" />
			<path d="M1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4" />
			<path d="M11 3.5a2.5 2.5 0 0 1 0 4.6" />
		</>
	),
	events: <path d="M8 1.8 9.9 5.7l4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" />,
	'seat-maps': (
		<>
			<rect x="2" y="2.5" width="4.5" height="4.5" rx="1" />
			<rect x="9.5" y="2.5" width="4.5" height="4.5" rx="1" />
			<rect x="2" y="9" width="4.5" height="4.5" rx="1" />
			<rect x="9.5" y="9" width="4.5" height="4.5" rx="1" />
		</>
	),
	settings: (
		<>
			<circle cx="8" cy="8" r="2.2" />
			<path d="M8 1.6v2M8 12.4v2M14.4 8h-2M3.6 8h-2M12.5 3.5l-1.4 1.4M4.9 11.1l-1.4 1.4M12.5 12.5l-1.4-1.4M4.9 4.9 3.5 3.5" />
		</>
	),
};

function Icon( { screen }: { screen: string } ) {
	return (
		<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
			{ ICONS[ screen ] ?? ICONS.calendar }
		</svg>
	);
}

const GROUP_LABELS: Record< string, () => string > = {
	today: () => __( 'Today', 'reservant' ),
	setup: () => __( 'Set up', 'reservant' ),
};

export interface RailProps {
	entries: NavEntry[];
	/** The screen currently on show, so exactly one entry is marked current. */
	current: string;
	/** Switch screens without a page load. The rail has already cancelled the browser default. */
	onNavigate: ( entry: NavEntry ) => void;
	theme: Theme;
	onThemeChange: ( theme: Theme ) => void;
}

export function Rail( { entries, current, onNavigate, theme, onThemeChange }: RailProps ) {
	// Groups are built in the order the entries arrive, so PHP decides the order of the groups too
	// and this never has to know what a group is called.
	const groups: { group: string; items: NavEntry[] }[] = [];
	for ( const entry of entries ) {
		const last = groups[ groups.length - 1 ];
		if ( last && last.group === entry.group ) {
			last.items.push( entry );
		} else {
			groups.push( { group: entry.group, items: [ entry ] } );
		}
	}

	return (
		<nav className="rv-rail" aria-label={ __( 'Reservant', 'reservant' ) }>
			<div className="rv-rail__brand">
				<span className="rv-rail__mark" aria-hidden="true">
					R
				</span>
				<span>{ __( 'Reservant', 'reservant' ) }</span>
			</div>

			{ groups.map( ( { group, items } ) => (
				<div key={ group }>
					{ /* A single-group rail (a staff-only viewer) has nothing to tell apart, so the
					     heading would be labelling a list of one. */ }
					{ groups.length > 1 && (
						<div className="rv-rail__group">{ ( GROUP_LABELS[ group ] ?? ( () => group ) )() }</div>
					) }
					{ items.map( ( entry ) => (
						<a
							key={ entry.screen }
							className="rv-rail__item"
							href={ entry.url }
							aria-current={ entry.screen === current ? 'page' : undefined }
							onClick={ ( event ) => {
								// Anything but a plain left click is the browser's to handle: a
								// modified click means "open this somewhere else", and taking it
								// over would break opening a screen in a new tab.
								if ( event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || 0 !== event.button ) {
									return;
								}
								event.preventDefault();
								onNavigate( entry );
							} }
						>
							<Icon screen={ entry.screen } />
							{ entry.label }
							{ entry.pending > 0 && (
								<span
									className="rv-rail__count"
									aria-label={ __( 'waiting for a decision', 'reservant' ) }
								>
									{ entry.pending }
								</span>
							) }
						</a>
					) ) }
				</div>
			) ) }

			<div className="rv-rail__foot">
				<ThemeToggle value={ theme } onChange={ onThemeChange } />
			</div>
		</nav>
	);
}

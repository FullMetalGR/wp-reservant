import { useEffect, useState } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NavEntry } from '../boot';
import { Rail } from './Rail';
import { ScreenErrorBoundary } from './ScreenErrorBoundary';
import { ToastProvider } from './Toasts';
import { rememberTheme, storedTheme, type Theme } from './ThemeToggle';
import { BookingsScreen } from '../screens/BookingsScreen';
import { CalendarScreen } from '../screens/CalendarScreen';
import { ManualBookingModal } from '../screens/ManualBookingModal';
import { MyCalendarScreen } from '../screens/MyCalendarScreen';
import { SeatMapsScreen } from '../screens/SeatMapsScreen';
import { ServicesScreen } from '../screens/ServicesScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { StaffScreen } from '../screens/StaffScreen';

export interface HashRoute {
	screen: string;
	id?: string;
}

/**
 * Hash routing is detail-only: the screen is carried by the
 * wp-admin page itself - one real page per menu slug, `data-screen` on the mount point set by
 * `AdminPage::render()` - so the hash never carries a screen of its own, only a detail id for that
 * same screen, e.g. `admin.php?page=reservant-bookings#/{uuid}`.
 */
export function parseHash( screen: string, hash: string ): HashRoute {
	const match = /^#\/(.*)$/.exec( hash );
	if ( null === match ) {
		return { screen };
	}
	const id = decodeURIComponent( match[ 1 ] ?? '' );
	return '' === id ? { screen } : { screen, id };
}

/**
 * Which screen a wp-admin URL asks for, or `null` if it is not one of ours.
 *
 * Read back off the `page` query parameter rather than remembered in the history entry's state,
 * because the browser hands back entries this session never pushed: a bookmark, a reload, a back
 * button that reaches past the first client-side navigation. The URL is the only part of a history
 * entry that is always populated.
 */
export function screenFromUrl( url: string, entries: NavEntry[] ): string | null {
	// The hash comes off first. `window.location.search` never carries one, but a caller passing a
	// whole href does, and `?page=reservant-bookings#/57c9` would otherwise read as a page named
	// "reservant-bookings#/57c9" and match nothing.
	const query = url.split( '#' )[ 0 ]?.split( '?' )[ 1 ] ?? '';
	const page = new URLSearchParams( query ).get( 'page' );
	if ( null === page ) {
		return null;
	}
	return entries.find( ( entry ) => entry.slug === page )?.screen ?? null;
}

/**
 * Renders the current route's screen. The `default` branch survives only as a guard for a menu slug
 * this switch has not caught up to.
 */
function renderScreen( route: HashRoute ): JSX.Element {
	switch ( route.screen ) {
		case 'calendar':
			return <CalendarScreen />;
		case 'my-calendar':
			return <MyCalendarScreen />;
		case 'bookings':
			return <BookingsScreen id={ route.id } />;
		case 'services':
			// The id routes to a service's own page - an event's dates, an appointment's
			// sections, or the `new-*` create forms.
			return <ServicesScreen id={ route.id } />;
		case 'staff':
			// The id routes to a staff member's own page, or the `#/new` create form.
			return <StaffScreen id={ route.id } />;
		// No 'events' case: the Events menu entry left `AdminPage::NAV`, so no
		// wp-admin page serves `data-screen="events"` any more - the occurrence surface lives on
		// the event detail page under 'services'. A stale bookmark to the old slug never reaches
		// this switch: WordPress itself refuses an unregistered admin page.
		case 'seat-maps':
			// The id routes to a seat map's own page, or the `#/new` create form.
			return <SeatMapsScreen id={ route.id } />;
		case 'settings':
			return <SettingsScreen />;
		default:
			return (
				<div className="rv-notice rv-notice--info">
					{ route.id
						? __( 'This detail view is not built yet.', 'reservant' )
						: __( 'This screen is not built yet.', 'reservant' ) }
				</div>
			);
	}
}

/** The calendar scrolls its own grid, so it opts out of the padded, scrolling screen body. */
function isFlush( screen: string ): boolean {
	return 'calendar' === screen || 'my-calendar' === screen;
}

/**
 * The location hash as React state - plus the resync call the rail's own navigation needs.
 * `pushState` never fires `hashchange`, so a client-side screen switch that drops the previous
 * screen's detail hash from the URL would leave the STATE still carrying it, and the next screen
 * would open on a detail id that belongs to the screen just left ("No service with this id" on a
 * freshly opened catalog was exactly this). Everyone who moves the URL without a `hashchange`
 * event calls `sync()`.
 */
function useHash(): { hash: string; sync: () => void } {
	const [ hash, setHash ] = useState( window.location.hash );

	useEffect( () => {
		const onHashChange = (): void => setHash( window.location.hash );
		window.addEventListener( 'hashchange', onHashChange );
		return () => window.removeEventListener( 'hashchange', onHashChange );
	}, [] );

	return { hash, sync: () => setHash( window.location.hash ) };
}

const queryClient = new QueryClient();

export interface AppProps {
	/** The screen this page was served as, from `data-screen` on the mount point. */
	screen: string;
	/** The current user's Reservant capabilities, from the inline boot config. */
	caps: string[];
	/** The navigation rail, already filtered by capability in PHP. */
	screens: NavEntry[];
}

/**
 * The application shell: a navigation rail, a top bar, and the current screen.
 *
 * Navigation is client-side. Every rail entry is still a real link to its real wp-admin URL, and
 * PHP still serves each of those URLs as its own page, so a hard refresh, a bookmark and an opened
 * new tab all land in the right place. What changes is that a click inside the app pushes the URL
 * instead of fetching it: the bundle is not re-parsed, the query cache survives, and switching
 * screens costs a render rather than a page load. `popstate` puts the back button back in charge.
 *
 * The screen itself renders inside a `ScreenErrorBoundary`, so one screen's render error shows as
 * an inline failure on that screen alone rather than unmounting the whole admin.
 */
export function App( { screen, caps, screens }: AppProps ) {
	const [ current, setCurrent ] = useState( screen );
	const [ theme, setTheme ] = useState< Theme >( storedTheme );
	const [ manualBookingOpen, setManualBookingOpen ] = useState( false );
	const { hash, sync: syncHash } = useHash();
	const route = parseHash( current, hash );

	useEffect( () => {
		const onPopState = (): void => {
			const next = screenFromUrl( window.location.search, screens );
			if ( null !== next ) {
				setCurrent( next );
			}
			// A back/forward step usually fires `hashchange` itself, but an entry that differs
			// only in `page=` does not - resync so the state can never keep a dead detail open.
			syncHash();
		};
		window.addEventListener( 'popstate', onPopState );
		return () => window.removeEventListener( 'popstate', onPopState );
		// `syncHash` is a fresh closure every render but only reads the live location, so the
		// listener re-binds on `screens` alone.
	}, [ screens ] );

	const entry = screens.find( ( item ) => item.screen === route.screen );
	const title = entry?.label ?? route.screen;

	// The one action the shell itself owns. Hidden from a staff-only viewer, who holds no
	// `reservant_manage_bookings`: the SPA renders no action buttons for staff-role users.
	const canBook = caps.includes( 'reservant_manage_bookings' );

	return (
		<QueryClientProvider client={ queryClient }>
			<ToastProvider>
				<div className="reservant-admin" data-rv-theme={ theme }>
					<div className="rv-app">
						<Rail
							entries={ screens }
							current={ route.screen }
							theme={ theme }
							onNavigate={ ( target ) => {
								// The detail hash belongs to the screen being left, so it goes with it -
								// and `pushState` fires no `hashchange`, so the state is resynced by hand.
								window.history.pushState( {}, '', target.url );
								syncHash();
								setCurrent( target.screen );
							} }
							onThemeChange={ ( next ) => {
								setTheme( next );
								rememberTheme( next );
							} }
						/>

						<main className="rv-main">
							<header className="rv-topbar">
								<h1 className="rv-topbar__title">{ title }</h1>
								{ canBook && (
									<div className="rv-topbar__tools">
										<button
											type="button"
											className="rv-btn rv-btn--primary"
											onClick={ () => setManualBookingOpen( true ) }
										>
											{ __( 'New booking', 'reservant' ) }
										</button>
									</div>
								) }
							</header>

							<div className={ isFlush( route.screen ) ? 'rv-screen rv-screen--flush' : 'rv-screen' }>
								{ /* Keyed on the route so navigating remounts a fresh boundary - see `ScreenErrorBoundary`. */ }
								<ScreenErrorBoundary key={ `${ route.screen }:${ route.id ?? '' }` }>
									{ renderScreen( route ) }
								</ScreenErrorBoundary>
							</div>
						</main>
					</div>

					{ manualBookingOpen && <ManualBookingModal onClose={ () => setManualBookingOpen( false ) } /> }
				</div>
			</ToastProvider>
		</QueryClientProvider>
	);
}

import { parseHash, screenFromUrl } from '../components/App';
import type { NavEntry } from '../boot';

const NAV: NavEntry[] = [
	{ screen: 'calendar', slug: 'reservant', label: 'Calendar', url: '/wp-admin/admin.php?page=reservant', group: 'today', pending: 0 },
	{ screen: 'bookings', slug: 'reservant-bookings', label: 'Bookings', url: '/wp-admin/admin.php?page=reservant-bookings', group: 'today', pending: 2 },
];

describe( 'screenFromUrl', () => {
	it( 'reads the screen off the page parameter', () => {
		expect( screenFromUrl( '?page=reservant-bookings', NAV ) ).toBe( 'bookings' );
	} );

	it( 'reads it from a full wp-admin URL, not just a bare query string', () => {
		expect( screenFromUrl( 'http://example.test/wp-admin/admin.php?page=reservant', NAV ) ).toBe( 'calendar' );
	} );

	it( 'ignores the detail hash, which belongs to the screen rather than choosing it', () => {
		expect( screenFromUrl( '?page=reservant-bookings#/57c9', NAV ) ).toBe( 'bookings' );
	} );

	/**
	 * The back button can reach a wp-admin page that is not ours - Dashboard, Plugins - and a
	 * history entry pushed before the app mounted has no page parameter at all. Both have to answer
	 * "not one of mine" rather than a screen, or `popstate` would swap the SPA to some other page's
	 * content while the browser is busy loading that page for real.
	 */
	it( 'answers null for a wp-admin page that is not one of ours', () => {
		expect( screenFromUrl( '?page=woocommerce', NAV ) ).toBeNull();
	} );

	it( 'answers null when there is no page parameter at all', () => {
		expect( screenFromUrl( '/wp-admin/index.php', NAV ) ).toBeNull();
	} );
} );

describe( 'parseHash', () => {
	it( 'reads the detail id off the hash for the current screen', () => {
		expect( parseHash( 'bookings', '#/57c9' ) ).toEqual( { screen: 'bookings', id: '57c9' } );
	} );

	it( 'has no id when the hash is empty', () => {
		expect( parseHash( 'calendar', '' ) ).toEqual( { screen: 'calendar' } );
	} );

	it( 'has no id for a bare hash with nothing after the slash', () => {
		expect( parseHash( 'calendar', '#/' ) ).toEqual( { screen: 'calendar' } );
	} );

	it( 'decodes a URL-encoded id', () => {
		expect( parseHash( 'bookings', '#/abc%2Fdef' ) ).toEqual( { screen: 'bookings', id: 'abc/def' } );
	} );
} );

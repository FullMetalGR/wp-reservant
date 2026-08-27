<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Admin;

use Reservant\Admin\AdminPage;
use Reservant\Admin\Capabilities;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * The chassis under packaging: one `Feature` map, read by two surfaces.
 *
 * The wp-admin menu and the SPA's rail both come from `AdminPage::NAV`, and both now filter it by
 * entitlement as well as by capability. Doing it in one loop each, off one map, is what stops the
 * two from drifting - a screen the rail offers and wp-admin refuses to render is a dead link, and a
 * screen wp-admin serves while the rail hides it is a boundary that is only a rumour.
 */
final class AdminChassisEntitlementsTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/screen.php';
		Capabilities::sync();

		$GLOBALS['menu']               = array();
		$GLOBALS['submenu']            = array();
		$GLOBALS['admin_page_hooks']   = array();
		$GLOBALS['_registered_pages']  = array();
		$GLOBALS['_parent_pages']      = array();
		$GLOBALS['_wp_submenu_nopriv'] = array();

		wp_deregister_script( 'reservant-admin' );
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'administrator' ) ) );
	}

	/** @return array<string, mixed> */
	private function boot( string $slug = 'reservant' ): array {
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		$hook = get_plugin_page_hookname( $slug, '' );
		set_current_screen( $hook );
		do_action( 'admin_enqueue_scripts', $hook );

		$inline  = wp_scripts()->get_data( 'reservant-admin', 'before' );
		$scripts = array_values( array_filter( (array) $inline, static fn ( $e ): bool => is_string( $e ) && '' !== $e ) );
		$js      = $scripts[0];
		$config  = json_decode( substr( $js, strlen( 'window.reservantAdmin = ' ), -1 ), true );
		self::assertIsArray( $config );
		return $config;
	}

	/** @return list<string> the `screen` of every rail item, in order. */
	private function rail(): array {
		return array_map(
			static fn ( array $item ): string => (string) $item['screen'],
			$this->boot()['screens']
		);
	}

	private function catalogLabel(): string {
		foreach ( $this->boot()['screens'] as $item ) {
			if ( 'services' === $item['screen'] ) {
				return (string) $item['label'];
			}
		}
		return '';
	}

	public function test_the_boot_config_names_what_this_site_has_bought(): void {
		$this->entitledTo( array( 'events', 'seat-maps' ) );

		self::assertSame( array( 'events', 'seat-maps' ), $this->boot()['entitlements'] );
	}

	/**
	 * And it is a TOP-LEVEL key rather than a field inside `license`.
	 *
	 * `license` is null for a staff-only viewer - the bound domain and the check history are the
	 * operator's business - but that viewer still needs a rail with the right screens on it. Nesting
	 * the entitlements inside the licence payload would have made "no licensing diagnostics" and
	 * "no idea what this site sells" the same decision.
	 */
	public function test_a_viewer_with_no_licence_payload_still_learns_what_the_site_sells(): void {
		wp_set_current_user( self::factory()->user->create( array( 'role' => 'reservant_staff' ) ) );
		$this->entitledTo( array( 'appointments' ) );

		// Their one page is My Calendar; the full menu is not theirs to render.
		$config = $this->boot( 'reservant-my-calendar' );

		self::assertNull( $config['license'], 'the precondition this case exists for' );
		self::assertSame( array( 'appointments' ), $config['entitlements'] );
	}

	public function test_the_rail_drops_the_screens_this_site_did_not_buy(): void {
		$this->entitledTo( array( 'appointments' ) );

		$rail = $this->rail();

		self::assertContains( 'services', $rail );
		self::assertNotContains( 'staff', $rail );
		self::assertNotContains( 'events', $rail );
		self::assertNotContains( 'seat-maps', $rail );
	}

	/** The control: buy the addons and they are there. */
	public function test_the_rail_keeps_the_screens_this_site_did_buy(): void {
		$this->entitledTo( array( 'appointments', 'events', 'staff', 'seat-maps' ) );

		$rail = $this->rail();

		self::assertContains( 'staff', $rail );
		self::assertContains( 'seat-maps', $rail );
	}

	/**
	 * The catalog absorbed the Events entry: one list holds both service
	 * types behind tabs, so a second menu item pointing at the same records is a duplicate, not a
	 * screen. No entitlement brings it back - this is the fully-bought packaging - and wp-admin
	 * agrees with the rail, so the old URL stops being served rather than lingering unlinked.
	 */
	public function test_the_events_menu_entry_is_gone_even_fully_bought(): void {
		$this->entitledTo( array( 'appointments', 'events', 'staff', 'seat-maps' ) );

		self::assertNotContains( 'events', $this->rail() );

		$slugs = array_map(
			static fn ( array $item ): string => (string) $item[2],
			$GLOBALS['submenu']['reservant'] ?? array()
		);
		self::assertNotContains( 'reservant-events', $slugs );
	}

	/** The floor is not a feature and never leaves, whatever a site has or has not paid for. */
	public function test_the_floor_survives_an_empty_entitlement_set(): void {
		$this->entitledTo( array() );

		$rail = $this->rail();

		self::assertSame( array( 'calendar', 'bookings', 'settings' ), $rail );
	}

	/**
	 * The catalog menu follows the licence in LABEL only. The table stays `services`, the enum stays
	 * `ServiceType` and the route stays `/services` - an owner selling one kind of thing should not
	 * have to read the word for the other, but nothing underneath it changes.
	 */
	public function test_the_catalog_is_called_what_this_site_actually_sells(): void {
		$this->entitledTo( array( 'appointments' ) );
		self::assertSame( 'Appointments', $this->catalogLabel() );
	}

	public function test_an_events_only_site_calls_the_same_screen_events(): void {
		$this->entitledTo( array( 'events' ) );
		self::assertSame( 'Events', $this->catalogLabel() );
	}

	public function test_a_site_selling_both_gets_the_word_that_covers_them(): void {
		$this->entitledTo( array( 'appointments', 'events' ) );
		self::assertSame( 'Services', $this->catalogLabel() );
	}

	/**
	 * wp-admin must agree with the rail, or the boundary is decorative: a submenu page that is still
	 * registered is still reachable by anyone who types its URL, however carefully the rail avoids
	 * drawing a link to it.
	 */
	public function test_wp_admin_registers_no_page_for_a_screen_this_site_did_not_buy(): void {
		$this->entitledTo( array( 'appointments' ) );
		$this->boot();

		$slugs = array_map(
			static fn ( array $item ): string => (string) $item[2],
			$GLOBALS['submenu']['reservant'] ?? array()
		);

		self::assertContains( 'reservant-services', $slugs );
		self::assertNotContains( 'reservant-staff', $slugs );
		self::assertNotContains( 'reservant-seat-maps', $slugs );
	}
}

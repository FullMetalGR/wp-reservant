<?php
declare( strict_types=1 );

namespace Reservant\Tests\Integration\Admin;

use Reservant\Admin\AdminPage;
use Reservant\Admin\Capabilities;
use Reservant\Application\Dto\AppointmentRequest;
use Reservant\Application\Dto\Customer;
use Reservant\Application\Dto\HoldRequest;
use Reservant\Application\Dto\SegmentChoice;
use Reservant\Application\HoldBooking;
use Reservant\Domain\Availability\AvailabilityRule;
use Reservant\Infrastructure\Db\AvailabilityRepository;
use Reservant\Infrastructure\Db\ResourceRepository;
use Reservant\Infrastructure\Db\ServiceRepository;
use Reservant\Tests\Integration\ReservantTestCase;

/**
 * `Admin\AdminPage`: menu registration per role, the shared mount-point
 * page callback, the enqueue gate (only our own pages), the inline boot config, and the Bookings
 * submenu's pending-approval bubble.
 */
final class AdminPageTest extends ReservantTestCase {

	public function set_up(): void {
		parent::set_up();
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/screen.php';
		Capabilities::sync();

		// WordPress's admin-menu globals are plain superglobals, not part of the hook system the
		// test scaffolding backs up/restores between tests - reset them here so one test's
		// add_menu_page()/add_submenu_page() calls never leak into the next.
		$GLOBALS['menu']               = array();
		$GLOBALS['submenu']            = array();
		$GLOBALS['admin_page_hooks']   = array();
		$GLOBALS['_registered_pages']  = array();
		$GLOBALS['_parent_pages']      = array();
		$GLOBALS['_wp_submenu_nopriv'] = array();

		// `wp_scripts()` is a global singleton the test scaffolding does not reset either - an
		// earlier test's enqueue (and its inline script data) would otherwise still be sitting on
		// the 'reservant-admin' handle when this test enqueues it again.
		wp_deregister_script( 'reservant-admin' );
	}

	private function asAdmin(): int {
		$id = self::factory()->user->create( array( 'role' => 'administrator' ) );
		wp_set_current_user( $id );
		return $id;
	}

	/** The `reservant_staff` role, exactly as `Capabilities::sync()` builds it (view_own_calendar + approve_bookings). */
	private function asStaff(): int {
		$id = self::factory()->user->create( array( 'role' => 'reservant_staff' ) );
		wp_set_current_user( $id );
		return $id;
	}

	private function asSubscriber(): int {
		$id = self::factory()->user->create( array( 'role' => 'subscriber' ) );
		wp_set_current_user( $id );
		return $id;
	}

	// ---------------------------------------------------------------- menu registration

	public function testAdministratorSeesAllSixPagesUnderTheTopLevelMenu(): void {
		$this->asAdmin();
		( new AdminPage() )->menu();

		// No Events page: the catalog is the one screen for both service types.
		self::assertCount(
			6,
			$GLOBALS['submenu']['reservant'] ?? array(),
			'Calendar, Bookings, Services, Staff, Seat Maps, Settings'
		);
		self::assertArrayNotHasKey( 'reservant-my-calendar', array_flip( array_column( $GLOBALS['menu'], 2 ) ) );
	}

	public function testAdministratorTopLevelMenuUsesTheBookingsCapabilityAndIcon(): void {
		$this->asAdmin();
		( new AdminPage() )->menu();

		$top = null;
		foreach ( $GLOBALS['menu'] as $entry ) {
			if ( 'reservant' === $entry[2] ) {
				$top = $entry;
			}
		}
		self::assertNotNull( $top, 'the top-level "reservant" menu must be registered' );
		self::assertSame( 'reservant_manage_bookings', $top[1] );
		self::assertSame( 'dashicons-calendar-alt', $top[6] );
	}

	public function testStaffOnlyUserSeesExactlyMyCalendar(): void {
		$this->asStaff();
		( new AdminPage() )->menu();

		self::assertArrayNotHasKey( 'reservant', $GLOBALS['submenu'] );
		$slugs = array_column( $GLOBALS['menu'], 2 );
		self::assertSame( array( 'reservant-my-calendar' ), $slugs );
	}

	public function testSubscriberSeesNoMenuAtAll(): void {
		$this->asSubscriber();
		( new AdminPage() )->menu();

		self::assertArrayNotHasKey( 'reservant', $GLOBALS['submenu'] );
		self::assertSame( array(), $GLOBALS['menu'] );
	}

	// ---------------------------------------------------------------- page callbacks

	public function testEachPageCallbackPrintsTheMountPointWithItsOwnScreen(): void {
		$this->asAdmin();
		( new AdminPage() )->menu();

		ob_start();
		do_action( get_plugin_page_hookname( 'reservant', '' ) );
		$calendar = (string) ob_get_clean();
		self::assertStringContainsString( 'id="reservant-admin-root"', $calendar );
		self::assertStringContainsString( 'data-screen="calendar"', $calendar );

		ob_start();
		do_action( get_plugin_page_hookname( 'reservant-bookings', 'reservant' ) );
		$bookings = (string) ob_get_clean();
		self::assertStringContainsString( 'data-screen="bookings"', $bookings );

		ob_start();
		do_action( get_plugin_page_hookname( 'reservant-settings', 'reservant' ) );
		$settings = (string) ob_get_clean();
		self::assertStringContainsString( 'data-screen="settings"', $settings );
	}

	public function testMyCalendarPageCallbackPrintsItsOwnScreen(): void {
		$this->asStaff();
		( new AdminPage() )->menu();

		ob_start();
		do_action( get_plugin_page_hookname( 'reservant-my-calendar', '' ) );
		$html = (string) ob_get_clean();
		self::assertStringContainsString( 'id="reservant-admin-root"', $html );
		self::assertStringContainsString( 'data-screen="my-calendar"', $html );
	}

	// ---------------------------------------------------------------- enqueue

	public function testAssetsEnqueueOnlyOnOurOwnPages(): void {
		self::assertFileExists(
			RESERVANT_PATH . 'build/admin.asset.php',
			'run `npm run build` before the integration suite so the enqueue path under test is real'
		);

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );

		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
		self::assertTrue( wp_script_is( 'reservant-admin', 'enqueued' ), 'our own page must enqueue the bundle' );

		wp_dequeue_script( 'reservant-admin' );
		wp_deregister_script( 'reservant-admin' );

		set_current_screen( 'edit.php' );
		do_action( 'admin_enqueue_scripts', 'edit.php' );
		self::assertFalse( wp_script_is( 'reservant-admin', 'enqueued' ), 'an unrelated wp-admin page must not enqueue it' );
	}

	public function testTheAdminStylesheetDeclaresItsRtlTwin(): void {
		self::assertFileExists(
			RESERVANT_PATH . 'build/admin.asset.php',
			'run `npm run build` before the integration suite so the enqueue path under test is real'
		);

		$this->asAdmin();
		// set_up() resets only the script handle; the style handle would otherwise carry an
		// earlier test's registration (and its data) into this one.
		wp_dequeue_style( 'reservant-admin' );
		wp_deregister_style( 'reservant-admin' );
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );

		self::assertTrue( wp_style_is( 'reservant-admin', 'enqueued' ), 'our own page must enqueue the admin stylesheet' );
		// The build emits an RTL twin (build/admin-rtl.css); declaring it via style_add_data is
		// what makes WordPress swap the whole sheet for RTL admin locales. 'replace' derives the
		// URL as s/.css/-rtl.css/, so the twin's on-disk name must match that derivation - the
		// same contract the frontend sheet already declares (Frontend\Assets, pinned by
		// ShortcodeTest). Without it an RTL admin locale is served the LTR sheet even though the
		// correct one shipped.
		self::assertSame( 'replace', wp_styles()->get_data( 'reservant-admin', 'rtl' ) );
		self::assertFileExists( RESERVANT_PATH . 'build/admin-rtl.css' );
	}

	public function testInlineConfigCarriesCapsAndRestRoot(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );

		$config = $this->inlineConfig();
		self::assertSame( untrailingslashit( rest_url() ), untrailingslashit( $config['restRoot'] ) );
		self::assertNotEmpty( $config['nonce'] );
		self::assertSame(
			array( 'reservant_manage_bookings', 'reservant_approve_bookings', 'reservant_manage_settings', 'reservant_view_own_calendar' ),
			$config['caps']
		);
		self::assertSame( 'EUR', $config['currency'] );
		self::assertSame( 5, $config['granularityMin'] );
	}

	/**
	 * `start_of_week` rides in the bootstrap because the admin once carried two week definitions
	 * at the same time: the calendar computed Sunday-start weeks (date-fns's silent enUS default)
	 * while the date picker hardcoded Monday, and the two sat side by side in the manual booking
	 * flow. The SPA spends this one field on every week boundary it draws - grid columns, fetch
	 * window, toolbar title, month grid - so the stored option must arrive intact, INCLUDING
	 * Sunday: its stored form is the string '0', which a careless empty()-or-cast reading would
	 * swallow into a default.
	 */
	public function testInlineConfigCarriesTheStoredStartOfWeek(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );

		// The option is stored as a string, so that is the shape exercised here.
		foreach ( array( array( '0', 0 ), array( '6', 6 ) ) as list( $stored, $expected ) ) {
			update_option( 'start_of_week', $stored );
			wp_deregister_script( 'reservant-admin' );
			do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
			self::assertSame( $expected, $this->inlineConfig()['startOfWeek'], "stored '{$stored}'" );
		}
	}

	/**
	 * The option reaches the wire validated, not cast: `(int) 'garbage'` is 0, which would turn a
	 * corrupt row into "weeks start on Sunday" - a coin toss wearing the shape of an answer. A
	 * value that is not a weekday index falls back to Monday instead, because that is WordPress's
	 * own shipped default for this option and what the admin rendered while the value was still
	 * hardcoded, so a broken import leaves the weeks the operator already had.
	 */
	public function testInlineConfigClampsACorruptStartOfWeekToMonday(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );

		// Out-of-range values are reachable through update_option() itself: core's
		// sanitize_option() only casts this option to int, it never range-checks it.
		foreach ( array( '9', '-1' ) as $outOfRange ) {
			update_option( 'start_of_week', $outOfRange );
			wp_deregister_script( 'reservant-admin' );
			do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
			self::assertSame( 1, $this->inlineConfig()['startOfWeek'], "stored '{$outOfRange}'" );
		}

		// A NON-numeric value cannot be planted via update_option(): sanitize_option() launders
		// it to (int) 0 on the write path - the silent Sunday this reader exists to refuse. It
		// still reaches get_option() from outside that path (a direct DB edit, a broken import
		// bypassing the API), so plant it at the read seam instead.
		$garbage = static fn (): string => 'garbage';
		add_filter( 'pre_option_start_of_week', $garbage );
		wp_deregister_script( 'reservant-admin' );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
		remove_filter( 'pre_option_start_of_week', $garbage );
		self::assertSame( 1, $this->inlineConfig()['startOfWeek'], 'a non-numeric read' );
	}

	/**
	 * `date_format`/`time_format` ride in the bootstrap for the reason `start_of_week` does: the
	 * admin's dates must follow what the owner set under Settings > General, not a convention
	 * hardcoded in TypeScript or the reader's browser locale. Two stored values per option,
	 * because a single one cannot tell "ships the option" apart from "hardcodes the value that
	 * happens to match" - and the values arrive VERBATIM, in the PHP `date()` alphabet: the
	 * client's `convertPhpFormat()` owns the translation, and a server-side rewrite would give
	 * the two sides different inputs to disagree over.
	 */
	public function testInlineConfigCarriesTheStoredDateAndTimeFormatsVerbatim(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );

		$cases = array(
			array( 'd/m/Y', 'H:i' ),
			array( 'F j, Y', 'g:i a' ),
		);
		foreach ( $cases as list( $dateFormat, $timeFormat ) ) {
			update_option( 'date_format', $dateFormat );
			update_option( 'time_format', $timeFormat );
			wp_deregister_script( 'reservant-admin' );
			do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
			$config = $this->inlineConfig();
			self::assertSame( $dateFormat, $config['dateFormat'], "stored '{$dateFormat}'" );
			self::assertSame( $timeFormat, $config['timeFormat'], "stored '{$timeFormat}'" );
		}
	}

	/**
	 * Only EMPTINESS is refused server-side - a blank format would render every date on the admin
	 * as empty text, which reads as bookings with no time, not as a preference. Anything with
	 * content ships verbatim (the client's converter is total and cannot be thrown by it), so the
	 * only fallback values are WordPress's own shipped defaults: a blanked option looks stock,
	 * never broken. Settings > General's "Custom" fields will happily store the empty string, so
	 * this is a reachable state, not paranoia.
	 */
	public function testInlineConfigFallsBackToTheShippedFormatsForABlankOption(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant', '' ) );

		// Blank and whitespace-only, plus the non-string a broken import can leave behind
		// (planted at the read seam - update_option() would store it stringified).
		update_option( 'date_format', '' );
		update_option( 'time_format', '   ' );
		wp_deregister_script( 'reservant-admin' );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
		$config = $this->inlineConfig();
		self::assertSame( 'F j, Y', $config['dateFormat'], 'a blank date_format' );
		self::assertSame( 'g:i a', $config['timeFormat'], 'a whitespace-only time_format' );

		$garbage = static fn (): array => array( 'not', 'a', 'format' );
		add_filter( 'pre_option_date_format', $garbage );
		wp_deregister_script( 'reservant-admin' );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant', '' ) );
		remove_filter( 'pre_option_date_format', $garbage );
		self::assertSame( 'F j, Y', $this->inlineConfig()['dateFormat'], 'a non-string read' );
	}

	/**
	 * P8.3's Settings screen reads the license from the bootstrap rather than fetching it, because
	 * an unlicensed site has every configuration screen to draw as read-only and a round trip first
	 * is a screen that renders once wrongly and then corrects itself. The shape is
	 * `Rest\Admin\LicensePayload`'s - the same one `GET /admin/license` answers with - so the SPA
	 * parses one shape whether the status arrived with the page or came back from an activation.
	 */
	public function testInlineConfigCarriesTheLicenseInTheSameShapeTheRestRouteAnswersWith(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );
		$this->licenseThisSite();

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant-settings', 'reservant' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant-settings', 'reservant' ) );

		$license = $this->inlineConfig()['license'];
		self::assertIsArray( $license );
		self::assertSame(
			array( 'state', 'active', 'masked_key', 'domain', 'last_checked_at', 'grace_ends_at' ),
			array_keys( $license )
		);
		self::assertSame( 'active', $license['state'] );
		self::assertTrue( $license['active'] );
		self::assertSame( '********0001', $license['masked_key'] );
	}

	/** The plaintext key is a credential. It is stored, and it never leaves the server. */
	public function testInlineConfigNeverCarriesThePlaintextLicenseKey(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );
		$this->licenseThisSite();

		$this->asAdmin();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant-settings', 'reservant' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant-settings', 'reservant' ) );

		self::assertStringNotContainsString( 'RSVT-TEST-0000-0001', (string) wp_json_encode( $this->inlineConfig() ) );
	}

	/**
	 * The `caps` narrowing, one field over: a staff-only viewer's My Calendar page has no licensing
	 * section, no configuration screen to grey out and no way to act on the answer, so the bound
	 * domain and the check history - the operator's business - do not go to them.
	 */
	public function testInlineConfigWithholdsTheLicenseFromAViewerWhoCannotConfigureTheSite(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );
		$this->licenseThisSite();

		$this->asStaff();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant-my-calendar', '' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant-my-calendar', '' ) );

		self::assertNull( $this->inlineConfig()['license'] );
	}

	public function testInlineConfigOmitsCapsTheUserDoesNotHold(): void {
		self::assertFileExists( RESERVANT_PATH . 'build/admin.asset.php' );

		$this->asStaff();
		$page = new AdminPage();
		$page->register();
		do_action( 'admin_menu' );
		set_current_screen( get_plugin_page_hookname( 'reservant-my-calendar', '' ) );
		do_action( 'admin_enqueue_scripts', get_plugin_page_hookname( 'reservant-my-calendar', '' ) );

		$config = $this->inlineConfig();
		self::assertSame( array( 'reservant_approve_bookings', 'reservant_view_own_calendar' ), $config['caps'] );
	}

	/**
	 * @return array{restRoot:string,nonce:string,caps:list<string>,currency:string,timezone:string,granularityMin:int,startOfWeek:int,dateFormat:string,timeFormat:string,license:array<string, mixed>|null}
	 */
	private function inlineConfig(): array {
		$inline = wp_scripts()->get_data( 'reservant-admin', 'before' );
		self::assertIsArray( $inline );

		// `WP_Dependencies::add_inline_script()` casts `get_data()`'s own `false` ("nothing queued
		// yet") to `(array) false`, which in PHP is the one-element list `[false]`, not `[]` - so a
		// handle's very first inline script always shares its array with that leading `false`
		// placeholder. Filtering it out is the correct way to read this data, not a workaround for
		// a bug on either side.
		$scripts = array_values( array_filter( $inline, static fn ( $entry ): bool => is_string( $entry ) && '' !== $entry ) );
		self::assertCount( 1, $scripts, 'exactly one real inline script must have been added to this handle' );

		$js = $scripts[0];
		self::assertStringStartsWith( 'window.reservantAdmin = ', $js );
		$json = substr( $js, strlen( 'window.reservantAdmin = ' ), -1 );

		$config = json_decode( $json, true );
		self::assertIsArray( $config );
		/** @var array{restRoot:string,nonce:string,caps:list<string>,currency:string,timezone:string,granularityMin:int,startOfWeek:int,dateFormat:string,timeFormat:string,license:array<string, mixed>|null} $config */
		return $config;
	}

	// ---------------------------------------------------------------- pending-approval bubble

	public function testBookingsSubmenuBubblesThePendingApprovalCount(): void {
		global $wpdb;
		$this->asAdmin();

		self::assertStringNotContainsString(
			'pending-count',
			$this->bookingsSubmenuTitle(),
			'no bubble while nothing is awaiting approval'
		);

		$this->holdAwaitingApproval( $wpdb );

		$title = $this->bookingsSubmenuTitle();
		self::assertStringContainsString( 'pending-count', $title );
		self::assertStringContainsString( '>1<', $title );
	}

	private function bookingsSubmenuTitle(): string {
		$GLOBALS['submenu'] = array();
		$GLOBALS['menu']    = array();
		( new AdminPage() )->menu();
		foreach ( $GLOBALS['submenu']['reservant'] as $entry ) {
			if ( 'reservant-bookings' === $entry[2] ) {
				return (string) $entry[0];
			}
		}
		self::fail( 'the Bookings submenu entry must exist' );
	}

	/** Holds an approval-required appointment service so a real `awaiting_approval` row exists. */
	private function holdAwaitingApproval( \wpdb $wpdb ): void {
		$services  = new ServiceRepository( $wpdb );
		$resources = new ResourceRepository( $wpdb );
		$avail     = new AvailabilityRepository( $wpdb );

		$serviceId = $services->insert(
			array(
				'name'                => 'Consult',
				'type'                => 'appointment',
				'duration_min'        => 30,
				'price_minor'         => 1000,
				'payment_mode'        => 'onsite',
				'requires_approval'   => 1,
				'approval_hold_hours' => 48,
			)
		);
		$staff = $resources->insert( array( 'name' => 'Alex' ) );
		$resources->linkService( $serviceId, $staff );
		foreach ( range( 1, 7 ) as $weekday ) {
			$avail->insertRule( $staff, new AvailabilityRule( $weekday, '09:00', '17:00' ) );
		}

		HoldBooking::make( $wpdb )->execute(
			new HoldRequest(
				new Customer( 'Maria', 'maria@example.com' ),
				new AppointmentRequest( $this->utc( 1, '09:00' ), array( new SegmentChoice( $serviceId ) ) )
			),
			$this->utc( 0 )
		);
	}
}

<?php
declare( strict_types=1 );

namespace Reservant\Admin;

use Reservant\Settings;
use Reservant\Licensing\Entitlements;
use Reservant\Licensing\Feature;
use Reservant\Licensing\SiteEntitlements;

/**
 * The wp-admin chassis for the React SPA: a top-level
 * "Reservant" menu with capability-gated submenus for an owner/manager, or a single
 * "My Calendar" page for a staff-only viewer. Every page callback prints the same empty mount
 * point (`#reservant-admin-root`) with a `data-screen` attribute the SPA reads to pick its screen;
 * the bundle (`build/admin.js`) is enqueued only on these pages, never site-wide.
 *
 * WordPress's own `add_menu_page()` registers into `$menu` unconditionally, regardless of the
 * caller's capability - only whether the page's own render callback gets hooked is capability-
 * gated, not whether the entry exists at all. Which set of pages gets built at all is therefore
 * decided here, in PHP, by capability (`menu()`), rather than left to that later, narrower gate.
 */
final class AdminPage {

	private const TOP_SLUG = 'reservant';
	private const HANDLE   = 'reservant-admin';
	private const ICON     = 'dashicons-calendar-alt';

	/**
	 * The manager's navigation, in the order it appears, and the single source of truth for it.
	 *
	 * `fullMenu()` builds the wp-admin menu from this list and `config()` hands the same list to
	 * the SPA for its own rail. One list means the rail cannot drift from the menu - not in order,
	 * not in labels, and not in which entries a given capability is allowed to see.
	 *
	 * `group` only sorts the rail: work you do today, then the things you set up once.
	 *
	 * `owners` is the packaging half: the features that make an entry worth showing,
	 * where an EMPTY list means the floor - Calendar, Bookings and Settings are not features, have no
	 * `Feature` case, and never leave. More than one owner means ANY of them is enough, which is what
	 * the catalog needs: it is the screen for appointments and the screen for events, and a site that
	 * bought either has somewhere to manage what it sells.
	 *
	 * @var list<array{screen:string,slug:string,cap:string,group:string,owners:list<Feature>}>
	 */
	private const NAV = array(
		array(
			'screen' => 'calendar',
			'slug'   => 'reservant',
			'cap'    => 'reservant_manage_bookings',
			'group'  => 'today',
			'owners' => array(),
		),
		array(
			'screen' => 'bookings',
			'slug'   => 'reservant-bookings',
			'cap'    => 'reservant_manage_bookings',
			'group'  => 'today',
			'owners' => array(),
		),
		array(
			'screen' => 'services',
			'slug'   => 'reservant-services',
			'cap'    => 'reservant_manage_settings',
			'group'  => 'setup',
			'owners' => array( Feature::Appointments, Feature::Events ),
		),
		array(
			'screen' => 'staff',
			'slug'   => 'reservant-staff',
			'cap'    => 'reservant_manage_settings',
			'group'  => 'setup',
			'owners' => array( Feature::Staff ),
		),
		// No Events entry: the catalog (`services`) is the one screen for both service types -
		// a second menu item pointing at the same records would be a
		// duplicate, and its label already follows what the site sells (`labelFor()`).
		array(
			'screen' => 'seat-maps',
			'slug'   => 'reservant-seat-maps',
			'cap'    => 'reservant_manage_settings',
			'group'  => 'setup',
			'owners' => array( Feature::SeatMaps ),
		),
		array(
			'screen' => 'settings',
			'slug'   => 'reservant-settings',
			'cap'    => 'reservant_manage_settings',
			'group'  => 'setup',
			'owners' => array(),
		),
	);

	private readonly \wpdb $db;

	/** @var list<string> hook suffixes for our own pages - populated by menu(), read by maybeEnqueue(). */
	private array $pageHooks = array();

	public function __construct( ?\wpdb $db = null ) {
		global $wpdb;
		$this->db = $db ?? $wpdb;
	}

	public function register(): void {
		add_action(
			'admin_menu',
			function (): void {
				$this->menu();
			}
		);
		add_action(
			'admin_enqueue_scripts',
			function ( string $hookSuffix ): void {
				$this->maybeEnqueue( $hookSuffix );
			}
		);
		add_filter(
			'admin_body_class',
			function ( string $classes ): string {
				return $this->appBodyClass( $classes );
			}
		);
	}

	/**
	 * Marks our own pages, and only our own pages, with `reservant-app`.
	 *
	 * The stylesheet uses that class to switch off the WordPress admin menu and footer so the
	 * application can run full height with its own navigation rail. Scoping it to a body class
	 * rather than switching the chrome off globally is what keeps every other screen in the site
	 * exactly as WordPress drew it, including other plugins' screens.
	 *
	 * The screen id is compared against `$pageHooks`, populated by `menu()` on `admin_menu`, which
	 * always runs before the body class is printed. Deriving it from the live screen rather than
	 * from a flag set during enqueue means this does not depend on which of the two hooks fires
	 * first.
	 */
	private function appBodyClass( string $classes ): string {
		if ( ! function_exists( 'get_current_screen' ) ) {
			return $classes;
		}
		$screen = get_current_screen();
		if ( null === $screen || ! in_array( $screen->id, $this->pageHooks, true ) ) {
			return $classes;
		}
		return trim( $classes . ' reservant-app' );
	}

	/**
	 * Builds exactly one of: the full manager menu, the single staff my-calendar page,
	 * or nothing at all - see the class docblock for why this has to be decided here rather than
	 * relying on WordPress's own later per-page capability gate.
	 */
	public function menu(): void {
		$this->pageHooks = array();

		if ( current_user_can( 'reservant_manage_bookings' ) ) {
			$this->fullMenu();
			return;
		}
		if ( current_user_can( 'reservant_view_own_calendar' ) ) {
			$this->myCalendarMenu();
		}
	}

	private function fullMenu(): void {
		// Callback deliberately empty here: the very next call re-registers this same slug as its
		// own first submenu item (the standard core idiom for giving that first item a label -
		// "Calendar" - distinct from the top-level menu title "Reservant"), and that call is the
		// one that actually hooks the render callback. Passing a callback to both would register
		// it twice on the same hook and print the mount point twice.
		$this->pageHooks[] = (string) add_menu_page(
			__( 'Reservant', 'reservant' ),
			__( 'Reservant', 'reservant' ),
			'reservant_manage_bookings',
			self::TOP_SLUG,
			'',
			self::ICON
		);

		$entitlements = self::entitlements();

		foreach ( self::NAV as $entry ) {
			// wp-admin has to agree with the rail, or the boundary is decorative: a submenu page
			// that is still registered is still reachable by anyone who types its URL, however
			// carefully the rail avoids drawing a link to it.
			if ( ! self::entitledToEntry( $entitlements, $entry['owners'] ) ) {
				continue;
			}
			$screen = $entry['screen'];
			$hook   = add_submenu_page(
				self::TOP_SLUG,
				self::labelFor( $screen, $entitlements ),
				$this->menuTitle( $screen, $entitlements ),
				$entry['cap'],
				$entry['slug'],
				function () use ( $screen ): void {
					$this->render( $screen );
				}
			);
			if ( is_string( $hook ) ) {
				$this->pageHooks[] = $hook;
			}
		}
	}

	private function myCalendarMenu(): void {
		$this->pageHooks[] = (string) add_menu_page(
			__( 'My Calendar', 'reservant' ),
			__( 'My Calendar', 'reservant' ),
			'reservant_view_own_calendar',
			'reservant-my-calendar',
			function (): void {
				$this->render( 'my-calendar' );
			},
			self::ICON
		);
	}

	/**
	 * The owner-facing name of a screen, in one place, for the wp-admin menu and the SPA rail
	 * alike. A label that lived in TypeScript as well as here would drift, and no test could
	 * compare the two.
	 */
	private static function screenTitle( string $screen ): string {
		return match ( $screen ) {
			'calendar'    => __( 'Calendar', 'reservant' ),
			'bookings'    => __( 'Bookings', 'reservant' ),
			'services'    => __( 'Services', 'reservant' ),
			'staff'       => __( 'Staff', 'reservant' ),
			'events'      => __( 'Events', 'reservant' ),
			'seat-maps'   => __( 'Seat maps', 'reservant' ),
			'settings'    => __( 'Settings', 'reservant' ),
			'my-calendar' => __( 'My Calendar', 'reservant' ),
			default       => $screen,
		};
	}

	private function render( string $screen ): void {
		echo '<div id="reservant-admin-root" data-screen="' . esc_attr( $screen ) . '"></div>';
	}

	private function maybeEnqueue( string $hookSuffix ): void {
		if ( ! in_array( $hookSuffix, $this->pageHooks, true ) ) {
			return;
		}

		$assetFile = self::pluginPath() . 'build/admin.asset.php';
		if ( ! file_exists( $assetFile ) ) {
			// The bundle has not been built yet (a fresh checkout before `npm run build`, or a CI
			// job that only runs the PHP suites) - nothing to enqueue, not a fatal error.
			return;
		}
		/** @var array{dependencies: list<string>, version: string} $asset */
		$asset = include $assetFile;

		wp_enqueue_script(
			self::HANDLE,
			self::pluginUrl() . 'build/admin.js',
			$asset['dependencies'],
			$asset['version'],
			true
		);
		wp_set_script_translations( self::HANDLE, 'reservant' );

		// The build emits admin.css only once style content is pulled into the
		// entry chain - registered when it exists, never assumed.
		$cssFile = self::pluginPath() . 'build/admin.css';
		if ( file_exists( $cssFile ) ) {
			wp_enqueue_style( self::HANDLE, self::pluginUrl() . 'build/admin.css', array(), $asset['version'] );
			// The build emits the RTL twin (admin-rtl.css); 'replace' swaps the whole sheet for
			// RTL admin locales, deriving the URL as s/.css/-rtl.css/ - which matches the
			// emitted name. Same contract as the frontend sheet (Frontend\Assets::enqueue()).
			wp_style_add_data( self::HANDLE, 'rtl', 'replace' );
		}

		wp_add_inline_script(
			self::HANDLE,
			'window.reservantAdmin = ' . wp_json_encode( $this->config() ) . ';',
			'before'
		);
	}

	/**
	 * The SPA's boot config: REST root, nonce, the current user's own
	 * Reservant caps (never the full set - `caps` narrows what the SPA lets that particular user
	 * do, e.g. hiding action buttons for a staff-only viewer), currency, site timezone, the
	 * slot granularity, the site's week start, and the site's date/time display formats.
	 *
	 * `emailChoices` is the notification catalog (`Notifications\EmailCatalog::choices()`): the key
	 * and the owner-facing label of every message this build can send, so the Settings screen
	 * renders one checkbox each without a hard-coded list of its own. A list living in TypeScript
	 * could not be compared against the PHP one by any test, and an email added in a later phase
	 * would simply have no switch.
	 *
	 * `license` is the current `Licensing\LicenseStatus` in the SAME shape `GET /admin/license`
	 * returns (`Rest\Admin\LicensePayload`, the one place that decides it), so the SPA parses one
	 * shape whether the status arrived with the page or came back from an activation. It rides in
	 * the bootstrap rather than being fetched because an unlicensed site has every configuration
	 * screen to draw as read-only, and a round trip before it can do that is a screen that renders
	 * once wrongly and then corrects itself. The key is masked - `LicenseStatus` carries no other
	 * form of it - so nothing here is a credential.
	 *
	 * It is `null` for a caller without `reservant_manage_settings`, the same narrowing `caps`
	 * exists for: a staff-only viewer's My Calendar page has no licensing section, no configuration
	 * screen to grey out, and no way to act on the answer. The bound domain and the check history
	 * are the operator's business, not every logged-in user's.
	 *
	 * @return array{restRoot:string,nonce:string,caps:list<string>,currency:string,timezone:string,granularityMin:int,startOfWeek:int,dateFormat:string,timeFormat:string,emailChoices:list<array{key:string,label:string}>,license:array{state:string,active:bool,masked_key:string,domain:string,last_checked_at:?string,grace_ends_at:?string}|null,entitlements:list<string>,screens:list<array{screen:string,slug:string,label:string,url:string,group:string,pending:int}>,adminUrl:string}
	 */
	private function config(): array {
		$caps = array_values(
			array_filter(
				Capabilities::ALL,
				static fn ( string $cap ): bool => current_user_can( $cap )
			)
		);

		return array(
			'restRoot'       => esc_url_raw( rest_url() ),
			'nonce'          => wp_create_nonce( 'wp_rest' ),
			'caps'           => $caps,
			'currency'       => Settings::make()->currency(),
			'timezone'       => wp_timezone_string(),
			'granularityMin' => self::granularityMin(),
			'startOfWeek'    => self::startOfWeek(),
			'dateFormat'     => self::displayFormat( 'date_format', 'F j, Y' ),
			'timeFormat'     => self::displayFormat( 'time_format', 'g:i a' ),
			'emailChoices'   => \Reservant\Notifications\EmailCatalog::choices(),
			'license'        => self::license(),
			// Top level, deliberately NOT inside `license`: that payload is null for a staff-only
			// viewer, who still needs a rail with the right screens on it. Nesting these there would
			// make "no licensing diagnostics" and "no idea what this site sells" one decision.
			'entitlements'   => self::entitlements()->toSlugs(),
			'screens'        => $this->navigation(),
			'adminUrl'       => admin_url( 'admin.php' ),
		);
	}

	/**
	 * The license as the wire sees it, or null for a caller who may not configure the site.
	 *
	 * A `reservant/license_manager` implementation is third-party code and `status()` is called here
	 * on a wp-admin page render, so a throw is caught for the reason `AdminGuard::licensed()` catches
	 * one: a broken validator must not be a white screen where the plugin's admin used to be. The
	 * SPA reads a null as "the status is not known right now" and falls back to
	 * `GET /admin/license`, which is the same answer it would need on a stale bootstrap anyway.
	 *
	 * @return array{state:string,active:bool,masked_key:string,domain:string,last_checked_at:?string,grace_ends_at:?string}|null
	 */
	private static function license(): ?array {
		if ( ! current_user_can( 'reservant_manage_settings' ) ) {
			return null;
		}
		try {
			$status = \Reservant\Licensing\Providers::get()->status( new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) ) );
		} catch ( \Throwable $e ) {
			do_action( 'reservant/error', $e );
			return null;
		}
		return \Reservant\Rest\Admin\LicensePayload::of( $status );
	}

	private static function granularityMin(): int {
		return max( 1, (int) apply_filters( 'reservant/granularity_min', 5 ) );
	}

	/**
	 * The site's `start_of_week` option (Settings > General), clamped to a real weekday index
	 * (0 = Sunday through 6 = Saturday).
	 *
	 * The SPA spends this one value on every week boundary it draws - the calendar grid's
	 * columns, the `{from, to}` window it fetches, the toolbar title, and the date picker's
	 * month grid - because the admin once shipped two week definitions at the same time (the
	 * calendar on the date-fns Sunday default, the date picker hardcoding Monday) and a booking
	 * screen where the picker and the calendar disagree about what week it is misleads the
	 * operator side by side.
	 *
	 * The option is stored as a string and nothing stops a broken import or another plugin
	 * writing garbage into it, so the value is validated, not cast: `(int) 'garbage'` is 0, which
	 * would silently turn corruption into "Sunday" - a coin toss, not a fallback. Anything
	 * non-numeric or out of range falls back to Monday instead, because that is both WordPress's
	 * own shipped default for this option and what this admin rendered while the value was still
	 * hardcoded, so a site with an unreadable option keeps the weeks it already had.
	 */
	private static function startOfWeek(): int {
		$raw = get_option( 'start_of_week', 1 );
		$day = is_numeric( $raw ) ? (int) $raw : -1;
		return ( $day >= 0 && $day <= 6 ) ? $day : 1;
	}

	/**
	 * The site's `date_format` or `time_format` option (Settings > General), or WordPress's own
	 * shipped default for that option when the stored value is blank or not a string at all.
	 *
	 * Unlike `startOfWeek()`, the CONTENT is deliberately not validated here: the SPA converts
	 * these with `convertPhpFormat()` (assets/src/shared), which is total over the PHP `date()`
	 * alphabet - whatever an owner typed renders degraded at worst, never throws - so a server-side
	 * allowlist would only second-guess the one component built to absorb bad input. What does get
	 * refused is the value with nothing in it: a blank format would render every date on the admin
	 * as empty text, and a "When" column of blanks reads as bookings with no time - missing data,
	 * not a formatting preference. The fallbacks are the values a site that never touched
	 * Settings > General renders everywhere else in wp-admin, so a blanked option looks stock
	 * rather than broken.
	 */
	private static function displayFormat( string $option, string $shippedDefault ): string {
		$raw = get_option( $option );
		return is_string( $raw ) && '' !== trim( $raw ) ? $raw : $shippedDefault;
	}

	/**
	 * The screen's name as the wp-admin MENU shows it. Identical to `screenTitle()` everywhere
	 * except Bookings, which carries a pending-approval count bubble in the same markup wp-admin
	 * uses for its own counts (e.g. the Plugins update count).
	 *
	 * The COUNT query runs only for that one entry, and only while the menu is being built.
	 */
	private function menuTitle( string $screen, Entitlements $entitlements ): string {
		$title = self::labelFor( $screen, $entitlements );
		if ( 'bookings' !== $screen ) {
			return $title;
		}

		$count = $this->pendingApprovalCount();
		if ( $count <= 0 ) {
			return $title;
		}
		return sprintf(
			'%1$s <span class="awaiting-mod count-%2$d"><span class="pending-count">%2$d</span></span>',
			$title,
			$count
		);
	}

	/**
	 * The rail the current user is entitled to, in menu order, as the SPA needs it.
	 *
	 * Built from `NAV` and filtered by the same capabilities `fullMenu()` passes to
	 * `add_submenu_page()`, so the rail can never offer a screen wp-admin would refuse to render.
	 * `pending` rides along on Bookings because the rail draws the same count the menu does.
	 *
	 * A staff-only viewer gets their single screen here too, so the SPA has one shape to read
	 * rather than a special case.
	 *
	 * @return list<array{screen:string,slug:string,label:string,url:string,group:string,pending:int}>
	 */
	private function navigation(): array {
		if ( ! current_user_can( 'reservant_manage_bookings' ) ) {
			if ( ! current_user_can( 'reservant_view_own_calendar' ) ) {
				return array();
			}
			return array(
				array(
					'screen'  => 'my-calendar',
					'slug'    => 'reservant-my-calendar',
					'label'   => self::screenTitle( 'my-calendar' ),
					'url'     => admin_url( 'admin.php?page=reservant-my-calendar' ),
					'group'   => 'today',
					'pending' => 0,
				),
			);
		}

		$entitlements = self::entitlements();

		$items = array();
		foreach ( self::NAV as $entry ) {
			if ( ! current_user_can( $entry['cap'] ) ) {
				continue;
			}
			if ( ! self::entitledToEntry( $entitlements, $entry['owners'] ) ) {
				continue;
			}
			$items[] = array(
				'screen'  => $entry['screen'],
				'slug'    => $entry['slug'],
				'label'   => self::labelFor( $entry['screen'], $entitlements ),
				'url'     => admin_url( 'admin.php?page=' . $entry['slug'] ),
				'group'   => $entry['group'],
				'pending' => 'bookings' === $entry['screen'] ? $this->pendingApprovalCount() : 0,
			);
		}
		return $items;
	}

	/** What this site may use, asked once per page render and answered from the memoized front door. */
	private static function entitlements(): Entitlements {
		return SiteEntitlements::current( new \DateTimeImmutable( 'now', new \DateTimeZone( 'UTC' ) ) );
	}

	/**
	 * Whether a `NAV` entry is worth showing, on the packaging axis alone.
	 *
	 * An empty owner list is the FLOOR and always passes - Calendar, Bookings and Settings are not
	 * features and a site that has bought nothing still has bookings to honour. Several owners mean
	 * ANY of them will do.
	 *
	 * @param list<Feature> $owners
	 */
	private static function entitledToEntry( Entitlements $entitlements, array $owners ): bool {
		if ( array() === $owners ) {
			return true;
		}
		foreach ( $owners as $owner ) {
			if ( $entitlements->allows( $owner ) ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The catalog is called what this site actually sells; every other screen is called what it is.
	 *
	 * LABEL only. The table stays `reservant_services`, the enum stays `ServiceType`, the route stays
	 * `/admin/services` - an owner selling one kind of thing should not have to read the word for the
	 * other, but nothing underneath the label changes, and a site that later buys the second module
	 * finds the same screen renamed rather than a new one appearing.
	 */
	private static function labelFor( string $screen, Entitlements $entitlements ): string {
		if ( 'services' !== $screen ) {
			return self::screenTitle( $screen );
		}

		$appointments = $entitlements->allows( Feature::Appointments );
		$events       = $entitlements->allows( Feature::Events );

		if ( $appointments && ! $events ) {
			return __( 'Appointments', 'reservant' );
		}
		if ( $events && ! $appointments ) {
			return __( 'Events', 'reservant' );
		}
		return self::screenTitle( 'services' );
	}

	private function pendingApprovalCount(): int {
		$p = $this->db->prefix;
		return (int) $this->db->get_var(
			$this->db->prepare(
				"SELECT COUNT(*) FROM {$p}reservant_bookings WHERE status = %s AND hold_expires_at > UTC_TIMESTAMP()", // phpcs:ignore WordPress.DB.PreparedSQL
				'awaiting_approval'
			)
		);
	}

	/**
	 * `reservant.php` defines this before `Plugin` is ever reachable; the `defined()` guard exists
	 * only so static analysis of `src/` in isolation does not flag an unknown constant (mirrors
	 * `Plugin::version()`).
	 */
	private static function pluginPath(): string {
		return defined( 'RESERVANT_PATH' ) ? RESERVANT_PATH : '';
	}

	private static function pluginUrl(): string {
		return defined( 'RESERVANT_URL' ) ? RESERVANT_URL : '';
	}
}

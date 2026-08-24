import type { LicenseStatus } from './api/types';

/**
 * One switchable message: `Notifications\EmailCatalog::choices()`.
 *
 * The list is bootstrapped from the server rather than written here, so a message added in a later
 * phase gets its checkbox with no client-side change - and so the labels stay next to `KEYS`, where
 * a test can hold the two together.
 */
interface EmailChoice {
  key: string;
  label: string;
}

/**
 * One entry in the navigation rail, as `Admin\AdminPage::navigation()` built it.
 *
 * The rail is bootstrapped rather than written here for the reason `emailChoices` is: PHP already
 * decides the order, the labels and which capability each screen needs, and a second copy in
 * TypeScript would be a copy that drifts. It also means the rail can only ever offer screens
 * wp-admin would actually render for this user.
 */
export interface NavEntry {
  /** The `data-screen` value this entry renders. */
  screen: string;
  /** Its wp-admin page slug, e.g. `reservant-bookings`. */
  slug: string;
  label: string;
  /** The real wp-admin URL, so the entry works as a link and survives a hard refresh. */
  url: string;
  /** `today` for the work of the day, `setup` for what you configure once. Sorts the rail only. */
  group: string;
  /** Bookings waiting on a decision. Zero everywhere except Bookings. */
  pending: number;
}

export interface BootConfig {
  restRoot: string;
  nonce: string;
  caps: string[];
  currency: string;
  timezone: string;
  granularityMin: number;
  emailChoices: EmailChoice[];
  /**
   * The site's license as `Rest\Admin\LicensePayload` renders it - the same shape
   * `GET /admin/license` answers with, so the SPA parses one shape whether the status arrived with
   * the page or came back from an activation.
   *
   * It rides in the bootstrap rather than being fetched because an unlicensed owner should not
   * watch the Settings screen render once wrongly and then correct itself.
   *
   * `null` means "not known right now", NOT "unlicensed": `Admin\AdminPage::license()` answers null
   * both for a caller without `reservant_manage_settings` (a staff-only viewer, who has nothing to
   * act on) and for a `reservant/license_manager` implementation that threw. A screen that needs the
   * answer falls back to `GET /admin/license`; a screen that does not, ignores it.
   */
  license: LicenseStatus | null;
  /** The rail, in order, already filtered to what this user may open. */
  screens: NavEntry[];
  /** `admin.php`, absolute. The one URL the SPA needs to build a route it can push. */
  adminUrl: string;
}

declare global {
  interface Window {
    reservantAdmin?: BootConfig;
  }
}

export function bootConfig(): BootConfig {
  if (!window.reservantAdmin) {
    throw new Error('reservantAdmin missing');
  }
  return window.reservantAdmin;
}

import type { LicenseStatus } from './api/types';
import type { FeatureSlug } from './entitlements';
import { convertPhpFormat } from '../shared';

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

/**
 * A weekday index as WordPress's `start_of_week` option stores it and as date-fns and
 * react-day-picker consume it: 0 = Sunday through 6 = Saturday. One shared name so every
 * consumer of the option says the same thing about its range, and so a function taking it as a
 * parameter documents in its signature that it wants the SITE's week start, not any number.
 */
export type WeekStart = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface BootConfig {
  restRoot: string;
  nonce: string;
  caps: string[];
  currency: string;
  timezone: string;
  granularityMin: number;
  /**
   * The site's `start_of_week` option: which day the owner said a week begins on. Every week
   * boundary the admin draws - the calendar grid's columns (`localizerFor`), the window it
   * fetches (`rangeFor`), the title over it (`calendarTitle`) and the date picker's month grid
   * (`DateField`) - reads this one field, because two of them disagreeing puts two different
   * weeks on one screen at the same time. The union is honest on the wire, not a hope:
   * `Admin\AdminPage::startOfWeek()` refuses to ship a corrupt or out-of-range option value.
   */
  startOfWeek: WeekStart;
  /**
   * The site's `date_format` and `time_format` options (Settings > General), verbatim in PHP's
   * `date()` alphabet: the admin renders dates the way the OWNER told WordPress to, not the way
   * the reader's browser would (`toLocaleString()` was the old Bookings "When" column - the one
   * convention on the site that was nobody's decision). `Admin\AdminPage::displayFormat()`
   * guarantees they arrive non-blank, substituting WordPress's shipped defaults for a blanked
   * option; their CONTENT is deliberately unvalidated on both sides, because `convertPhpFormat()`
   * is total - an owner's typo degrades in rendering, it never throws. Consumers read these
   * through `siteFormats()` below, never raw, so the conversion happens in exactly one place.
   */
  dateFormat: string;
  timeFormat: string;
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
  /**
   * The feature slugs this site's licence entitles it to - `Admin\AdminPage::config()` hands over
   * `Licensing\SiteEntitlements::current()`'s answer, overrides already applied. Distinct from
   * licence STATE on purpose: `license` above says whether configuration writes
   * are frozen, this says which features exist here at all. Screens read it through `entitled()`
   * (`entitlements.ts`), never raw, so the missing-field fallback lives in exactly one place.
   */
  entitlements: FeatureSlug[];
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

/**
 * WordPress's shipped Settings > General defaults - the same values `AdminPage::displayFormat()`
 * substitutes for a blanked option, restated for the one gap PHP cannot close from its side: an
 * inline bootstrap cached from an OLDER plugin build predates these fields entirely, and
 * `convertPhpFormat(undefined)` would throw - the blanked-SPA failure that converter's whole
 * design exists to rule out, resurrected at its own call site. A config that old renders the
 * stock WordPress look instead.
 */
const SHIPPED_DATE_FORMAT = 'F j, Y';
const SHIPPED_TIME_FORMAT = 'g:i a';

export interface SiteFormats {
  /** `dateFormat` as a date-fns pattern, e.g. `MMMM d, yyyy`. */
  date: string;
  /** `timeFormat` as a date-fns pattern, e.g. `h:mm aaa`. */
  time: string;
  /** The two joined date-first with a single space - the "When" form for a full instant. */
  dateTime: string;
}

/**
 * The site's date and time conventions as date-fns patterns - the ONE seam between the raw PHP
 * formats on the bootstrap and every `format()` call in the admin. Consumers take their pattern
 * from here rather than converting for themselves so that the fallback above cannot fork: two
 * call sites each carrying their own default is how one screen ends up rendering stock WordPress
 * while its neighbour blanks.
 *
 * `dateTime` joins with a plain space rather than a translatable "at": the join sits between two
 * owner-chosen formats whose own locale nobody here knows, and a connector word in the admin's
 * display language spliced into the owner's Greek (or German, or ...) date reads worse than no
 * word at all.
 */
export function siteFormats(): SiteFormats {
  const { dateFormat = SHIPPED_DATE_FORMAT, timeFormat = SHIPPED_TIME_FORMAT } = bootConfig();
  const date = convertPhpFormat(dateFormat);
  const time = convertPhpFormat(timeFormat);
  return { date, time, dateTime: `${date} ${time}` };
}

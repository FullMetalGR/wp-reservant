import { bootConfig } from './boot';

/**
 * The four sellable units, spelled exactly as `Licensing\Feature` spells them.
 * The plural is load bearing there and therefore here: a slug `event` would sit one character from
 * the service type while meaning something entirely different, and a typo in a screen's gate would
 * fail closed with no error anywhere. This union makes that typo a compile error instead.
 */
export type FeatureSlug = 'appointments' | 'events' | 'staff' | 'seat-maps';

/**
 * Every unit this build sells - the packaging `stubAdminBoot` defaults to, and what `entitled()`
 * assumes when the bootstrap predates the field (see below).
 */
export const ALL_FEATURES: readonly FeatureSlug[] = [ 'appointments', 'events', 'staff', 'seat-maps' ];

/**
 * Is this feature sold on this site? The SPA's one gate over the entitlement set the bootstrap
 * carries (`Admin\AdminPage::config()`, resolved through `Licensing\SiteEntitlements::current()`).
 * Screens ask this rather than reading `bootConfig().entitlements` themselves so the fallback
 * below cannot fork across call sites - the same single-seam rule `siteFormats()` follows for the
 * display formats.
 *
 * An absent field means an inline bootstrap cached from a build that predates packaging, and every
 * such build sold everything - the server's grandfathering migration makes the same call for the
 * same sites. Assuming `none` instead would hide the catalog screens of a site that owns them
 * until its page cache expired.
 */
export function entitled( feature: FeatureSlug ): boolean {
	const { entitlements = ALL_FEATURES } = bootConfig();
	return entitlements.includes( feature );
}

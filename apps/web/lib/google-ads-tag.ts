export const GOOGLE_ADS_TAG_ID = "AW-18537844659";
export const GOOGLE_ADS_SCRIPT_URL = `https://www.googletagmanager.com/gtag/js?id=${GOOGLE_ADS_TAG_ID}`;
export const GOOGLE_ADS_PAGE_VIEW_SEND_TO = "AW-18537844659/leN9CKjR_sIdELOfxIdF";

const MOKAAIR_PRODUCTION_ORIGINS = new Set([
  "https://mokaair.com",
  "https://www.mokaair.com",
]);

/**
 * The Google Ads tag belongs to the production Mokaair account (495-821-5456).
 * Keeping the origin check server-side prevents local development, previews,
 * and automated test runs from firing external tag requests or test conversions.
 */
export function isGoogleAdsTagOrigin(siteUrl: string): boolean {
  try {
    return MOKAAIR_PRODUCTION_ORIGINS.has(new URL(siteUrl).origin);
  } catch {
    return false;
  }
}

// netlify/functions/utils/site-origin.js
// Корінь сайту Webflow, на який wfp-return повертає покупця після оплати.
//
// Адреси — константи, а не env: вони публічні, а одне джерело правди не дає їм розійтися з
// режимом WFP. Із заголовків запиту (Host, X-Forwarded-Host) нічого не беремо: їх контролює
// відправник, і це був би open redirect.

import { isTestMode } from "./wfp-config.js";

// Кошик лежить у localStorage, тож сайт і «Дякуємо» мають бути на одному origin:
// домен без www має переадресовувати на www (docs/prod-checklist.md, розділ 6)
export const PRODUCTION_SITE_ORIGIN = "https://www.raebytovstyi.com";
export const STAGING_SITE_ORIGIN = "https://rae-otsedesign.webflow.io";

export const THANK_YOU_PATH = "/thank-you";

// Netlify CLI сам ставить NETLIFY_DEV="true" у `netlify dev` (зокрема з --live, тобто через
// тунель). На задеплоєних функціях змінної немає
export function isNetlifyDev(env = process.env) {
  return env.NETLIFY_DEV === "true";
}

// Тестовий мерчант або netlify dev / тунель → staging, інакше (live-мерчант) → прод
export function resolveSiteOrigin(env = process.env) {
  return isTestMode(env) || isNetlifyDev(env) ? STAGING_SITE_ORIGIN : PRODUCTION_SITE_ORIGIN;
}

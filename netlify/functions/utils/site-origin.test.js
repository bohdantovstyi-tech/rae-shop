import { describe, expect, it } from "vitest";
import { isNetlifyDev, PRODUCTION_SITE_ORIGIN, resolveSiteOrigin, STAGING_SITE_ORIGIN } from "./site-origin.js";

describe("resolveSiteOrigin", () => {
  it("адреси — https без кінцевого слеша", () => {
    expect(PRODUCTION_SITE_ORIGIN).toBe("https://www.raebytovstyi.com");
    expect(STAGING_SITE_ORIGIN).toBe("https://rae-otsedesign.webflow.io");
  });

  it("live-мерчант (WFP_TEST_MODE не \"true\") → прод", () => {
    for (const env of [{}, { WFP_TEST_MODE: "false" }, { WFP_TEST_MODE: "" }, { WFP_TEST_MODE: "1" }]) {
      expect(resolveSiteOrigin(env)).toBe(PRODUCTION_SITE_ORIGIN);
    }
  });

  it("тестовий мерчант → staging", () => {
    expect(resolveSiteOrigin({ WFP_TEST_MODE: "true" })).toBe(STAGING_SITE_ORIGIN);
  });

  it("netlify dev (тунель) → staging, навіть з live-мерчантом", () => {
    expect(resolveSiteOrigin({ NETLIFY_DEV: "true", WFP_TEST_MODE: "false" })).toBe(STAGING_SITE_ORIGIN);
    expect(resolveSiteOrigin({ NETLIFY_DEV: "true", WFP_TEST_MODE: "true" })).toBe(STAGING_SITE_ORIGIN);
  });

  it("NETLIFY_DEV враховується лише як \"true\"", () => {
    expect(isNetlifyDev({ NETLIFY_DEV: "true" })).toBe(true);
    for (const NETLIFY_DEV of [undefined, "", "false", "1"]) expect(isNetlifyDev({ NETLIFY_DEV })).toBe(false);
  });
});

import { afterEach, describe, it, expect } from "vitest";
import { getCorsHeaders, parseAllowedOrigins, resolveAllowOrigin } from "./cors.js";

const allowed = parseAllowedOrigins(
  "https://shop-staging.webflow.io/; https://www.example-shop.com/, https://example-shop.com"
);

describe("parseAllowedOrigins", () => {
  it("розбирає список через ; або , і прибирає кінцевий слеш", () => {
    expect(allowed).toEqual([
      "https://shop-staging.webflow.io",
      "https://www.example-shop.com",
      "https://example-shop.com",
    ]);
  });

  it("порожнє значення дає порожній список", () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
  });
});

describe("resolveAllowOrigin", () => {
  it("повертає origin запиту, якщо він у списку", () => {
    expect(resolveAllowOrigin("https://www.example-shop.com", allowed)).toBe("https://www.example-shop.com");
    expect(resolveAllowOrigin("https://shop-staging.webflow.io", allowed)).toBe("https://shop-staging.webflow.io");
  });

  it("чужий origin не отримує дозволу", () => {
    expect(resolveAllowOrigin("https://evil.example", allowed)).toBe("https://shop-staging.webflow.io");
  });

  it("порожній список дозволяє всім (локальна розробка)", () => {
    expect(resolveAllowOrigin("https://anything.example", [])).toBe("*");
  });
});

describe("getCorsHeaders", () => {
  const original = process.env.CORS_ALLOWED_ORIGIN;
  afterEach(() => {
    if (original === undefined) delete process.env.CORS_ALLOWED_ORIGIN;
    else process.env.CORS_ALLOWED_ORIGIN = original;
  });

  it("один домен у env — як і раніше, повертається він", () => {
    process.env.CORS_ALLOWED_ORIGIN = "https://rae-otsedesign.webflow.io";
    const headers = getCorsHeaders({ headers: { origin: "https://rae-otsedesign.webflow.io" } });
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://rae-otsedesign.webflow.io");
    expect(headers["Access-Control-Allow-Methods"]).toBe("POST, OPTIONS");
  });

  it("env порожній — *", () => {
    delete process.env.CORS_ALLOWED_ORIGIN;
    expect(getCorsHeaders({ headers: {} })["Access-Control-Allow-Origin"]).toBe("*");
  });

  it("anyOrigin ігнорує env (колбек WFP)", () => {
    process.env.CORS_ALLOWED_ORIGIN = "https://rae-otsedesign.webflow.io";
    expect(getCorsHeaders({}, { anyOrigin: true })["Access-Control-Allow-Origin"]).toBe("*");
  });
});

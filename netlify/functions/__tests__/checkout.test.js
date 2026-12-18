// Наскрізні тести checkout: валюта (UAH проходить до WFP, USD зі старого app.js → 400) і returnUrl.
// Сховище замовлень і fetch до WFP підмінені — реальних запитів немає.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../utils/order-store.js", () => ({
  saveOrderWithUniqueReference: vi.fn(async () => "RAE_12345678"),
}));

import { handler } from "../checkout.js";
import { WFP_SANDBOX } from "../utils/wfp-config.js";
import { verifyReturnParam } from "../utils/wfp-return-token.js";
import { saveOrderWithUniqueReference } from "../utils/order-store.js";

const checkoutEvent = (currency, extra = {}) => ({
  httpMethod: "POST",
  headers: {},
  body: JSON.stringify({
    provider: "wayforpay",
    wfp: {
      orderDate: 1700000000,
      amount: "163800.00",
      currency,
      productName: ["Aria, Oak, Black, 45x60 CM"],
      productPrice: ["81900.00"],
      productCount: ["2"],
      ...extra,
    },
  }),
});

let fetchMock;

beforeEach(() => {
  vi.stubEnv("WFP_TEST_MODE", "true");
  fetchMock = vi.fn(async () => ({ status: 200, json: async () => ({ url: "https://secure.wayforpay.com/page" }) }));
  vi.stubGlobal("fetch", fetchMock);
  for (const level of ["warn", "error"]) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  saveOrderWithUniqueReference.mockClear();
});

describe("checkout: валюта", () => {
  it("UAH → 200, у WFP іде та сама сума в UAH", async () => {
    const response = await handler(checkoutEvent("UAH"));
    expect(response.statusCode).toBe(200);
    const sent = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(sent.get("currency")).toBe("UAH");
    expect(sent.get("amount")).toBe("163800.00");
  });

  it("USD → 400 до запису замовлення й запиту до WFP", async () => {
    const response = await handler(checkoutEvent("USD"));
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).details).toContain("currency must be one of: UAH");
    expect(saveOrderWithUniqueReference).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("checkout: returnUrl з підписаним номером", () => {
  const RETURN_URL = "https://rae-shop.netlify.app/.netlify/functions/wfp-return";
  const expectSigned = (returnUrl, orderReference) => {
    const url = new URL(returnUrl);
    const { pathname: basePath, origin } = new URL(RETURN_URL);
    expect([url.origin, url.search]).toEqual([origin, ""]); // токен у шляху, query порожній
    expect(url.pathname.startsWith(`${basePath}/`)).toBe(true);
    expect(verifyReturnParam(url.pathname.split("/").pop(), WFP_SANDBOX.secretKey)).toEqual({ state: "valid", orderReference });
  };

  beforeEach(() => vi.stubEnv("WFP_RETURN_URL", RETURN_URL));

  it("offline: той самий номер, що й orderReference; клієнтський returnUrl ігнорується", async () => {
    await handler(checkoutEvent("UAH", { returnUrl: "https://evil.example/" }));
    const sent = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expectSigned(sent.get("returnUrl"), sent.get("orderReference"));
  });

  it("form (WFP недосяжний): те саме", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const { mode, wfp } = JSON.parse((await handler(checkoutEvent("UAH"))).body);
    expect(mode).toBe("form");
    expectSigned(wfp.fields.returnUrl, wfp.fields.orderReference);
  });

  it("сховище недоступне → токен для запасного номера", async () => {
    saveOrderWithUniqueReference.mockRejectedValueOnce(new Error("blobs down"));
    await handler(checkoutEvent("UAH"));
    const sent = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(sent.get("orderReference")).not.toBe("RAE_12345678");
    expectSigned(sent.get("returnUrl"), sent.get("orderReference"));
  });

  it("без WFP_RETURN_URL поля немає в обох гілках", async () => {
    vi.stubEnv("WFP_RETURN_URL", "");
    await handler(checkoutEvent("UAH"));
    expect(new URLSearchParams(fetchMock.mock.calls[0][1].body).has("returnUrl")).toBe(false);
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const { wfp } = JSON.parse((await handler(checkoutEvent("UAH"))).body);
    expect(wfp.fields).not.toHaveProperty("returnUrl");
  });
});

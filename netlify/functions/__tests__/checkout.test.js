// Наскрізний тест валюти в checkout: UAH проходить до WFP, USD (старий app.js з кешу) → 400.
// Сховище замовлень і fetch до WFP підмінені — реальних запитів немає.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../utils/order-store.js", () => ({
  saveOrderWithUniqueReference: vi.fn(async () => "RAE_12345678"),
}));

import { handler } from "../checkout.js";
import { saveOrderWithUniqueReference } from "../utils/order-store.js";

const checkoutEvent = (currency) => ({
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

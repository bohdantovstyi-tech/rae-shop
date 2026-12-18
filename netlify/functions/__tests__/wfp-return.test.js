// Наскрізні тести returnUrl-перехідника: handler з підписаним sandbox-секретом тілом.
// Лежить у __tests__/, бо кожен файл у корені netlify/functions/ Netlify вважає функцією.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "../wfp-return.js";
import { WFP_SANDBOX } from "../utils/wfp-config.js";
import { buildCallbackBaseString, hmacMd5Hex } from "../utils/wfp-signature.js";

const SECRET = WFP_SANDBOX.secretKey;
const STAGING = "https://rae-otsedesign.webflow.io";
const PRODUCTION = "https://www.raebytovstyi.com";
const THANK_YOU = `${STAGING}/thank-you`; // за замовчуванням тести йдуть у тестовому режимі

const returnData = (overrides = {}) => ({
  merchantAccount: WFP_SANDBOX.merchantAccount,
  orderReference: "RAE_12345678",
  amount: "200.00",
  currency: "UAH",
  authCode: "541963",
  cardPan: "41****8217",
  transactionStatus: "Approved",
  reason: "Ok",
  reasonCode: "1100",
  email: "buyer@example.com",
  phone: "380501234567",
  ...overrides,
});
const sign = (data) => ({ ...data, merchantSignature: hmacMd5Hex(buildCallbackBaseString(data), SECRET) });

// WFP повертає покупця формою: application/x-www-form-urlencoded
const formEvent = (data) => ({
  httpMethod: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
});

let spies;
const logsText = () =>
  spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "))
    .join("\n");

beforeEach(() => {
  vi.stubEnv("WFP_TEST_MODE", "true");
  vi.stubEnv("WFP_TEST_SECRET_KEY", "");
  vi.stubEnv("WFP_MERCHANT_ACCOUNT", "");
  vi.stubEnv("NETLIFY_DEV", "");
  spies = ["log", "warn", "error"].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("wfp-return handler", () => {
  it("підписаний Approved (form) → 303 на thank-you з order і status=approved", async () => {
    const response = await handler(formEvent(sign(returnData())));
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(`${THANK_YOU}?order=RAE_12345678&status=approved`);
    expect(response.headers["Cache-Control"]).toBe("no-store");
  });

  it("підписаний Approved у JSON теж приймається", async () => {
    const response = await handler({
      httpMethod: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sign(returnData({ amount: 200 }))),
    });
    expect(response.headers.Location).toBe(`${THANK_YOU}?order=RAE_12345678&status=approved`);
  });

  it("підписаний InProcessing → status=pending", async () => {
    const response = await handler(formEvent(sign(returnData({ transactionStatus: "InProcessing", authCode: "" }))));
    expect(response.headers.Location).toBe(`${THANK_YOU}?order=RAE_12345678&status=pending`);
  });

  it("підписаний Declined → 200 і сторінка відмови з посиланням на сайт, без console.error", async () => {
    const data = sign(returnData({ transactionStatus: "Declined", authCode: "", reasonCode: "1101" }));
    const response = await handler(formEvent(data));
    expect(response.statusCode).toBe(200);
    expect(response.headers.Location).toBeUndefined();
    expect(response.headers).toMatchObject({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    expect(response.body).toContain("Оплата не пройшла");
    expect(response.body).toContain(`href="${STAGING}/"`);
    for (const leaked of ["RAE_12345678", "buyer", "8217"]) expect(response.body).not.toContain(leaked);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("підроблений підпис Approved → нейтральне thank-you без order і status (fail-soft)", async () => {
    const response = await handler(formEvent({ ...returnData(), merchantSignature: "f".repeat(32) }));
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(THANK_YOU);
    expect(logsText()).toContain('"isSignatureValid":false');
  });

  it("відсутній підпис або непередбачений формат полів → thank-you без параметрів, invalidFields у лозі", async () => {
    const noSignature = await handler(formEvent(returnData()));
    expect(noSignature.headers.Location).toBe(THANK_YOU);
    const otherFormat = await handler(formEvent(sign(returnData({ currency: "USD" }))));
    expect(otherFormat.headers.Location).toBe(THANK_YOU);
    expect(logsText()).toContain("invalidFields");
    expect(logsText()).toContain("currency");
  });

  it("підроблений Declined → не на failed", async () => {
    const response = await handler(formEvent({ ...returnData({ transactionStatus: "Declined" }), merchantSignature: "x" }));
    expect(response.headers.Location).toBe(THANK_YOU);
  });

  it("поле-об'єкт, що не приводиться до рядка → 303 thank-you без параметрів, не 500", async () => {
    const response = await handler({
      httpMethod: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...returnData(), amount: { toString: 1, valueOf: 1 } }),
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(THANK_YOU);
  });

  it("orderReference масивом не проходить як рядок, навіть з «правильним» підписом", async () => {
    const data = sign(returnData()); // підпис над рядком "RAE_12345678"
    const response = await handler({
      httpMethod: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...data, orderReference: ["RAE_12345678"] }),
    });
    expect(response.headers.Location).toBe(THANK_YOU);
    expect(logsText()).toContain("orderReference");
  });

  it("непередбачений виняток → нейтральне thank-you, у лозі лише тип помилки", async () => {
    const event = { httpMethod: "POST", headers: {} };
    Object.defineProperty(event, "body", { get() { throw new TypeError("secret body detail"); } });
    const response = await handler(event);
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(THANK_YOU);
    expect(response.headers["Cache-Control"]).toBe("no-store");
    expect(logsText()).toContain("TypeError");
    expect(logsText()).not.toContain("secret body detail");
  });

  it("порожнє/сміттєве тіло → thank-you без параметрів", async () => {
    const response = await handler({ httpMethod: "POST", headers: {}, body: "garbage" });
    expect(response.headers.Location).toBe(THANK_YOU);
  });

  it("GET (оновлення сторінки) → thank-you без параметрів", async () => {
    const response = await handler({ httpMethod: "GET", headers: {}, queryStringParameters: { order: "RAE_1" } });
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(THANK_YOU);
  });

  it("у URL немає email, телефону, картки, суми", async () => {
    const response = await handler(formEvent(sign(returnData())));
    const location = response.headers.Location;
    for (const leaked of ["buyer", "380501234567", "8217", "200", "541963"]) expect(location).not.toContain(leaked);
  });

  it("підпис і сирі поля не потрапляють у лог", async () => {
    const data = sign(returnData());
    await handler(formEvent(data));
    await handler(formEvent({ ...returnData(), merchantSignature: "f".repeat(32) }));
    const logs = logsText();
    expect(logs).not.toContain(data.merchantSignature);
    expect(logs).not.toContain("f".repeat(32));
    expect(logs).not.toContain("buyer@example.com");
    expect(logs).not.toContain("41****8217");
    expect(logs).toContain("RAE_12345678");
  });

  it("live без секрету → нейтральне thank-you, console.error", async () => {
    vi.stubEnv("WFP_TEST_MODE", "false");
    vi.stubEnv("WFP_SECRET_KEY", "");
    vi.stubEnv("WFP_MERCHANT_ACCOUNT", WFP_SANDBOX.merchantAccount);
    const response = await handler(formEvent(sign(returnData())));
    expect(response.headers.Location).toBe(`${PRODUCTION}/thank-you`);
    expect(logsText()).toContain("WFP_SECRET_KEY");
  });
});

// Увесь потік для трьох режимів: корінь адреси залежить лише від env
describe.each([
  ["live", { WFP_TEST_MODE: "false" }, PRODUCTION],
  ["test mode", { WFP_TEST_MODE: "true" }, STAGING],
  ["netlify dev з live-мерчантом", { WFP_TEST_MODE: "false", NETLIFY_DEV: "true" }, STAGING],
])("корінь адреси: %s", (_, env, origin) => {
  beforeEach(() => {
    vi.stubEnv("WFP_SECRET_KEY", SECRET);
    vi.stubEnv("WFP_MERCHANT_ACCOUNT", WFP_SANDBOX.merchantAccount);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  });

  it("Approved і Pending → «Дякуємо» зі статусом", async () => {
    const approved = await handler(formEvent(sign(returnData())));
    expect(approved.headers.Location).toBe(`${origin}/thank-you?order=RAE_12345678&status=approved`);
    const pending = await handler(formEvent(sign(returnData({ transactionStatus: "Pending" }))));
    expect(pending.headers.Location).toBe(`${origin}/thank-you?order=RAE_12345678&status=pending`);
  });

  it("Declined → сторінка відмови з посиланням на корінь", async () => {
    const response = await handler(formEvent(sign(returnData({ transactionStatus: "Declined" }))));
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(`href="${origin}/"`);
  });

  it("невалідний підпис і GET → «Дякуємо» без параметрів", async () => {
    const forged = await handler(formEvent({ ...returnData(), merchantSignature: "f".repeat(32) }));
    expect(forged.headers.Location).toBe(`${origin}/thank-you`);
    const get = await handler({ httpMethod: "GET", headers: {} });
    expect(get.headers.Location).toBe(`${origin}/thank-you`);
  });

  it("підроблені Host / X-Forwarded-Host / rawUrl ні на що не впливають", async () => {
    const spoof = (event) => ({
      ...event,
      headers: { ...event.headers, host: "evil.example", Host: "evil.example", "x-forwarded-host": "evil.example" },
      rawUrl: "https://evil.example/.netlify/functions/wfp-return",
    });
    const approved = await handler(spoof(formEvent(sign(returnData()))));
    expect(approved.headers.Location).toBe(`${origin}/thank-you?order=RAE_12345678&status=approved`);
    const declined = await handler(spoof(formEvent(sign(returnData({ transactionStatus: "Declined" })))));
    expect(declined.body).toContain(`href="${origin}/"`);
    expect(declined.body).not.toContain("evil.example");
  });
});

// Наскрізні тести returnUrl-перехідника: handler з підписаним sandbox-секретом тілом.
// Лежить у __tests__/, бо кожен файл у корені netlify/functions/ Netlify вважає функцією.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handler } from "../wfp-return.js";
import { WFP_SANDBOX } from "../utils/wfp-config.js";
import { createReturnParam } from "../utils/wfp-return-token.js";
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
let fetchMock;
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
  // Реальних запитів немає: тест, що не очікує CHECK_STATUS, не повинен торкатися fetch
  fetchMock = vi.fn(async () => { throw new TypeError("unexpected fetch"); });
  vi.stubGlobal("fetch", fetchMock);
  spies = ["log", "warn", "error"].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

  it("підписаний Declined → 303 на головну без параметрів і без тексту", async () => {
    const data = sign(returnData({ transactionStatus: "Declined", authCode: "", reasonCode: "1101" }));
    const response = await handler(formEvent(data));
    expect(response.statusCode).toBe(303);
    expect(response.headers).toMatchObject({
      Location: `${STAGING}/`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    expect(response.body).toBe("");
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

// Реальний випадок 2026-12-18: у POST від WFP немає полів транзакції
describe("CHECK_STATUS за підписаним номером", () => {
  const REFERENCE = "RAE_12345678";
  const PARAM = createReturnParam(REFERENCE, SECRET);
  const emptyPost = (r = PARAM) => ({
    httpMethod: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "",
    queryStringParameters: r === undefined ? {} : { r },
  });
  const getEvent = (r = PARAM) => ({ httpMethod: "GET", headers: {}, path: `/.netlify/functions/wfp-return/${r}`, queryStringParameters: {} });
  const answer = (data) => fetchMock.mockImplementation(async () => ({ status: 200, json: async () => data }));
  const lastLog = () => console.log.mock.calls.at(-1)[1];

  it("підписаний збій запиту в тілі (1112 Duplicate order ID) — не відмова: питаємо WFP, без токена — unknown", async () => {
    const body = sign(returnData({ transactionStatus: "Declined", reasonCode: "1112" }));
    answer(sign(returnData({ amount: 1, reasonCode: 1100 })));
    const withToken = await handler({ ...formEvent(body), queryStringParameters: { r: PARAM } });
    expect(withToken.headers.Location).toBe(`${THANK_YOU}?order=${REFERENCE}&status=approved`);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const withoutToken = await handler(formEvent(body));
    expect(withoutToken.headers.Location).toBe(THANK_YOU);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["порожній POST", emptyPost],
    ["GET", getEvent],
  ])("%s: Approved → approved, Declined → головна; повторне відкриття дає те саме", async (_, makeEvent) => {
    answer(sign(returnData({ amount: 1, reasonCode: 1100 })));
    for (let i = 0; i < 2; i++) {
      const response = await handler(makeEvent());
      expect(response.statusCode).toBe(303);
      expect(response.headers.Location).toBe(`${THANK_YOU}?order=${REFERENCE}&status=approved`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lastLog()).toMatchObject({ statusSource: "check-status", tokenState: "valid", orderReference: REFERENCE });

    answer(sign(returnData({ transactionStatus: "Declined", reasonCode: 1101 })));
    expect((await handler(makeEvent())).headers.Location).toBe(`${STAGING}/`);
  });

  it("Pending → одна повторна спроба, далі pending", async () => {
    vi.useFakeTimers();
    answer(sign(returnData({ transactionStatus: "Pending", reasonCode: 1134 })));
    const promise = handler(emptyPost());
    await vi.advanceTimersByTimeAsync(1000);
    expect((await promise).headers.Location).toBe(`${THANK_YOU}?order=${REFERENCE}&status=pending`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("валідно підписане тіло → без запиту, навіть з токеном", async () => {
    const response = await handler({ ...formEvent(sign(returnData())), queryStringParameters: { r: PARAM } });
    expect(response.headers.Location).toBe(`${THANK_YOU}?order=${REFERENCE}&status=approved`);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ statusSource: "body" });
  });

  it("без токена, з підробленим, чужим чи з іншого режиму → unknown, fetch не викликається", async () => {
    const token = PARAM.split(".")[1];
    const params = [undefined, "", REFERENCE, `${REFERENCE}.${"A".repeat(43)}`, `RAE_87654321.${token}`, createReturnParam(REFERENCE, "live-key")];
    for (const r of params) {
      for (const httpMethod of ["POST", "GET"]) {
        const response = await handler({ httpMethod, headers: {}, body: "", queryStringParameters: { r } });
        expect(response.headers.Location).toBe(THANK_YOU);
        const path = `/.netlify/functions/wfp-return/${r ?? ""}`;
        const fromPath = await handler({ httpMethod, headers: {}, body: "", path, queryStringParameters: {} });
        expect(fromPath.headers.Location).toBe(THANK_YOU);
      }
    }
    await handler({ httpMethod: "GET", headers: {}, path: "/.netlify/functions/wfp-return", queryStringParameters: null });
    await handler({ ...getEvent(), httpMethod: "HEAD" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["невалідний підпис", { ...sign(returnData()), merchantSignature: "f".repeat(32) }, "invalid-signature"],
    ["інший orderReference", sign(returnData({ orderReference: "RAE_87654321" })), "order-mismatch"],
    ["чужий merchantAccount", sign(returnData({ merchantAccount: "other" })), "invalid-signature"],
    ["замовлення не знайдено", sign(returnData({ transactionStatus: "Declined", reasonCode: "1127" })), "wfp-error"],
  ])("відповідь WFP: %s → unknown", async (_, data, error) => {
    answer(data);
    const response = await handler(emptyPost());
    expect(response.headers.Location).toBe(THANK_YOU);
    expect(lastLog()).toMatchObject({ statusSource: "none", outcome: "unknown", checkStatus: { error } });
  });

  it.each([
    ["500", async () => ({ status: 500 }), "http"],
    ["таймаут", async () => { throw new DOMException("t", "TimeoutError"); }, "timeout"],
    ["мережа", async () => { throw new TypeError("fetch failed"); }, "network"],
  ])("збій WFP: %s → unknown після двох спроб", async (_, implementation, error) => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(implementation);
    const promise = handler(emptyPost());
    await vi.advanceTimersByTimeAsync(1000);
    expect((await promise).headers.Location).toBe(THANK_YOU);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lastLog().checkStatus).toMatchObject({ error, attempts: 2 });
  });

  it("у логах немає токена, підписів і персональних даних", async () => {
    const data = sign(returnData());
    answer(data);
    await handler(emptyPost());
    // form-urlencoded, де весь JSON — назва ключа, і поля з даними не на своєму місці
    const forged = { ...returnData({ orderReference: "buyer@example.com", transactionStatus: "380501234567" }), merchantSignature: "f".repeat(32) };
    const body = `${encodeURIComponent(JSON.stringify(forged))}&x=1`;
    await handler({ ...formEvent({}), body, queryStringParameters: { r: PARAM } });
    await handler({ ...formEvent(forged), queryStringParameters: { r: `${PARAM}x` } });

    const logs = logsText();
    const requestSignature = JSON.parse(fetchMock.mock.calls[0][1].body).merchantSignature;
    for (const secret of [PARAM, PARAM.split(".")[1], data.merchantSignature, requestSignature, "f".repeat(32), "buyer", "380501234567", "8217", "541963", SECRET]) {
      expect(logs).not.toContain(secret);
    }
    expect(logs).toContain("<non-standard key, ");
    expect(logs).toContain('"queryKeys":["r"]');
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

  it("Declined → головна", async () => {
    const response = await handler(formEvent(sign(returnData({ transactionStatus: "Declined" }))));
    expect(response.statusCode).toBe(303);
    expect(response.headers.Location).toBe(`${origin}/`);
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
    expect(declined.headers.Location).toBe(`${origin}/`);
  });
});

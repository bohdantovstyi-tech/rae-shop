// Тести колбеку WFP і checkout разом: підписи не в логах, ACK не працює як «оракул»
// підпису, fallback-форма checkout не дає підробити колбек.
// Лежить у __tests__/, бо кожен файл у корені netlify/functions/ Netlify вважає функцією.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Сховище замовлень — у пам'яті (Map), решта логіки order-store справжня
const orders = new Map();
vi.mock("../utils/order-store.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getOrder: vi.fn(async (_event, orderReference) => orders.get(String(orderReference)) ?? null),
    markEmailSent: vi.fn(async (_event, orderReference) => {
      orders.set(String(orderReference), { status: "sent", sentAt: Date.now() });
    }),
    saveOrderWithUniqueReference: vi.fn(async (_event, wfp, generateReference) => {
      const orderReference = generateReference();
      orders.set(orderReference, actual.buildOrderRecord({ ...wfp, orderReference }));
      return orderReference;
    }),
  };
});
vi.mock("../utils/brevo.js", async (importOriginal) => ({
  ...(await importOriginal()), // вимикач ORDER_EMAIL_ENABLED — справжній
  sendOrderConfirmationEmail: vi.fn(async () => ({ messageId: "m1" })),
}));

import { handler } from "../wfp-callback.js";
import { handler as checkoutHandler } from "../checkout.js";
import { sendOrderConfirmationEmail } from "../utils/brevo.js";
import { getOrder, markEmailSent } from "../utils/order-store.js";
import { WFP_SANDBOX } from "../utils/wfp-config.js";
import { buildAckBaseString, buildCallbackBaseString, hmacMd5Hex } from "../utils/wfp-signature.js";

const SECRET = WFP_SANDBOX.secretKey;
const ORDER_REF = "RAE_12345678";

const pendingOrder = (overrides = {}) => ({
  status: "pending",
  productName: ["Aria, Oak, Black, 45x60 CM"],
  productCount: ["2"],
  productPrice: ["100.00"],
  amount: "200.00",
  currency: "UAH",
  createdAt: Date.now(),
  ...overrides,
});

// Як у прикладі з документації WFP: amount — число, reasonCode — рядок
const callbackData = (overrides = {}) => ({
  merchantAccount: WFP_SANDBOX.merchantAccount,
  orderReference: ORDER_REF,
  amount: 200,
  currency: "UAH",
  authCode: "541963",
  cardPan: "41****8217",
  transactionStatus: "Approved",
  reason: "Ok",
  reasonCode: "1100",
  email: "buyer@example.com",
  ...overrides,
});

const signCallback = (data) => ({ ...data, merchantSignature: hmacMd5Hex(buildCallbackBaseString(data), SECRET) });

const postEvent = (data, headers = {}) => ({
  httpMethod: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(data),
});

// Усе, що пішло в console.* під час тесту, одним рядком
function capturedLogs(spies) {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "))
    .join("\n");
}

let spies;

beforeEach(() => {
  orders.clear();
  vi.stubEnv("WFP_TEST_MODE", "true");
  vi.stubEnv("ORDER_EMAIL_ENABLED", "true");
  vi.stubEnv("WFP_TEST_SECRET_KEY", "");
  vi.stubEnv("WFP_MERCHANT_ACCOUNT", "");
  vi.stubEnv("WFP_MERCHANT_DOMAIN", "");
  vi.stubEnv("WFP_SERVICE_URL", "https://example.test/.netlify/functions/wfp-callback");
  spies = ["log", "warn", "error", "info", "debug"].map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  vi.mocked(sendOrderConfirmationEmail).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("wfp-callback: логи", () => {
  it("підроблений підпис: ACK є, листа немає, обчислений і отриманий підписи не в логах", async () => {
    orders.set(ORDER_REF, pendingOrder());
    const data = { ...callbackData(), merchantSignature: "f".repeat(32) };
    const expectedSig = hmacMd5Hex(buildCallbackBaseString(data), SECRET);

    const res = await handler(postEvent(data));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ orderReference: ORDER_REF, status: "accept" });
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();

    const logs = capturedLogs(spies);
    expect(logs).toContain("WFP callback signature mismatch");
    expect(logs).toContain(ORDER_REF);
    expect(logs).not.toContain(expectedSig);
    expect(logs).not.toContain("f".repeat(32));
    expect(logs).not.toContain(SECRET);
  });

  it("DEBUG_WFP_CALLBACK=1 не пише підпис у сирий лог тіла", async () => {
    vi.stubEnv("DEBUG_WFP_CALLBACK", "1");
    vi.resetModules();
    const { handler: debugHandler } = await import("../wfp-callback.js");
    const data = signCallback(callbackData());

    const res = await debugHandler(postEvent(data));

    expect(res.statusCode).toBe(200);
    const logs = capturedLogs(spies);
    expect(logs).toContain("WFP callback raw (safe)");
    expect(logs).not.toContain(data.merchantSignature);
    expect(logs).not.toContain(SECRET);
  });

  it("довгі orderReference/transactionStatus у лозі mismatch обрізано", async () => {
    const long = "A".repeat(500);
    await handler(postEvent({ ...callbackData(), orderReference: long, transactionStatus: long }));
    const logs = capturedLogs(spies);
    expect(logs).toContain("WFP callback signature mismatch");
    expect(logs).not.toContain("A".repeat(65));
  });
});

describe("wfp-callback: справжній колбек", () => {
  it("валідний Approved для pending-замовлення → один лист, підписаний ACK", async () => {
    orders.set(ORDER_REF, pendingOrder());
    const data = signCallback(callbackData());

    const res = await handler(postEvent(data));
    const ack = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(ack.signature).toBe(hmacMd5Hex(buildAckBaseString(ORDER_REF, "accept", ack.time), SECRET));
    expect(sendOrderConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(orders.get(ORDER_REF).status).toBe("sent");

    // Повторний колбек WFP — листа вдруге немає
    await handler(postEvent(data));
    expect(sendOrderConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(capturedLogs(spies)).not.toContain(data.merchantSignature);
  });

  it("form-urlencoded з amount \"200.00\" і числовим reasonCode теж проходить", async () => {
    orders.set(ORDER_REF, pendingOrder());
    const data = signCallback(callbackData({ amount: "200.00", reasonCode: 1100 }));
    const body = new URLSearchParams(Object.entries(data).map(([k, v]) => [k, String(v)])).toString();

    await handler({ httpMethod: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    expect(sendOrderConfirmationEmail).toHaveBeenCalledTimes(1);
  });

  it("Declined з порожніми authCode/cardPan: підпис валідний, ACK підписаний, листа немає", async () => {
    orders.set(ORDER_REF, pendingOrder());
    const data = signCallback(callbackData({ transactionStatus: "Declined", reasonCode: "1101", authCode: "", cardPan: "" }));

    const ack = JSON.parse((await handler(postEvent(data))).body);
    expect(ack.signature).toBe(hmacMd5Hex(buildAckBaseString(ORDER_REF, "accept", ack.time), SECRET));
    expect(capturedLogs(spies)).toContain("WFP payment failed");
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
  });

  it("валідний підпис, але замовлення немає в сховищі → листа немає, ACK є", async () => {
    const res = await handler(postEvent(signCallback(callbackData())));
    expect(res.statusCode).toBe(200);
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
    expect(capturedLogs(spies)).toContain("no pending order in store");
  });

  it("валідний підпис, але сума/валюта не збігаються із записом → листа немає", async () => {
    orders.set(ORDER_REF, pendingOrder({ amount: "999.00" }));
    await handler(postEvent(signCallback(callbackData())));
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
    expect(capturedLogs(spies)).toContain("amount/currency differ");
  });

  it("USD у колбеку не приймається навіть з правильним HMAC і записом у USD → листа немає, ACK є", async () => {
    orders.set(ORDER_REF, pendingOrder({ currency: "USD" }));
    const response = await handler(postEvent(signCallback(callbackData({ currency: "USD" }))));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).status).toBe("accept");
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
  });
});

describe("wfp-callback: вимикач листа ORDER_EMAIL_ENABLED", () => {
  it.each([undefined, "", "false", "1"])("%s → Brevo і сховище не чіпаємо, ACK підписаний, у лозі без помилок", async (value) => {
    vi.stubEnv("ORDER_EMAIL_ENABLED", value);
    vi.mocked(getOrder).mockClear();
    vi.mocked(markEmailSent).mockClear();
    orders.set(ORDER_REF, pendingOrder());

    const response = await handler(postEvent(signCallback(callbackData())));
    const ack = JSON.parse(response.body);
    expect(response.statusCode).toBe(200);
    expect(ack.signature).toBe(hmacMd5Hex(buildAckBaseString(ORDER_REF, "accept", ack.time), SECRET));

    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
    expect(getOrder).not.toHaveBeenCalled();
    expect(markEmailSent).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    const logs = capturedLogs(spies);
    expect(logs).toContain("order email is disabled");
    expect(logs).not.toContain("buyer@example.com");
  });

  it.each(["true", " True "])("%j → лист надсилається", async (value) => {
    vi.stubEnv("ORDER_EMAIL_ENABLED", value);
    orders.set(ORDER_REF, pendingOrder());
    await handler(postEvent(signCallback(callbackData())));
    expect(sendOrderConfirmationEmail).toHaveBeenCalledOnce();
  });
});

describe("wfp-callback: ACK не є оракулом підпису (PoC security, п.1)", () => {
  it("два кроки атаки дають 0 листів", async () => {
    orders.set("RAE_00000001", pendingOrder({ amount: "1.00" }));

    // Крок 1: orderReference, склеєний так, щоб рядок ACK = рядок колбеку
    const step1 = await handler(postEvent({
      orderReference: "x;RAE_00000001;1;UAH;;;Approved;1100",
      merchantSignature: "0".repeat(32),
    }));
    const ack1 = JSON.parse(step1.body);
    expect(step1.statusCode).toBe(200);
    expect(ack1.status).toBe("accept");
    // ACK на невалідне тіло не підписано справжнім HMAC
    const oracleSig = hmacMd5Hex(buildAckBaseString("x;RAE_00000001;1;UAH;;;Approved;1100", "accept", ack1.time), SECRET);
    expect(ack1.signature).not.toBe(oracleSig);

    // Крок 2: колбек, базовий рядок якого буквально збігається з рядком ACK
    const forged = {
      merchantAccount: "x",
      orderReference: "RAE_00000001",
      amount: "1",
      currency: "UAH",
      authCode: "",
      cardPan: "",
      transactionStatus: "Approved",
      reasonCode: `1100;accept;${ack1.time}`,
      email: "victim@example.com",
      productName: ["Будь-який текст атакувальника"],
    };
    // Навіть із «правильним» підписом оракула (якби він витік) — підпис не приймається
    for (const merchantSignature of [ack1.signature, oracleSig]) {
      const res = await handler(postEvent({ ...forged, merchantSignature }));
      expect(res.statusCode).toBe(200);
    }

    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
    expect(orders.get("RAE_00000001").status).toBe("pending");
  });
});

describe("checkout: fallback-форма не дає підробити колбек (PoC security, п.2)", () => {
  const checkoutEvent = (wfp) => ({
    httpMethod: "POST",
    headers: { "content-type": "application/json", origin: "https://rae-otsedesign.webflow.io" },
    body: JSON.stringify({ provider: "wayforpay", wfp }),
  });
  const attackPayload = () => ({
    orderDate: 1700000000,
    amount: "200.00",
    currency: "UAH",
    productName: ["Approved"],
    productCount: ["1"],
    productPrice: ["200.00"],
    orderTimeout: "not-a-number",
  });

  it("WFP явно відмовив (без url) → 502 без підпису, а не форма", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ reason: "Invalid field", reasonCode: 1113 }))));

    const res = await checkoutHandler(checkoutEvent(attackPayload()));

    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("merchantSignature");
    expect(JSON.parse(res.body)).toEqual({ error: "Checkout failed" });
  });

  it("\";\" у productName → 400", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const res = await checkoutHandler(checkoutEvent({ ...attackPayload(), productName: ["Approved;1"] }));
    expect(res.statusCode).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("WFP недосяжний → форма; її підпис не проходить як підпис колбеку (0 листів)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));

    const res = await checkoutHandler(checkoutEvent(attackPayload()));
    expect(res.statusCode).toBe(200);
    const { orderReference, wfp } = JSON.parse(res.body);
    expect(wfp.fields.merchantSignature).toMatch(/^[0-9a-f]{32}$/);
    vi.unstubAllGlobals();

    // Колбек зі зсунутими полями: рядок = рядок Purchase, тобто HMAC збігся б
    const forged = {
      merchantAccount: wfp.fields.merchantAccount,
      orderReference: wfp.fields.merchantDomainName,
      amount: orderReference,
      currency: wfp.fields.orderDate,
      authCode: "200.00",
      cardPan: "UAH",
      transactionStatus: "Approved",
      reasonCode: "1;200.00",
      email: "victim@example.com",
      merchantSignature: wfp.fields.merchantSignature,
    };
    expect(hmacMd5Hex(buildCallbackBaseString(forged), SECRET)).toBe(forged.merchantSignature);

    const cbRes = await handler(postEvent(forged));
    expect(cbRes.statusCode).toBe(200);
    expect(sendOrderConfirmationEmail).not.toHaveBeenCalled();
    expect(orders.get(orderReference).status).toBe("pending");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCheckStatusRequest, CHECK_STATUS_TIMING, checkWfpStatus } from "./wfp-check-status.js";
import { WFP_SANDBOX } from "./wfp-config.js";
import { buildCallbackBaseString, hmacMd5Hex } from "./wfp-signature.js";

const { merchantAccount, secretKey: secret } = WFP_SANDBOX;
const orderReference = "RAE_12345678";
const params = { merchantAccount, orderReference, secret };
const FAST = { totalMs: 400, firstAttemptMs: 60, retryDelayMs: 5, minAttemptMs: 20 };

const signed = (overrides = {}) => {
  const data = {
    merchantAccount,
    orderReference,
    amount: 1,
    currency: "UAH",
    authCode: "541963",
    cardPan: "41****8217",
    transactionStatus: "Approved",
    reasonCode: 1100,
    ...overrides,
  };
  return { ...data, merchantSignature: hmacMd5Hex(buildCallbackBaseString(data), secret) };
};
const ok = (data) => ({ status: 200, json: async () => data });
const check = () => checkWfpStatus(params, FAST);

let fetchMock;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("checkWfpStatus", () => {
  it("запит за докою WFP, валідна відповідь — з першої спроби", async () => {
    fetchMock.mockResolvedValue(ok(signed()));
    expect(await check()).toEqual({ isSignatureValid: true, transactionStatus: "Approved", attempts: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.wayforpay.com/api");
    expect(JSON.parse(init.body)).toEqual({
      transactionType: "CHECK_STATUS",
      merchantAccount,
      orderReference,
      merchantSignature: hmacMd5Hex(`${merchantAccount};${orderReference}`, secret),
      apiVersion: 1,
    });
    expect(JSON.parse(init.body)).toEqual(buildCheckStatusRequest(params));
  });

  it("фінальна відмова не повторюється", async () => {
    fetchMock.mockResolvedValue(ok(signed({ transactionStatus: "Declined", reasonCode: 1101 })));
    expect(await check()).toMatchObject({ transactionStatus: "Declined", attempts: 1 });
  });

  it("проміжний статус → одна повторна спроба, береться новіший", async () => {
    fetchMock.mockResolvedValueOnce(ok(signed({ transactionStatus: "InProcessing" }))).mockResolvedValueOnce(ok(signed()));
    expect(await check()).toMatchObject({ transactionStatus: "Approved", attempts: 2 });
  });

  it("проміжний статус не губиться, якщо друга спроба впала", async () => {
    fetchMock.mockResolvedValueOnce(ok(signed({ transactionStatus: "Pending" }))).mockRejectedValue(new TypeError("x"));
    expect(await check()).toMatchObject({ transactionStatus: "Pending", attempts: 2 });
  });

  it("500 і мережа: щонайбільше дві спроби; 400 — одна", async () => {
    fetchMock.mockResolvedValue({ status: 500 });
    expect(await check()).toEqual({ error: "http", httpStatus: 500, attempts: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await check()).toEqual({ error: "network", attempts: 2 });
    fetchMock.mockResolvedValue({ status: 400 });
    expect(await check()).toEqual({ error: "http", httpStatus: 400, attempts: 1 });
  });

  it("WFP не відповідає → timeout у межах загального бюджету", async () => {
    fetchMock.mockImplementation(
      (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
    );
    const startedAt = Date.now();
    expect(await check()).toEqual({ error: "timeout", attempts: 2 });
    expect(Date.now() - startedAt).toBeLessThan(FAST.totalMs + 150);
    expect(CHECK_STATUS_TIMING.totalMs).toBeLessThanOrEqual(5000);
  });

  it("невалідна відповідь → помилка без статусу й без повтору", async () => {
    const cases = [
      [{ ...signed(), transactionStatus: "Declined" }, "invalid-signature"],
      [{ ...signed(), merchantSignature: undefined }, "invalid-signature"],
      [signed({ merchantAccount: "other" }), "invalid-signature"],
      [signed({ currency: "USD" }), "invalid-signature"],
      [signed({ orderReference: "RAE_87654321" }), "order-mismatch"],
      [signed({ transactionStatus: "Declined", reasonCode: 1127 }), "wfp-error"], // Order not found
      [{ reasonCode: 1113, reason: "Invalid signature" }, "wfp-error"],
      [null, "invalid-signature"],
    ];
    for (const [data, error] of cases) {
      fetchMock.mockClear().mockResolvedValue(ok(data));
      const result = await check();
      expect(result).toMatchObject({ error, attempts: 1 });
      expect(result.transactionStatus).toBeUndefined();
    }
  });

  it("не JSON → invalid-json, без уривка тіла", async () => {
    fetchMock.mockResolvedValue({ status: 200, json: async () => JSON.parse("<html>buyer") });
    expect(await check()).toEqual({ error: "invalid-json", attempts: 1 });
  });
});

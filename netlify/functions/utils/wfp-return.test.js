import { describe, expect, it } from "vitest";
import { WFP_SANDBOX } from "./wfp-config.js";
import { buildCallbackBaseString, hmacMd5Hex } from "./wfp-signature.js";
import {
  buildFallbackHtml,
  buildReturnRedirect,
  parseTargetUrl,
  PENDING_TRANSACTION_STATUSES,
  resolveReturnOutcome,
  RETURN_OUTCOME,
  normalizeReturnData,
  verifyReturnSignature,
} from "./wfp-return.js";

const SECRET = WFP_SANDBOX.secretKey;
const MERCHANT = WFP_SANDBOX.merchantAccount;
const ENV = {
  RAE_THANK_YOU_URL: "https://rae.example/thank-you",
  RAE_PAYMENT_FAILED_URL: "https://rae.example/payment-failed",
};

const returnData = (overrides = {}) => ({
  merchantAccount: MERCHANT,
  orderReference: "RAE_12345678",
  amount: 200,
  currency: "USD",
  authCode: "541963",
  cardPan: "41****8217",
  transactionStatus: "Approved",
  reasonCode: "1100",
  email: "buyer@example.com",
  phone: "380501234567",
  ...overrides,
});
const sign = (data) => ({ ...data, merchantSignature: hmacMd5Hex(buildCallbackBaseString(data), SECRET) });
const verify = (data, options = {}) =>
  verifyReturnSignature(data, { secret: SECRET, merchantAccount: MERCHANT, ...options });

describe("verifyReturnSignature", () => {
  it("валідний підпис (merchantSignature або signature)", () => {
    const signed = sign(returnData());
    expect(verify(signed).isSignatureValid).toBe(true);
    const { merchantSignature, ...rest } = signed;
    expect(verify({ ...rest, signature: merchantSignature }).isSignatureValid).toBe(true);
  });

  it("підроблений, відсутній підпис або змінене поле — невалідний", () => {
    expect(verify({ ...returnData(), merchantSignature: "0".repeat(32) }).isSignatureValid).toBe(false);
    const missing = verify(returnData());
    expect(missing).toMatchObject({ isSignatureValid: false, signaturePresent: false });
    expect(verify({ ...sign(returnData()), transactionStatus: "Declined" }).isSignatureValid).toBe(false);
  });

  it("без секрету — невалідний", () => {
    expect(verify(sign(returnData()), { secret: undefined }).isSignatureValid).toBe(false);
  });

  it("невалідний orderReference — невалідний навіть з правильним HMAC", () => {
    const result = verify(sign(returnData({ orderReference: "x;RAE_12345678" })));
    expect(result.isSignatureValid).toBe(false);
    expect(result.invalidFields).toContain("orderReference");
  });

  it("чужий мерчант — невалідний", () => {
    expect(verify(sign(returnData({ merchantAccount: "other" }))).isSignatureValid).toBe(false);
  });
});

describe("normalizeReturnData", () => {
  it("примітиви → рядки, об'єкти й масиви → \"\"", () => {
    expect(
      normalizeReturnData({ amount: 200, orderReference: ["RAE_12345678"], x: { toString: 1 }, n: null, ok: "a" })
    ).toEqual({ amount: "200", orderReference: "", x: "", n: "", ok: "a" });
    expect(normalizeReturnData(null)).toEqual({});
    expect(normalizeReturnData(["a"])).toEqual({});
  });

  it("verifyReturnSignature не кидає на об'єкті й не приймає масив як orderReference", () => {
    expect(verify({ ...sign(returnData()), amount: { toString: 1, valueOf: 1 } }).isSignatureValid).toBe(false);
    expect(verify({ ...sign(returnData()), orderReference: ["RAE_12345678"] }).isSignatureValid).toBe(false);
  });
});

describe("resolveReturnOutcome", () => {
  const post = (transactionStatus, isSignatureValid = true) =>
    resolveReturnOutcome({ httpMethod: "POST", isSignatureValid, transactionStatus });

  it("Approved з валідним підписом → approved", () => {
    expect(post("Approved")).toBe(RETURN_OUTCOME.APPROVED);
  });

  it("проміжні статуси → pending", () => {
    for (const status of PENDING_TRANSACTION_STATUSES) expect(post(status)).toBe(RETURN_OUTCOME.PENDING);
    expect(PENDING_TRANSACTION_STATUSES).toEqual(
      expect.arrayContaining(["InProcessing", "inProcessing", "Pending", "WaitingAuthComplete"])
    );
  });

  it("Declined, Expired, повернення, сміття → failed", () => {
    for (const status of ["Declined", "Expired", "Refunded", "Voided", "RefundInProcessing", "", "approved"]) {
      expect(post(status)).toBe(RETURN_OUTCOME.FAILED);
    }
  });

  it("невалідний підпис → unknown (fail-soft), для будь-якого статусу", () => {
    for (const status of ["Approved", "Declined", "Pending", "", "garbage"]) {
      expect(post(status, false)).toBe(RETURN_OUTCOME.UNKNOWN);
    }
  });

  it("GET та інші методи → unknown", () => {
    expect(resolveReturnOutcome({ httpMethod: "GET", isSignatureValid: false })).toBe(RETURN_OUTCOME.UNKNOWN);
    expect(resolveReturnOutcome({ httpMethod: "HEAD", isSignatureValid: true, transactionStatus: "Approved" })).toBe(
      RETURN_OUTCOME.UNKNOWN
    );
  });
});

describe("parseTargetUrl", () => {
  it("лише абсолютний https", () => {
    expect(parseTargetUrl("https://rae.example/thank-you")?.href).toBe("https://rae.example/thank-you");
    expect(parseTargetUrl("  https://rae.example/x  ")?.href).toBe("https://rae.example/x");
    for (const bad of [undefined, "", "http://rae.example/x", "javascript:alert(1)", "/thank-you", "not a url"]) {
      expect(parseTargetUrl(bad)).toBeNull();
    }
  });
});

describe("buildReturnRedirect", () => {
  const build = (args) => buildReturnRedirect({ env: ENV, isSignatureValid: true, orderReference: "RAE_12345678", ...args });

  it("approved → thank-you з order і status=approved", () => {
    expect(build({ outcome: RETURN_OUTCOME.APPROVED })).toEqual({
      location: "https://rae.example/thank-you?order=RAE_12345678&status=approved",
    });
  });

  it("pending → thank-you з status=pending", () => {
    expect(build({ outcome: RETURN_OUTCOME.PENDING }).location).toBe(
      "https://rae.example/thank-you?order=RAE_12345678&status=pending"
    );
  });

  it("failed → payment-failed з order, без status", () => {
    expect(build({ outcome: RETURN_OUTCOME.FAILED }).location).toBe(
      "https://rae.example/payment-failed?order=RAE_12345678"
    );
  });

  it("невалідний підпис (unknown) → thank-you без order і status", () => {
    expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false }).location).toBe(
      "https://rae.example/thank-you"
    );
  });

  it("невалідний orderReference → без order (і без ін'єкції параметрів)", () => {
    for (const orderReference of ["RAE_123", "RAE_12345678&status=approved", "", undefined]) {
      expect(build({ outcome: RETURN_OUTCOME.FAILED, orderReference }).location).toBe(
        "https://rae.example/payment-failed"
      );
    }
  });

  it("GET (unknown) → thank-you без параметрів", () => {
    expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false, orderReference: "" }).location).toBe(
      "https://rae.example/thank-you"
    );
  });

  it("наявний query в env-URL зберігається", () => {
    const env = { ...ENV, RAE_THANK_YOU_URL: "https://rae.example/thanks?lang=en" };
    expect(buildReturnRedirect({ outcome: RETURN_OUTCOME.APPROVED, orderReference: "RAE_12345678", isSignatureValid: true, env }).location).toBe(
      "https://rae.example/thanks?lang=en&order=RAE_12345678&status=approved"
    );
  });

  it("змінна не задана або не https → missingVar з назвою", () => {
    expect(buildReturnRedirect({ outcome: RETURN_OUTCOME.APPROVED, env: {} })).toEqual({ missingVar: "RAE_THANK_YOU_URL" });
    expect(buildReturnRedirect({ outcome: RETURN_OUTCOME.UNKNOWN, env: {} })).toEqual({ missingVar: "RAE_THANK_YOU_URL" });
    expect(
      buildReturnRedirect({ outcome: RETURN_OUTCOME.FAILED, env: { ...ENV, RAE_PAYMENT_FAILED_URL: "http://rae.example/f" } })
    ).toEqual({ missingVar: "RAE_PAYMENT_FAILED_URL" });
  });
});

describe("buildFallbackHtml", () => {
  it("український текст за результатом, без посилань", () => {
    expect(buildFallbackHtml(RETURN_OUTCOME.APPROVED)).toContain("Оплату отримано");
    expect(buildFallbackHtml(RETURN_OUTCOME.FAILED)).toContain("Оплата не пройшла");
    expect(buildFallbackHtml("garbage")).toContain("Оплата не пройшла");
    expect(buildFallbackHtml(RETURN_OUTCOME.PENDING)).not.toContain("<a ");
  });
});

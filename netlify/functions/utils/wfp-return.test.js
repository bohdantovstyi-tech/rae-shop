import { describe, expect, it } from "vitest";
import { WFP_SANDBOX } from "./wfp-config.js";
import { WFP_TRANSACTION_STATUSES } from "./wfp-callback-fields.js";
import { buildCallbackBaseString, hmacMd5Hex } from "./wfp-signature.js";
import {
  buildReturnUrl,
  buildThankYouUrl,
  FAILED_TRANSACTION_STATUSES,
  PENDING_TRANSACTION_STATUSES,
  resolveCheckStatusOutcome,
  resolveReturnOutcome,
  RETURN_OUTCOME,
  normalizeReturnData,
  verifyReturnSignature,
} from "./wfp-return.js";

const SECRET = WFP_SANDBOX.secretKey;
const MERCHANT = WFP_SANDBOX.merchantAccount;
const LIVE_ENV = { WFP_TEST_MODE: "false" };
const THANK_YOU = "https://www.raebytovstyi.com/thank-you";

const returnData = (overrides = {}) => ({
  merchantAccount: MERCHANT,
  orderReference: "RAE_12345678",
  amount: 200,
  currency: "UAH",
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

  it("USD — невалідний навіть з правильним HMAC", () => {
    const result = verify(sign(returnData({ currency: "USD" })));
    expect(result).toMatchObject({ isSignatureValid: false, invalidFields: ["currency"] });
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

describe("resolveCheckStatusOutcome", () => {
  it("Approved, проміжні, явна відмова; решта → unknown", () => {
    expect(resolveCheckStatusOutcome("Approved")).toBe(RETURN_OUTCOME.APPROVED);
    for (const status of PENDING_TRANSACTION_STATUSES) {
      expect(resolveCheckStatusOutcome(status)).toBe(RETURN_OUTCOME.PENDING);
    }
    for (const status of FAILED_TRANSACTION_STATUSES) {
      expect(resolveCheckStatusOutcome(status)).toBe(RETURN_OUTCOME.FAILED);
    }
    for (const status of ["", undefined, "approved", "Error"]) {
      expect(resolveCheckStatusOutcome(status)).toBe(RETURN_OUTCOME.UNKNOWN);
    }
  });

  it("кожен статус WFP віднесено до якоїсь групи", () => {
    for (const status of WFP_TRANSACTION_STATUSES) {
      expect(resolveCheckStatusOutcome(status)).not.toBe(RETURN_OUTCOME.UNKNOWN);
    }
  });
});

describe("buildThankYouUrl", () => {
  const build = (args) =>
    buildThankYouUrl({ env: LIVE_ENV, isSignatureValid: true, orderReference: "RAE_12345678", ...args });

  it("approved / pending → order і status", () => {
    expect(build({ outcome: RETURN_OUTCOME.APPROVED })).toBe(`${THANK_YOU}?order=RAE_12345678&status=approved`);
    expect(build({ outcome: RETURN_OUTCOME.PENDING })).toBe(`${THANK_YOU}?order=RAE_12345678&status=pending`);
  });

  it("unknown (невалідний підпис, GET) → без order і status", () => {
    expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false })).toBe(THANK_YOU);
    expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false, orderReference: "" })).toBe(THANK_YOU);
  });

  it("невалідний orderReference → без order (і без ін'єкції параметрів)", () => {
    for (const orderReference of ["RAE_123", "RAE_12345678&status=approved", "", undefined]) {
      expect(build({ outcome: RETURN_OUTCOME.PENDING, orderReference })).toBe(`${THANK_YOU}?status=pending`);
    }
  });

  it("test mode або netlify dev → staging", () => {
    for (const env of [{ WFP_TEST_MODE: "true" }, { NETLIFY_DEV: "true" }]) {
      expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false, env })).toBe(
        "https://rae-otsedesign.webflow.io/thank-you"
      );
    }
  });
});

describe("buildReturnUrl", () => {
  const build = (args) =>
    buildReturnUrl({ env: LIVE_ENV, isSignatureValid: true, orderReference: "RAE_12345678", ...args });

  it("failed → головна без параметрів, корінь за режимом", () => {
    const outcome = RETURN_OUTCOME.FAILED;
    expect(build({ outcome })).toBe("https://www.raebytovstyi.com/");
    expect(build({ outcome, env: { WFP_TEST_MODE: "true" } })).toBe("https://rae-otsedesign.webflow.io/");
    expect(build({ outcome, env: { NETLIFY_DEV: "true" } })).toBe("https://rae-otsedesign.webflow.io/");
  });

  it("решта результатів → «Дякуємо»", () => {
    expect(build({ outcome: RETURN_OUTCOME.APPROVED })).toBe(`${THANK_YOU}?order=RAE_12345678&status=approved`);
    expect(build({ outcome: RETURN_OUTCOME.PENDING })).toBe(`${THANK_YOU}?order=RAE_12345678&status=pending`);
    expect(build({ outcome: RETURN_OUTCOME.UNKNOWN, isSignatureValid: false })).toBe(THANK_YOU);
  });
});

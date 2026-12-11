import { describe, expect, it } from "vitest";
import { truncateForLog, validateCallbackFields, WFP_TRANSACTION_STATUSES } from "./wfp-callback-fields.js";

const MERCHANT = "test_merch_n1";

// Як у прикладі колбеку з документації WFP
const realCallback = (overrides = {}) => ({
  merchantAccount: MERCHANT,
  orderReference: "RAE_12345678",
  amount: 1547.36,
  currency: "USD",
  authCode: "541963",
  cardPan: "41****8217",
  transactionStatus: "Approved",
  reasonCode: "1100",
  ...overrides,
});

const check = (overrides) => validateCallbackFields(realCallback(overrides), { merchantAccount: MERCHANT });

describe("validateCallbackFields", () => {
  it("справжній колбек WFP проходить", () => {
    expect(check()).toEqual([]);
    expect(check({ amount: "200.00", reasonCode: 1100 })).toEqual([]);
    expect(check({ amount: 200 })).toEqual([]);
  });

  it("усі статуси з документації WFP приймаються", () => {
    for (const transactionStatus of WFP_TRANSACTION_STATUSES) {
      expect(check({ transactionStatus })).toEqual([]);
    }
  });

  it("Declined/Expired з порожніми authCode і cardPan приймаються", () => {
    expect(check({ transactionStatus: "Declined", authCode: "", cardPan: "", reasonCode: "1101" })).toEqual([]);
  });

  it("чужий або неналаштований мерчант — невалідний", () => {
    expect(check({ merchantAccount: "x" })).toContain("merchantAccount");
    expect(validateCallbackFields(realCallback(), { merchantAccount: undefined })).toContain("merchantAccount");
  });

  it("orderReference лише RAE_ + 8 цифр", () => {
    for (const orderReference of ["x;RAE_00000001;1;USD;;;Approved;1100", "RAE_1234567", "rae_12345678", "", "www.market.ua"]) {
      expect(check({ orderReference })).toContain("orderReference");
    }
  });

  it("amount — додатне число до 2 знаків", () => {
    for (const amount of ["RAE_12345678", "1;2", "-1", "0", "1.234", "1e3", ""]) {
      expect(check({ amount })).toContain("amount");
    }
  });

  it("currency — лише USD", () => {
    for (const currency of ["UAH", "1700000000", "usd", ""]) {
      expect(check({ currency })).toContain("currency");
    }
  });

  it("невідомий статус і нечисловий reasonCode — невалідні", () => {
    expect(check({ transactionStatus: "Approved;1" })).toContain("transactionStatus");
    expect(check({ reasonCode: "1100;accept;1700000000" })).toContain("reasonCode");
    expect(check({ reasonCode: "1;200.00" })).toContain("reasonCode");
    expect(check({ reasonCode: "" })).toContain("reasonCode");
  });

  it("\";\" або надмірна довжина в authCode/cardPan — невалідні", () => {
    expect(check({ authCode: "1;2" })).toContain("authCode");
    expect(check({ cardPan: "X".repeat(65) })).toContain("cardPan");
  });
});

describe("truncateForLog", () => {
  it("обрізає довгі значення і не чіпає короткі", () => {
    expect(truncateForLog("RAE_12345678")).toBe("RAE_12345678");
    expect(truncateForLog("A".repeat(100))).toBe(`${"A".repeat(64)}…`);
    expect(truncateForLog(undefined)).toBe("");
  });
});

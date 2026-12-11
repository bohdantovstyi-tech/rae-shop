import { describe, it, expect } from "vitest";
import { parseCallbackBody, maskSensitiveFields } from "./parse-callback-body.js";

const payload = { orderReference: "12345678", transactionStatus: "Approved" };
const json = JSON.stringify(payload);

describe("parseCallbackBody", () => {
  it("JSON і text/plain", () => {
    expect(parseCallbackBody({ body: json, headers: { "content-type": "application/json" } })).toEqual(payload);
    expect(parseCallbackBody({ body: json, headers: { "content-type": "text/plain" } })).toEqual(payload);
  });

  it("base64", () => {
    const body = Buffer.from(json).toString("base64");
    expect(parseCallbackBody({ body, isBase64Encoded: true, headers: { "content-type": "application/json" } })).toEqual(payload);
  });

  it("form-urlencoded: звичайні пари", () => {
    const body = "orderReference=12345678&transactionStatus=Approved";
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    expect(parseCallbackBody({ body, headers })).toEqual(payload);
  });

  it("form-urlencoded: JSON як тіло і JSON як єдиний ключ", () => {
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    expect(parseCallbackBody({ body: json, headers })).toEqual(payload);
    expect(parseCallbackBody({ body: encodeURIComponent(json), headers })).toEqual(payload);
  });

  it("без content-type — пробує JSON, далі порожній об'єкт", () => {
    expect(parseCallbackBody({ body: json, headers: {} })).toEqual(payload);
    expect(parseCallbackBody({ body: "garbage", headers: {} })).toEqual({});
  });
});

describe("maskSensitiveFields", () => {
  it("маскує дані картки, не змінюючи оригінал", () => {
    const data = { cardPan: "41****8217", authCode: "541963", orderReference: "1" };
    expect(maskSensitiveFields(data)).toEqual({ cardPan: "<masked>", authCode: "<hidden>", orderReference: "1" });
    expect(data.cardPan).toBe("41****8217");
  });

  it("ховає підписи merchantSignature і signature", () => {
    const data = { merchantSignature: "abc123", signature: "def456", orderReference: "1" };
    expect(maskSensitiveFields(data)).toEqual({
      merchantSignature: "<hidden>",
      signature: "<hidden>",
      orderReference: "1",
    });
  });
});

import { describe, expect, it } from "vitest";
import { describeKeys, describeReturnRequest } from "./wfp-return-diagnostics.js";

const FORM = "application/x-www-form-urlencoded";
const describeBody = (body, contentType = FORM, extra = {}) =>
  describeReturnRequest({ body, headers: { "content-type": contentType }, ...extra });

describe("describeKeys", () => {
  it("звичайні назви полів лишаються", () => {
    expect(describeKeys({ merchantAccount: 1, "products[0].name": 1, r: 1 })).toEqual([
      "merchantAccount",
      "products[0].name",
      "r",
    ]);
  });

  it("ключі, схожі на дані, замінюються довжиною", () => {
    for (const key of ['{"email":"buyer@example.com"}', "buyer@example.com", "380501234567", "p380501234567", "a".repeat(41), "a".repeat(32), ""]) {
      expect(describeKeys({ [key]: 1 })).toEqual([`<non-standard key, ${key.length} chars>`]);
    }
  });

  it("кількість обмежена", () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, 1]));
    expect(describeKeys(many)).toHaveLength(41);
    expect(describeKeys(many).at(-1)).toBe("<+10 more>");
  });
});

describe("describeReturnRequest", () => {
  it("формат без значень", () => {
    expect(describeBody("email=buyer%40example.com&amount=1", FORM, { queryStringParameters: { r: "secret" } })).toEqual({
      contentType: FORM,
      bodyLength: 34,
      isBase64Encoded: false,
      bodyShape: "form-like",
      bodyKeys: ["email", "amount"],
      queryKeys: ["r"],
    });
  });

  it("нерозпізнане тіло: вид за вмістом, query не видається за ключі тіла", () => {
    const query = { queryStringParameters: { r: "x" } };
    expect(describeBody("a=1&b=2", "", query)).toMatchObject({ bodyShape: "form-like", bodyKeys: [] });
    expect(describeBody("--b\r\nContent-Disposition: form-data", "multipart/form-data; boundary=b", query)).toMatchObject({
      bodyShape: "multipart-like",
      bodyKeys: [],
    });
    expect(describeBody("", "", query)).toMatchObject({ bodyShape: "empty", bodyLength: 0, bodyKeys: [] });
  });

  it("base64 і відсутні поля події", () => {
    const body = Buffer.from('{"amount":1}').toString("base64");
    expect(describeBody(body, "application/json", { isBase64Encoded: true })).toMatchObject({
      isBase64Encoded: true,
      bodyShape: "json-like",
      bodyKeys: ["amount"],
    });
    expect(describeReturnRequest({})).toMatchObject({ contentType: "", bodyShape: "empty", queryKeys: [] });
  });

  it("content-type обрізаний", () => {
    expect(describeBody("", "x".repeat(500)).contentType).toHaveLength(100);
  });
});

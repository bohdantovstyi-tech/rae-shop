import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCheckStatusRequest } from "./wfp-check-status.js";
import { WFP_SANDBOX } from "./wfp-config.js";
import { hmacMd5Hex } from "./wfp-signature.js";
import { buildSignedReturnUrl, createReturnParam, readReturnParam, verifyReturnParam } from "./wfp-return-token.js";

const SECRET = WFP_SANDBOX.secretKey;
const REFERENCE = "RAE_12345678";
const RETURN_URL = "https://rae-shop.netlify.app/.netlify/functions/wfp-return";
const rejected = (state) => ({ state, orderReference: "" });

afterEach(() => vi.restoreAllMocks());

describe("токен повернення", () => {
  it("валідний: повертає номер, параметр не потребує екранування", () => {
    const param = createReturnParam(REFERENCE, SECRET);
    expect(param).toMatch(/^RAE_12345678\.[A-Za-z0-9_-]{43}$/);
    expect(encodeURIComponent(param)).toBe(param);
    expect(verifyReturnParam(param, SECRET)).toEqual({ state: "valid", orderReference: REFERENCE });
  });

  it("підроблений, від чужого номера, з іншим секретом (режимом), без секрету → invalid", () => {
    const param = createReturnParam(REFERENCE, SECRET);
    const token = param.split(".")[1];
    expect(verifyReturnParam(`${REFERENCE}.${"A".repeat(43)}`, SECRET)).toEqual(rejected("invalid"));
    expect(verifyReturnParam(`RAE_87654321.${token}`, SECRET)).toEqual(rejected("invalid"));
    expect(verifyReturnParam(param, "live-key")).toEqual(rejected("invalid"));
    expect(verifyReturnParam(param, undefined)).toEqual(rejected("invalid"));
  });

  it("немає параметра → missing, інший формат → malformed", () => {
    for (const param of [undefined, null, ""]) expect(verifyReturnParam(param, SECRET)).toEqual(rejected("missing"));
    const valid = createReturnParam(REFERENCE, SECRET);
    for (const param of [REFERENCE, `${valid}x`, `${valid}\n`, `x${valid}`, `${valid}, ${valid}`, [valid], {}]) {
      expect(verifyReturnParam(param, SECRET)).toEqual(rejected("malformed"));
    }
  });

  it("не збігається з підписами WFP тим самим ключем", () => {
    const token = createReturnParam(REFERENCE, SECRET).split(".")[1];
    const { merchantSignature } = buildCheckStatusRequest({
      merchantAccount: WFP_SANDBOX.merchantAccount,
      orderReference: REFERENCE,
      secret: SECRET,
    });
    expect([merchantSignature, hmacMd5Hex(REFERENCE, SECRET)]).not.toContain(token);
    expect(token).not.toMatch(/^[0-9a-f]{32}$/);
  });

  it("не підписує номер не у форматі магазину й не працює без секрету", () => {
    expect(() => createReturnParam("x;RAE_12345678", SECRET)).toThrow();
    expect(() => createReturnParam(REFERENCE, "")).toThrow();
  });
});

describe("buildSignedReturnUrl", () => {
  const param = createReturnParam(REFERENCE, SECRET);

  it("додає токен у шлях, не в query; наявний query і зайвий слеш не заважають", () => {
    expect(buildSignedReturnUrl(RETURN_URL, REFERENCE, SECRET)).toBe(`${RETURN_URL}/${param}`);
    expect(buildSignedReturnUrl(`${RETURN_URL}/?a=1`, REFERENCE, SECRET)).toBe(`${RETURN_URL}/${param}?a=1`);
  });

  it("readReturnParam читає токен зі шляху, далі зі старого ?r=", () => {
    const path = new URL(buildSignedReturnUrl(RETURN_URL, REFERENCE, SECRET)).pathname;
    expect(readReturnParam({ path })).toBe(param);
    expect(readReturnParam({ path: `${path}/`, queryStringParameters: { r: "other" } })).toBe(param);
    const base = "/.netlify/functions/wfp-return";
    expect(readReturnParam({ path: base, queryStringParameters: { r: param } })).toBe(param);
    for (const event of [undefined, {}, { path: base, queryStringParameters: null }, { path: `${base}/` }]) {
      expect(readReturnParam(event)).toBeUndefined();
    }
  });

  it("порожній env → порожньо; не URL → як є, без винятку", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(buildSignedReturnUrl("", REFERENCE, SECRET)).toBe("");
    expect(buildSignedReturnUrl("not a url", REFERENCE, SECRET)).toBe("not a url");
    expect(console.error).toHaveBeenCalledOnce();
  });
});

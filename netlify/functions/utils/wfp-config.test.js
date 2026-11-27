import { describe, expect, it } from "vitest";
import {
  WFP_SANDBOX,
  findMissingWfpVars,
  isTestMode,
  resolveMerchant,
  resolveWfpConfig,
  resolveWfpSecret,
} from "./wfp-config.js";

const LIVE_ENV = {
  WFP_MERCHANT_ACCOUNT: "rae_prod",
  WFP_MERCHANT_DOMAIN: "rae.example",
  WFP_SECRET_KEY: "live-key",
  WFP_SERVICE_URL: "https://rae.example/.netlify/functions/wfp-callback",
};

describe("isTestMode", () => {
  it("вмикається лише через WFP_TEST_MODE=true", () => {
    expect(isTestMode({ WFP_TEST_MODE: "true", WFP_SECRET_KEY: "live-key" })).toBe(true);
  });

  it("WFP_TEST_MODE=false -> live", () => {
    expect(isTestMode({ WFP_TEST_MODE: "false" })).toBe(false);
  });

  it("на порожньому env -> live, а не пісочниця", () => {
    expect(isTestMode({})).toBe(false);
  });

  it("будь-яке інше значення прапорця -> live", () => {
    expect(isTestMode({ WFP_TEST_MODE: "1" })).toBe(false);
    expect(isTestMode({ WFP_TEST_MODE: "TRUE" })).toBe(false);
    expect(isTestMode({ WFP_TEST_MODE: "" })).toBe(false);
  });
});

describe("resolveWfpSecret", () => {
  const env = { WFP_SECRET_KEY: "live-key", WFP_TEST_SECRET_KEY: "test-key" };

  it("повертає тестовий ключ при WFP_TEST_MODE=true", () => {
    expect(resolveWfpSecret({ ...env, WFP_TEST_MODE: "true" })).toBe("test-key");
  });

  it("повертає live-ключ при WFP_TEST_MODE=false", () => {
    expect(resolveWfpSecret({ ...env, WFP_TEST_MODE: "false" })).toBe("live-key");
  });

  it("без прапорця повертає live-ключ", () => {
    expect(resolveWfpSecret(env)).toBe("live-key");
  });

  it("при WFP_TEST_MODE=true без тестового ключа віддає sandbox-секрет", () => {
    expect(resolveWfpSecret({ WFP_TEST_MODE: "true" })).toBe(WFP_SANDBOX.secretKey);
  });

  it("на порожньому env не підставляє sandbox-секрет", () => {
    expect(resolveWfpSecret({})).toBeUndefined();
  });
});

describe("resolveMerchant", () => {
  it("у live-режимі бере лише env, без дефолтів", () => {
    expect(resolveMerchant({ WFP_SECRET_KEY: "live-key" })).toEqual({
      merchantAccount: undefined,
      merchantDomain: undefined,
    });
  });

  it("на порожньому env не підставляє sandbox-мерчанта", () => {
    expect(resolveMerchant({})).toEqual({
      merchantAccount: undefined,
      merchantDomain: undefined,
    });
  });

  it("при WFP_TEST_MODE=true підставляє sandbox-мерчанта", () => {
    expect(resolveMerchant({ WFP_TEST_MODE: "true" })).toEqual({
      merchantAccount: WFP_SANDBOX.merchantAccount,
      merchantDomain: WFP_SANDBOX.merchantDomain,
    });
  });

  it("env перебиває sandbox-дефолт і в тестовому режимі", () => {
    const env = { WFP_TEST_MODE: "true", WFP_MERCHANT_ACCOUNT: "my_sandbox" };
    expect(resolveMerchant(env).merchantAccount).toBe("my_sandbox");
    expect(resolveMerchant(env).merchantDomain).toBe(WFP_SANDBOX.merchantDomain);
  });
});

describe("findMissingWfpVars", () => {
  it("на порожньому env (live) називає всі обов'язкові змінні", () => {
    expect(findMissingWfpVars({})).toEqual([
      "WFP_MERCHANT_ACCOUNT",
      "WFP_MERCHANT_DOMAIN",
      "WFP_SECRET_KEY",
      "WFP_SERVICE_URL",
    ]);
  });

  it("у live без WFP_SERVICE_URL називає саме його", () => {
    const { WFP_SERVICE_URL, ...env } = LIVE_ENV;
    expect(findMissingWfpVars(env)).toEqual(["WFP_SERVICE_URL"]);
  });

  it("у live називає лише відсутню змінну", () => {
    const { WFP_MERCHANT_DOMAIN, ...env } = LIVE_ENV;
    expect(findMissingWfpVars(env)).toEqual(["WFP_MERCHANT_DOMAIN"]);
  });

  it("порожній рядок вважається відсутньою змінною", () => {
    expect(findMissingWfpVars({ ...LIVE_ENV, WFP_SECRET_KEY: "" })).toEqual(["WFP_SECRET_KEY"]);
  });

  it("у live з повним набором нічого не бракує", () => {
    expect(findMissingWfpVars(LIVE_ENV)).toEqual([]);
  });

  it("при WFP_TEST_MODE=true нічого не бракує навіть на порожньому env", () => {
    expect(findMissingWfpVars({ WFP_TEST_MODE: "true" })).toEqual([]);
  });
});

describe("resolveWfpConfig", () => {
  it("при WFP_TEST_MODE=true без інших змінних віддає робочу sandbox-конфігурацію", () => {
    expect(resolveWfpConfig({ WFP_TEST_MODE: "true" })).toEqual({
      testMode: true,
      merchantAccount: WFP_SANDBOX.merchantAccount,
      merchantDomain: WFP_SANDBOX.merchantDomain,
      secretKey: WFP_SANDBOX.secretKey,
      usingSandboxDefaults: true,
      missingVars: [],
    });
  });

  it("на порожньому env -> live без дефолтів і зі списком відсутніх змінних", () => {
    expect(resolveWfpConfig({})).toEqual({
      testMode: false,
      merchantAccount: undefined,
      merchantDomain: undefined,
      secretKey: undefined,
      usingSandboxDefaults: false,
      missingVars: [
        "WFP_MERCHANT_ACCOUNT",
        "WFP_MERCHANT_DOMAIN",
        "WFP_SECRET_KEY",
        "WFP_SERVICE_URL",
      ],
    });
  });

  it("не піднімає прапорець sandbox-дефолтів, коли тестовий ключ заданий явно", () => {
    const cfg = resolveWfpConfig({ WFP_TEST_MODE: "true", WFP_TEST_SECRET_KEY: "test-key" });
    expect(cfg.usingSandboxDefaults).toBe(false);
    expect(cfg.secretKey).toBe("test-key");
  });

  it("у live-режимі віддає клієнтські значення з env", () => {
    expect(resolveWfpConfig(LIVE_ENV)).toEqual({
      testMode: false,
      merchantAccount: "rae_prod",
      merchantDomain: "rae.example",
      secretKey: "live-key",
      usingSandboxDefaults: false,
      missingVars: [],
    });
  });
});

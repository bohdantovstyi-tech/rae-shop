// Netlify Function: WayForPay Purchase (offline-first — fallback to form POST)
// Важливо: merchantAccount / merchantDomainName / secret приходять лише з бекенду
// (env або sandbox-дефолти з wfp-config.js), ніколи з клієнтського payload!

import { validateWfpPayload } from "./utils/validate-wfp.js";
import { buildPurchaseBaseString, hmacMd5Hex } from "./utils/wfp-signature.js";
import { resolveWfpConfig } from "./utils/wfp-config.js";

export async function handler(event) {
  const allowOrigin = process.env.CORS_ALLOWED_ORIGIN || "*";
  const cors = {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers: cors, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: cors, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const { provider, wfp } = body || {};

    if (provider !== "wayforpay" || !wfp) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: "Bad request: expected { provider:'wayforpay', wfp:{...} }" }),
      };
    }

    // ---- серверні значення мерчанта: env, з fallback на sandbox лише при WFP_TEST_MODE=true.
    // Той самий wfp-config, що й у wfp-callback.js — інакше підписи розійдуться.
    const {
      merchantAccount: MERCHANT_ACCOUNT,
      merchantDomain: MERCHANT_DOMAIN,
      secretKey: SECRET,
      usingSandboxDefaults,
      missingVars,
    } = resolveWfpConfig();

    // Назви змінних — лише в лог; клієнту загальна помилка без деталей конфігурації
    if (missingVars.length > 0) {
      console.error(`[checkout] Missing WFP env vars (live mode): ${missingVars.join(", ")}`);
      return { statusCode: 500, headers: cors, body: JSON.stringify({ error: "Checkout failed" }) };
    }

    // Слід у логах: сюди потрапляємо лише при WFP_TEST_MODE=true без власного
    // тестового ключа. Якщо це видно на проді — там виставлено тестовий режим.
    if (usingSandboxDefaults) {
      console.warn("[checkout] WayForPay sandbox defaults in use (WFP_TEST_MODE=true)");
    }

    // ---- Мінімальна валідація payload (окрім merchant-полів, які ми перезапишемо)
    const required = [
      "orderReference",
      "orderDate",
      "amount",
      "currency",
      "productName",
      "productPrice",
      "productCount",
    ];
    for (const k of required) {
      if (wfp[k] == null) {
        return { statusCode: 400, headers: cors, body: JSON.stringify({ error: `Missing field: ${k}` }) };
      }
    }
    if (
      !Array.isArray(wfp.productName) ||
      !Array.isArray(wfp.productPrice) ||
      !Array.isArray(wfp.productCount) ||
      wfp.productName.length !== wfp.productPrice.length ||
      wfp.productName.length !== wfp.productCount.length
    ) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: "productName/productPrice/productCount must be arrays of equal length" }),
      };
    }

    // ---- Типи/діапазони + узгодженість amount із productPrice/productCount
    const validationErrors = validateWfpPayload(wfp);
    if (validationErrors.length > 0) {
      return {
        statusCode: 400,
        headers: cors,
        body: JSON.stringify({ error: "Invalid payload", details: validationErrors }),
      };
    }

    // ---- Серверний baseline полів (перезаписуємо потенційно клієнтські значення)
    const baseFields = {
      merchantAccount: MERCHANT_ACCOUNT,
      merchantAuthType: wfp.merchantAuthType || "SimpleSignature",
      merchantDomainName: MERCHANT_DOMAIN,
      merchantTransactionType: wfp.merchantTransactionType || "AUTO",
      merchantTransactionSecureType: wfp.merchantTransactionSecureType || "AUTO",
      apiVersion: wfp.apiVersion || "1",
      language: wfp.language || "EN",
      defaultPaymentSystem: wfp.defaultPaymentSystem || "card",

      // Обов'язкові з клієнта
      orderReference: String(wfp.orderReference),
      orderDate: String(wfp.orderDate), // UNIX seconds
      amount: String(wfp.amount),       // "N.NN"
      currency: String(wfp.currency),   // "UAH" | "USD" | "EUR", якщо ввімкнено в кабінеті
    };

    // ---- Підпис (HMAC_MD5). serviceUrl/returnUrl у нього НЕ входять.
    const baseString = buildPurchaseBaseString({
      merchantAccount: baseFields.merchantAccount,
      merchantDomainName: baseFields.merchantDomainName,
      orderReference: baseFields.orderReference,
      orderDate: baseFields.orderDate,
      amount: baseFields.amount,
      currency: baseFields.currency,
      productName: wfp.productName,
      productCount: wfp.productCount,
      productPrice: wfp.productPrice,
    });

    const merchantSignature = hmacMd5Hex(baseString, SECRET);

    // ---- Прокидаємо додаткові поля (опціональні)
    const passthrough = [
      "paymentSystems",
      "deliveryList",
      "clientFirstName",
      "clientLastName",
      "clientEmail",
      "clientPhone",
      "orderTimeout",
      "orderLifetime",
      "alternativeCurrency",
      "alternativeAmount",
      "regularMode",
      "regularAmount",
      "dateNext",
      "dateEnd",
      "regularCount",
      "regularOn",
      "regularBehavior",
    ];
    const optionalFields = {};
    for (const k of passthrough) {
      if (wfp[k] != null && wfp[k] !== "") optionalFields[k] = String(wfp[k]);
    }

    // ---- serviceUrl / returnUrl: env має пріоритет над клієнтом.
    // Клієнт не повинен мати змоги перенаправити callback про оплату на свій сервер.
    const serviceUrl = process.env.WFP_SERVICE_URL || wfp.serviceUrl || "";
    const returnUrl  = process.env.WFP_RETURN_URL  || wfp.returnUrl  || "";
    if (serviceUrl) optionalFields.serviceUrl = String(serviceUrl);
    if (returnUrl) optionalFields.returnUrl = String(returnUrl);

    // ---- Фінальний payload для запиту
    const payload = {
      ...baseFields,
      merchantSignature,
    };

    // ---- OFFLINE спроба (JSON-відповідь з URL)
    const form = new URLSearchParams();
    Object.entries({ ...payload, ...optionalFields }).forEach(([k, v]) => form.append(k, v));
    (wfp.productName || []).forEach((v) => form.append("productName[]", String(v)));
    (wfp.productPrice || []).forEach((v) => form.append("productPrice[]", String(v)));
    (wfp.productCount || []).forEach((v) => form.append("productCount[]", String(v)));

    let offlineJson = null;
    try {
      const r = await fetch("https://secure.wayforpay.com/pay?behavior=offline", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Accept: "application/json",
        },
        body: form.toString(),
      });
      offlineJson = await r.json().catch(() => null);
    } catch (e) {
      console.warn("WayForPay offline request failed:", e);
    }

    if (offlineJson && offlineJson.url) {
      return {
        statusCode: 200,
        headers: cors,
        body: JSON.stringify({
          success: true,
          provider: "wayforpay",
          mode: "offline",
          payUrl: offlineJson.url,
        }),
      };
    }

    // ---- Fallback: фронт відправить звичайну форму POST на платіжну сторінку
    const fieldsForForm = {
      ...payload,
      ...optionalFields,
      "productName[]": (wfp.productName || []).map(String),
      "productPrice[]": (wfp.productPrice || []).map(String),
      "productCount[]": (wfp.productCount || []).map(String),
    };

    return {
      statusCode: 200,
      headers: cors,
      body: JSON.stringify({
        success: true,
        provider: "wayforpay",
        mode: "form",
        wfp: {
          actionUrl: "https://secure.wayforpay.com/pay",
          fields: fieldsForForm,
        },
      }),
    };
  } catch (err) {
    console.error("WFP checkout error:", err);
    return { statusCode: 500, headers: cors, body: JSON.stringify({ error: err.message }) };
  }
}

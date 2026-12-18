// Netlify Function: WayForPay Purchase (offline-first — fallback to form POST)
// Важливо: merchantAccount / merchantDomainName / secret / orderReference / apiVersion /
// serviceUrl / returnUrl визначає лише бекенд (env, sandbox-дефолти з wfp-config.js
// або генерація тут). Клієнтські значення цих полів мовчки ігноруються, без 400:
// старий app.js може ще якийсь час лишатися в кеші браузера й слати їх.

import { validateWfpPayload } from "./utils/validate-wfp.js";
import { buildPurchaseBaseString, hmacMd5Hex } from "./utils/wfp-signature.js";
import { resolveWfpConfig } from "./utils/wfp-config.js";
import { buildSignedReturnUrl } from "./utils/wfp-return-token.js";
import { generateOrderReference } from "./utils/order-reference.js";
import { saveOrderWithUniqueReference } from "./utils/order-store.js";
import { getCorsHeaders } from "./utils/cors.js";

// Таймаут запиту до WFP: менший за таймаут функції Netlify (10 с) і за таймаут спроби
// на фронті (10 с), щоб встигнути віддати fallback-форму
const WFP_OFFLINE_TIMEOUT_MS = 8000;

export async function handler(event) {
  const cors = getCorsHeaders(event);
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

    // serviceUrl (і returnUrl нижче) — лише з env, щоб клієнт не міг перенаправити колбек на свій
    // сервер. У live відсутній WFP_SERVICE_URL уже відсічено вище (missingVars → 500);
    // у тестовому режимі оплату не блокуємо, лише попереджаємо.
    const serviceUrl = process.env.WFP_SERVICE_URL || "";
    if (!serviceUrl) {
      console.warn("[checkout] WFP_SERVICE_URL is not set — WFP callback (and Brevo email) will not fire");
    }

    // ---- Мінімальна валідація payload (окрім merchant-полів, які ми перезапишемо)
    const required = [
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

    // ---- Номер замовлення генерує сервер (клієнтський wfp.orderReference ігнорується)
    // і одразу зберігає товари (з конфігураціями з composeProductName) у Blobs зі статусом
    // pending. Номер, що вже є в сховищі, → новий (onlyIfNew). Якщо сховище недоступне,
    // оплату не блокуємо: номер без перевірки на збіг, а лист піде без товарів зі сховища
    let orderReference;
    try {
      orderReference = await saveOrderWithUniqueReference(event, wfp, generateOrderReference);
    } catch (e) {
      console.error("Order store write failed (checkout), continuing without it:", e);
      orderReference = generateOrderReference();
    }

    // ---- Серверний baseline полів. merchant-поля й apiVersion — лише серверні,
    // клієнтські значення не читаємо
    const baseFields = {
      merchantAccount: MERCHANT_ACCOUNT,
      merchantAuthType: "SimpleSignature",
      merchantDomainName: MERCHANT_DOMAIN,
      merchantTransactionType: "AUTO",
      merchantTransactionSecureType: "AUTO",
      // apiVersion 2: колбек містить deliveryName/deliveryPhone/deliveryAddress, clientName, products
      apiVersion: "2",
      language: wfp.language || "EN",
      defaultPaymentSystem: wfp.defaultPaymentSystem || "card",

      orderReference,

      // Обов'язкові з клієнта
      orderDate: String(wfp.orderDate), // UNIX seconds
      amount: String(wfp.amount),       // "N.NN"
      currency: String(wfp.currency),   // лише "UAH" — інше вже відсічено validateWfpPayload (400)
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

    // ---- serviceUrl / returnUrl — лише з env. До returnUrl додаємо підписаний номер (/<токен>):
    // за ним wfp-return запитає статус у WFP, бо на returnUrl WFP полів транзакції не дає
    if (serviceUrl) optionalFields.serviceUrl = serviceUrl;
    const returnUrl = buildSignedReturnUrl(process.env.WFP_RETURN_URL || "", orderReference, SECRET);
    if (returnUrl) optionalFields.returnUrl = returnUrl;

    // ---- Фінальний payload для запиту
    const payload = {
      ...baseFields,
      merchantSignature,
    };

    // ---- OFFLINE спроба (JSON-відповідь з URL).
    // Fallback-форма (з merchantSignature у відповіді) — ЛИШЕ коли WFP недосяжний (мережа,
    // таймаут). Якщо WFP відповів, але без url — це явна відмова (невалідні поля, підпис):
    // форма дала б ту саму відмову, а підпис у відповіді — зайвий матеріал для підробок
    // (див. «оракул підпису» в docs/wayforpay.md). Тоді 502 без деталей.
    const form = new URLSearchParams();
    Object.entries({ ...payload, ...optionalFields }).forEach(([k, v]) => form.append(k, v));
    (wfp.productName || []).forEach((v) => form.append("productName[]", String(v)));
    (wfp.productPrice || []).forEach((v) => form.append("productPrice[]", String(v)));
    (wfp.productCount || []).forEach((v) => form.append("productCount[]", String(v)));

    let offlineJson = null;
    let wfpReachable = false;
    let wfpHttpStatus = 0;
    try {
      const r = await fetch("https://secure.wayforpay.com/pay?behavior=offline", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Accept: "application/json",
        },
        body: form.toString(),
        signal: AbortSignal.timeout(WFP_OFFLINE_TIMEOUT_MS),
      });
      wfpReachable = true;
      wfpHttpStatus = r.status;
      offlineJson = await r.json().catch(() => null);
    } catch (e) {
      console.warn("WayForPay offline request failed (network/timeout), using form fallback:", e?.name || e);
    }

    if (wfpReachable && !offlineJson?.url) {
      // Причина від WFP — у лог (обрізана), клієнту — загальна помилка
      console.error("[checkout] WayForPay rejected offline request", {
        orderReference,
        httpStatus: wfpHttpStatus,
        reasonCode: String(offlineJson?.reasonCode ?? "").slice(0, 16),
        reason: String(offlineJson?.reason ?? "").slice(0, 120),
      });
      return { statusCode: 502, headers: cors, body: JSON.stringify({ error: "Checkout failed" }) };
    }

    if (offlineJson && offlineJson.url) {
      return {
        statusCode: 200,
        headers: cors,
        body: JSON.stringify({
          success: true,
          provider: "wayforpay",
          mode: "offline",
          orderReference,
          payUrl: offlineJson.url,
        }),
      };
    }

    // ---- Fallback (WFP недосяжний): фронт відправить звичайну форму POST на платіжну сторінку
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
        orderReference,
        wfp: {
          actionUrl: "https://secure.wayforpay.com/pay",
          fields: fieldsForForm,
        },
      }),
    };
  } catch (err) {
    // Деталі помилки — лише в лог; клієнту загальне повідомлення
    console.error("WFP checkout error:", err);
    return { statusCode: 500, headers: cors, body: JSON.stringify({ error: "Checkout failed" }) };
  }
}

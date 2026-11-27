// netlify/functions/wfp-callback.js
// WayForPay — serviceUrl callback handler (Netlify Functions)
// 1) Приймає POST від WFP (JSON / x-www-form-urlencoded / text/plain)
// 2) Перевіряє підпис (HMAC-MD5) callback-а
// 3) Відповідає WFP JSON'ом {orderReference, status:"accept", time, signature}
// 4) Після успішної оплати — email-підтвердження через Brevo рівно один раз:
//    товари й позначка "sent" — у Netlify Blobs (utils/order-store.js)

import { sendOrderConfirmationEmail } from "./utils/brevo.js";
import { getOrder, getOrderItems, markEmailSent } from "./utils/order-store.js";
import {
  buildAckBaseString,
  buildCallbackBaseString,
  hmacMd5Hex,
  resolveWfpSecret,
} from "./utils/wfp-signature.js";

// Дебаг-лог вмикається лише явно через ENV DEBUG_WFP_CALLBACK=1
const DEBUG = process.env.DEBUG_WFP_CALLBACK === "1";

// Безпечний String
const s = (v) => (v == null ? "" : String(v));

// WFP інколи присилає productName/productCount/productPrice як масив, інколи як одне значення
const toArray = (v) => (Array.isArray(v) ? v : v != null && v !== "" ? [v] : []);

// Товари з колбеку — лише fallback, коли запису в Blobs немає (або сховище впало)
function getCallbackItems(data) {
  const productNames = toArray(data.productName);
  const productCounts = toArray(data.productCount);
  const productPrices = toArray(data.productPrice);
  return productNames.map((name, i) => ({
    name,
    count: productCounts[i],
    price: productPrices[i],
  }));
}

// Approved + валідний підпис. Порядок: перевірка "sent" → лист → markEmailSent.
// Позначка ставиться лише ПІСЛЯ успішного листа: якщо Brevo впав, запис лишається
// pending і ретрай WFP спробує ще раз
async function handleApprovedPayment(event, data) {
  const orderReference = s(data.orderReference);
  const customerEmail = s(data.email || data.clientEmail);
  const customerName = [s(data.clientFirstName), s(data.clientLastName)].filter(Boolean).join(" ");
  const customerPhone = s(data.phone || data.clientPhone);

  // Товари — зі сховища (зберіг checkout.js, з повними конфігураціями)
  let order = null;
  try {
    order = await getOrder(event, orderReference);
  } catch (e) {
    console.error("Order store read failed:", e);
  }

  if (order?.status === "sent") {
    console.log("WFP callback: order already processed, skipping email", { orderReference });
    return;
  }
  if (!customerEmail) {
    console.warn("WFP callback: no customer email in payload, skipping Brevo confirmation", { orderReference });
    return;
  }

  let items = getOrderItems(order);
  if (items.length === 0) {
    console.warn("WFP callback: order not found in store, using products from callback", { orderReference });
    items = getCallbackItems(data);
  }

  try {
    const brevoResponse = await sendOrderConfirmationEmail({
      to: customerEmail,
      recipientName: customerName,
      phone: customerPhone,
      orderReference,
      createdDate: data.createdDate,
      amount: s(data.amount),
      currency: s(data.currency),
      items,
    });
    console.log("Brevo order confirmation email sent", { orderReference, messageId: brevoResponse?.messageId });
  } catch (e) {
    console.error("Brevo order confirmation email failed:", e);
    return;
  }

  try {
    await markEmailSent(event, orderReference);
  } catch (e) {
    console.error("Order store write failed (email sent marker):", e);
  }
}

// Надійне читання тіла з підтримкою base64 та "кривих" content-type
async function readBodyFlexible(event) {
    let raw = event.body || "";
    if (event.isBase64Encoded) {
      try { raw = Buffer.from(raw, "base64").toString("utf8"); } catch (_) {}
    }

    const headers = event.headers || {};
    const ct = (headers["content-type"] || headers["Content-Type"] || "").toLowerCase();
    const trimmed = raw.trim();

    // DEBUG: покажемо CT і початок raw
    if (DEBUG) {
      console.log("WFP CT:", ct || "<none>");
      console.log("WFP RAW:", trimmed.slice(0, 200));
    }

    // 1) JSON або text/plain з JSON
    if (ct.includes("application/json") || ct.includes("text/plain")) {
      try { const o = JSON.parse(trimmed); if (o && typeof o === "object") return o; } catch (_) {}
    }

    // 2) FORM-URLENCODED
    if (ct.includes("application/x-www-form-urlencoded")) {
      // 2a) Евристика: форма, але всередині чистий JSON
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try { const o = JSON.parse(trimmed); if (o && typeof o === "object") return o; } catch (_) {}
      }
      // 2b) Звичайний розбір форми
      try {
        const params = new URLSearchParams(raw);
        const obj = {};
        let count = 0;
        let firstKey = null;
        for (const [k, v] of params.entries()) {
          if (count === 0) firstKey = k;
          obj[k] = v;
          count++;
        }
        // 2c) Евристика: одна пара, ключ схожий на JSON — парсимо ключ
        if (count === 1 && firstKey && firstKey.trim().startsWith("{")) {
          try {
            const decoded = decodeURIComponent(firstKey);
            const maybe = JSON.parse(decoded);
            if (maybe && typeof maybe === "object") return maybe;
          } catch (_) {}
          try {
            const maybe2 = JSON.parse(firstKey);
            if (maybe2 && typeof maybe2 === "object") return maybe2;
          } catch (_) {}
        }
        return obj;
      } catch (_) {}
    }

    // 3) Фолбек: спробувати JSON за замовчуванням
    try { const o = JSON.parse(trimmed); if (o && typeof o === "object") return o; } catch (_) {}

    // 4) Останній шанс — querystring
    const qs = event.queryStringParameters || {};
    if (Object.keys(qs).length > 0) return qs;

    return {};
  }

export async function handler(event) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers: cors, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: cors,
      body: JSON.stringify({ error: "Method Not Allowed. Expecting POST to serviceUrl." }),
    };
  }

  // 1) Тіло
  const data = await readBodyFlexible(event);

  if (DEBUG) {
    // Лог без чутливих полів
    const safeLog = { ...data };
    if (safeLog.cardPan) safeLog.cardPan = "<masked>";
    if (safeLog.authCode) safeLog.authCode = "<hidden>";
    console.log("WFP callback raw (safe):", JSON.stringify(safeLog).slice(0, 2000));
  }

  // 2) Секрет — той самий live/test перемикач, що й у checkout.js
  const SECRET = resolveWfpSecret();

  // У тестовому режимі секрет завжди є (sandbox-дефолт), тож сюди потрапляємо лише в live.
  // ACK усе одно повертаємо нижче — підпис просто не зійдеться.
  if (!SECRET) {
    console.error("[wfp-callback] Missing WFP env var (live mode): WFP_SECRET_KEY");
  }

  // 3) Дістаємо поля
  const orderReference    = s(data.orderReference);
  const transactionStatus = s(data.transactionStatus);

  // Підпис від WFP — інколи приходить як "merchantSignature", інколи як "signature"
  const merchantSignature = s(data.merchantSignature || data.signature);

  // 4) Перевірка підпису вхідного callback (Purchase/serviceUrl).
  // Невідповідність логується, але запит не відхиляється — ACK усе одно повертається,
  // інакше WFP ретраїтиме колбек.
  let isSignatureValid = false;
  if (SECRET) {
    const calcSig = hmacMd5Hex(buildCallbackBaseString(data), SECRET);
    isSignatureValid = calcSig === merchantSignature;

    if (!isSignatureValid) {
      console.warn("WFP callback signature mismatch", {
        orderReference,
        expected: calcSig,
        got: merchantSignature || "<empty>",
      });
    }
  }

  // 5) Збираємо ACK для WFP (обов'язкова відповідь)
  const status = "accept";
  const time = Math.floor(Date.now() / 1000);
  let responseSignature = "no-secret";
  if (SECRET) {
    responseSignature = hmacMd5Hex(buildAckBaseString(orderReference, status, time), SECRET);
  }

  const ackBody = {
    orderReference,
    status,
    time,
    signature: responseSignature,
  };

  // 6) Approved + валідний підпис → лист Brevo (один раз на замовлення, позначка в Blobs).
  // Збої Brevo/Blobs ACK не блокують — handleApprovedPayment сам ловить помилки
  if (transactionStatus === "Approved" && isSignatureValid) {
    await handleApprovedPayment(event, data);
  }

  // 7) Відповідь WFP
  return {
    statusCode: 200,
    headers: { ...cors, "Content-Type": "application/json" },
    body: JSON.stringify(ackBody),
  };
}

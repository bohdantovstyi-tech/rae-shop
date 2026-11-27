// netlify/functions/wfp-callback.js
// WayForPay — serviceUrl callback handler (Netlify Functions)
// 1) Приймає POST від WFP (JSON / x-www-form-urlencoded / text/plain)
// 2) Перевіряє підпис (HMAC-MD5) callback-а
// 3) Відповідає WFP JSON'ом {orderReference, status:"accept", time, signature}
// 4) Після успішної оплати — email-підтвердження через Brevo рівно один раз:
//    товари й позначка "sent" — у Netlify Blobs (utils/order-store.js)

import { sendOrderConfirmationEmail } from "./utils/brevo.js";
import { getOrder, getOrderItems, markEmailSent } from "./utils/order-store.js";
import { getCorsHeaders } from "./utils/cors.js";
import { maskSensitiveFields, parseCallbackBody } from "./utils/parse-callback-body.js";
import {
  buildAckBaseString,
  buildCallbackBaseString,
  hmacMd5Hex,
  resolveWfpSecret,
  safeEqual,
} from "./utils/wfp-signature.js";

// Дебаг-лог вмикається лише явно через ENV DEBUG_WFP_CALLBACK=1
const DEBUG = process.env.DEBUG_WFP_CALLBACK === "1";

// Безпечний String
const s = (v) => (v == null ? "" : String(v));

// Неуспішні фінальні статуси і повернення — окремі логи, щоб їх було видно в Netlify
const FAILED_STATUSES = ["Declined", "Expired"];
const REFUND_STATUSES = ["Refunded", "Voided", "RefundInProcessing"];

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

// Усе, що не Approved з валідним підписом: лише лог, листа немає
function logNotApprovedPayment(data) {
  const details = {
    orderReference: s(data.orderReference),
    transactionStatus: s(data.transactionStatus),
    reasonCode: s(data.reasonCode),
    reason: s(data.reason),
    amount: s(data.amount),
    currency: s(data.currency),
  };
  const status = details.transactionStatus;

  if (FAILED_STATUSES.includes(status)) {
    console.warn("WFP payment failed", details);
  } else if (REFUND_STATUSES.includes(status)) {
    console.warn("WFP payment refunded/voided", details);
  } else {
    // InProcessing / WaitingAuthComplete / Pending — фінальний статус прийде окремим колбеком
    console.log("WFP payment intermediate status", details);
  }
}

export async function handler(event) {
  // Колбек шле сервер WFP, не браузер — allow-list не застосовуємо, лишається "*"
  const cors = getCorsHeaders(event, { anyOrigin: true });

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
  const data = parseCallbackBody(event, { debug: DEBUG });

  if (DEBUG) {
    // Лог без чутливих полів
    console.log("WFP callback raw (safe):", JSON.stringify(maskSensitiveFields(data)).slice(0, 2000));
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
    isSignatureValid = safeEqual(calcSig, merchantSignature);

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
  // Інші статуси (і Approved з невалідним підписом — mismatch уже залоговано вище)
  // лише логуються з розбивкою за типом
  if (transactionStatus === "Approved" && isSignatureValid) {
    await handleApprovedPayment(event, data);
  } else if (isSignatureValid) {
    logNotApprovedPayment(data);
  }

  // 7) Відповідь WFP
  return {
    statusCode: 200,
    headers: { ...cors, "Content-Type": "application/json" },
    body: JSON.stringify(ackBody),
  };
}

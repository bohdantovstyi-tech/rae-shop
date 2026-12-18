// netlify/functions/wfp-callback.js
// WayForPay — serviceUrl callback handler (Netlify Functions)
// 1) Приймає POST від WFP (JSON / x-www-form-urlencoded / text/plain)
// 2) Перевіряє формат полів підпису (utils/wfp-callback-fields.js) і сам підпис (HMAC-MD5)
// 3) Відповідає WFP JSON'ом {orderReference, status:"accept", time, signature} — завжди;
//    валідний підпис ACK — лише на валідний колбек (інакше ACK стає «оракулом» підпису)
// 4) Після успішної оплати — email-підтвердження через Brevo рівно один раз, лише для
//    замовлення, що є в Netlify Blobs зі статусом pending і тією ж сумою/валютою.
//    Лист вимкнено, поки не задано ORDER_EMAIL_ENABLED=true (utils/brevo.js)

import { isOrderEmailEnabled, sendOrderConfirmationEmail } from "./utils/brevo.js";
import { getOrder, getOrderItems, markEmailSent } from "./utils/order-store.js";
import { truncateForLog, validateCallbackFields } from "./utils/wfp-callback-fields.js";
import { resolveMerchant } from "./utils/wfp-config.js";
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

// Сума з колбеку (число або "N.NN") проти запису з checkout ("N.NN")
function amountsMatch(callbackAmount, storedAmount) {
  const a = Number(callbackAmount);
  const b = Number(storedAmount);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 0.005;
}

// Approved + валідний підпис. Порядок: запис pending із тією ж сумою/валютою → лист →
// markEmailSent. Без запису листа немає (захист у глибину: навіть валідний підпис не дає
// надіслати лист для замовлення, якого не створював checkout). Позначка ставиться лише
// ПІСЛЯ успішного листа: якщо Brevo впав, запис лишається pending і ретрай WFP спробує ще раз
async function handleApprovedPayment(event, data) {
  const orderReference = s(data.orderReference);

  // Лист вимкнено: ні Brevo, ні сховище не чіпаємо, оплату видно в лозі
  if (!isOrderEmailEnabled()) {
    console.log("WFP payment approved, order email is disabled", {
      orderReference,
      amount: truncateForLog(data.amount, 16),
      currency: s(data.currency),
    });
    return;
  }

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
  if (order?.status !== "pending") {
    console.warn("WFP callback: no pending order in store, skipping email", { orderReference });
    return;
  }
  if (!amountsMatch(data.amount, order.amount) || s(data.currency) !== s(order.currency)) {
    console.warn("WFP callback: amount/currency differ from stored order, skipping email", {
      orderReference,
      callback: `${truncateForLog(data.amount, 16)} ${truncateForLog(data.currency, 8)}`,
      stored: `${s(order.amount)} ${s(order.currency)}`,
    });
    return;
  }
  if (!customerEmail) {
    console.warn("WFP callback: no customer email in payload, skipping Brevo confirmation", { orderReference });
    return;
  }

  const items = getOrderItems(order);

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

  // 4) Формат полів підпису — ДО HMAC. Поле з ";" чи не в форматі WFP (чужий мерчант,
  // orderReference не RAE_ + 8 цифр, статус поза списком…) → тіло не від WFP, підпис
  // вважаємо невалідним, навіть якщо HMAC збігся б (склейка рядків без екранування)
  const invalidFields = validateCallbackFields(data, { merchantAccount: resolveMerchant().merchantAccount });

  // 5) Перевірка підпису вхідного callback (Purchase/serviceUrl).
  // Невідповідність логується, але запит не відхиляється — ACK усе одно повертається
  let isSignatureValid = false;
  if (SECRET && invalidFields.length === 0) {
    const calcSig = hmacMd5Hex(buildCallbackBaseString(data), SECRET);
    isSignatureValid = safeEqual(calcSig, merchantSignature);
  }

  // Ні обчислений, ні отриманий підпис у лог НЕ пишемо: обчислений — валідний HMAC для
  // полів атакувальника, з ним будь-хто з доступом до логів підробить колбек Approved.
  // Значення з тіла обрізаємо: їхню довжину контролює відправник
  if (SECRET && !isSignatureValid) {
    console.warn("WFP callback signature mismatch", {
      orderReference: truncateForLog(orderReference),
      transactionStatus: truncateForLog(transactionStatus),
      signaturePresent: merchantSignature !== "",
      invalidFields,
    });
  }

  // 6) ACK для WFP — повертається ЗАВЖДИ. Але підписуємо його лише для валідного колбеку:
  // рядок ACK "orderReference;accept;time" має той самий формат, що й рядок колбеку, тож
  // підписаний ACK на довільний orderReference — готовий підпис для підробленого колбеку.
  // Справжній WFP невалідних тіл не шле; на непідписаний ACK він (теоретично) ретраїть
  const status = "accept";
  const time = Math.floor(Date.now() / 1000);
  let responseSignature = SECRET ? "invalid-request" : "no-secret";
  if (isSignatureValid) {
    responseSignature = hmacMd5Hex(buildAckBaseString(orderReference, status, time), SECRET);
  }

  const ackBody = {
    orderReference: isSignatureValid ? orderReference : truncateForLog(orderReference),
    status,
    time,
    signature: responseSignature,
  };

  // 7) Approved + валідний підпис → лист Brevo (один раз на замовлення, позначка в Blobs).
  // Збої Brevo/Blobs ACK не блокують — handleApprovedPayment сам ловить помилки
  // Інші статуси (і Approved з невалідним підписом — mismatch уже залоговано вище)
  // лише логуються з розбивкою за типом
  if (transactionStatus === "Approved" && isSignatureValid) {
    await handleApprovedPayment(event, data);
  } else if (isSignatureValid) {
    logNotApprovedPayment(data);
  }

  // 8) Відповідь WFP
  return {
    statusCode: 200,
    headers: { ...cors, "Content-Type": "application/json" },
    body: JSON.stringify(ackBody),
  };
}

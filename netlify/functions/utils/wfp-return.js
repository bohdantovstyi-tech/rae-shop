// netlify/functions/utils/wfp-return.js
// Чиста логіка «перехідника» returnUrl (netlify/functions/wfp-return.js): перевірка підпису
// даних, з якими WFP повертає покупця, вибір результату й URL для 303-редіректу.
//
// Поля й підпис на returnUrl у документації WFP не описані. Якщо вони є в тілі, перевіряємо їх
// як у serviceUrl-колбеку (merchantAccount;orderReference;amount;currency;authCode;cardPan;
// transactionStatus;reasonCode), зі строгою перевіркою формату (захист від «оракула підпису»).
// На реальній оплаті (2026-12-18) їх у тілі не знайшлося — тоді статус дає CHECK_STATUS
// (utils/wfp-check-status.js), відповідь якого має той самий підпис.

import { ORDER_REFERENCE_PATTERN, validateCallbackFields } from "./wfp-callback-fields.js";
import { resolveSiteOrigin, THANK_YOU_PATH } from "./site-origin.js";
import { buildCallbackBaseString, hmacMd5Hex, safeEqual } from "./wfp-signature.js";

// Безпечний String лише для примітивів. Об'єкти й масиви → "": тіло контролює відправник, а
// String({ toString: 1 }) кидає TypeError, String(["RAE_12345678"]) дає валідний на вигляд рядок.
// Навмисно локальний: s() у wfp-callback-fields.js / wfp-signature.js спільний з колбеком
const s = (v) => (v == null || typeof v === "object" || typeof v === "function" ? "" : String(v));

// Тіло повернення → плаский об'єкт рядків (вкладені об'єкти й масиви стають ""). Після цього
// спільні утиліти колбеку (validateCallbackFields, buildCallbackBaseString) працюють лише з
// рядками й не можуть кинути виняток
export function normalizeReturnData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const normalized = {};
  for (const [key, value] of Object.entries(data)) normalized[key] = s(value);
  return normalized;
}

export const RETURN_OUTCOME = Object.freeze({
  APPROVED: "approved", // підпис валідний, оплата пройшла
  PENDING: "pending", // підпис валідний, статус проміжний — фінальний прийде колбеком
  FAILED: "failed", // підпис валідний і статус — явна фінальна невдача (Declined, Expired, повернення)
  UNKNOWN: "unknown", // статус оплати дізнатися не вдалося: ні з тіла, ні через CHECK_STATUS
});

// Проміжні статуси за докою WFP (wiki.wayforpay.com/en/view/852131): оплата ще може
// завершитись успіхом. "inProcessing" у доці з малої літери, у колбеках буває "InProcessing"
export const PENDING_TRANSACTION_STATUSES = Object.freeze([
  "InProcessing",
  "inProcessing",
  "Pending",
  "WaitingAuthComplete",
]);

// Явна фінальна невдача або повернення коштів
export const FAILED_TRANSACTION_STATUSES = Object.freeze([
  "Declined",
  "Expired",
  "Refunded",
  "Voided",
  "RefundInProcessing",
]);

// Коди, що описують збій самого запиту чи невідоме замовлення, а не відмову в оплаті
// (wiki.wayforpay.com/en/view/852131): Format error, Duplicate order ID, Invalid signature,
// Missing parameter, API not allowed, Illegal order state, Order not found, Script error.
// Статус Declined з таким кодом не доводить, що покупець не заплатив
export const REQUEST_ERROR_REASON_CODES = ["1109", "1112", "1113", "1115", "1117", "1126", "1127", "1129"];

// Підпис даних повернення. Формат полів перевіряється ДО HMAC (як у колбеку): поле з ";"
// чи не у форматі WFP → підпис невалідний, навіть якщо HMAC збігся б
export function verifyReturnSignature(rawData = {}, { secret, merchantAccount } = {}) {
  const data = normalizeReturnData(rawData);
  const invalidFields = validateCallbackFields(data, { merchantAccount });
  const receivedSignature = s(data.merchantSignature || data.signature);
  if (!secret || invalidFields.length > 0 || !receivedSignature) {
    return { isSignatureValid: false, invalidFields, signaturePresent: receivedSignature !== "" };
  }
  const expectedSignature = hmacMd5Hex(buildCallbackBaseString(data), secret);
  return {
    isSignatureValid: safeEqual(expectedSignature, receivedSignature),
    invalidFields,
    signaturePresent: true,
  };
}

// Результат за тілом повернення. Fail-soft: failed — ЛИШЕ з валідним підписом і явним
// фінальним статусом невдачі. GET і POST без валідного підпису — UNKNOWN: інакше покупець, що
// реально заплатив, не побачив би «Дякуємо» і міг би заплатити вдруге. Для UNKNOWN handler ще
// питає статус у WFP (resolveCheckStatusOutcome)
export function resolveReturnOutcome({ httpMethod, isSignatureValid, transactionStatus }) {
  if (httpMethod !== "POST" || !isSignatureValid) return RETURN_OUTCOME.UNKNOWN;
  const status = s(transactionStatus);
  if (status === "Approved") return RETURN_OUTCOME.APPROVED;
  if (PENDING_TRANSACTION_STATUSES.includes(status)) return RETURN_OUTCOME.PENDING;
  return RETURN_OUTCOME.FAILED;
}

// Результат за перевіреною відповіддю CHECK_STATUS. На відміну від resolveReturnOutcome,
// відсутній чи незнайомий статус (збій запиту) — UNKNOWN, а не відмова
export function resolveCheckStatusOutcome(transactionStatus) {
  if (transactionStatus === "Approved") return RETURN_OUTCOME.APPROVED;
  if (PENDING_TRANSACTION_STATUSES.includes(transactionStatus)) return RETURN_OUTCOME.PENDING;
  if (FAILED_TRANSACTION_STATUSES.includes(transactionStatus)) return RETURN_OUTCOME.FAILED;
  return RETURN_OUTCOME.UNKNOWN;
}

// URL сторінки «Дякуємо» для approved / pending / unknown. У query — лише order (і лише RAE_ +
// 8 цифр, підтверджений підписом WFP у тілі чи у відповіді CHECK_STATUS) та status; жодних email,
// телефону, картки чи суми. Хост і шлях — константи з site-origin.js, з даних запиту нічого не береться
export function buildThankYouUrl({ outcome, orderReference, isSignatureValid, env = process.env }) {
  const url = new URL(THANK_YOU_PATH, resolveSiteOrigin(env));

  const reference = s(orderReference);
  if (isSignatureValid && ORDER_REFERENCE_PATTERN.test(reference)) {
    url.searchParams.set("order", reference);
  }
  if (outcome === RETURN_OUTCOME.APPROVED || outcome === RETURN_OUTCOME.PENDING) {
    url.searchParams.set("status", outcome);
  }
  return url.toString();
}

// Куди вести браузер. Відмова з валідним підписом → головна без параметрів: покупцеві нічого не
// повідомляємо (рішення користувача, 2026-12-18), але й «Дякуємо» не показуємо. Кошик лишається
export function buildReturnUrl({ outcome, orderReference, isSignatureValid, env = process.env }) {
  if (outcome === RETURN_OUTCOME.FAILED) return `${resolveSiteOrigin(env)}/`;
  return buildThankYouUrl({ outcome, orderReference, isSignatureValid, env });
}

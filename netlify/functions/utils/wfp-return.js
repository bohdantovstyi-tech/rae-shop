// netlify/functions/utils/wfp-return.js
// Чиста логіка «перехідника» returnUrl (netlify/functions/wfp-return.js): перевірка підпису
// даних, з якими WFP повертає покупця, вибір результату, URL «Дякуємо» і сторінка відмови.
//
// Поля й підпис на returnUrl вважаємо такими самими, як у serviceUrl-колбеку
// (merchantAccount;orderReference;amount;currency;authCode;cardPan;transactionStatus;reasonCode):
// у документації WFP returnUrl описано лише як «URL, на який система перенаправляє клієнта
// з результатом платежу», без окремого переліку полів. Тому перевикористовуємо ті самі
// утиліти, що й колбек, разом зі строгою перевіркою формату (захист від «оракула підпису»).
// Звірити на реальному POST від WFP — пункт у docs/prod-checklist.md.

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
  UNKNOWN: "unknown", // GET, невалідний/відсутній підпис, сміття: статус оплати невідомий
});

// Проміжні статуси за докою WFP (wiki.wayforpay.com/en/view/852131): оплата ще може
// завершитись успіхом. "inProcessing" у доці з малої літери, у колбеках буває "InProcessing"
export const PENDING_TRANSACTION_STATUSES = Object.freeze([
  "InProcessing",
  "inProcessing",
  "Pending",
  "WaitingAuthComplete",
]);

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

// Результат повернення. Fail-soft: «Оплата не пройшла» — ЛИШЕ з валідним підписом і явним
// фінальним статусом невдачі. GET (оновлення/відкрите посилання) і POST без валідного підпису
// (сміття, live без секрету або формат полів WFP, якого ми не передбачили) — UNKNOWN: інакше
// при розбіжності формату кожен покупець, що реально заплатив, побачив би «не пройшла» і міг
// би заплатити вдруге. Розбіжність видно в лозі [wfp-return] (isSignatureValid, invalidFields)
export function resolveReturnOutcome({ httpMethod, isSignatureValid, transactionStatus }) {
  if (httpMethod !== "POST" || !isSignatureValid) return RETURN_OUTCOME.UNKNOWN;
  const status = s(transactionStatus);
  if (status === "Approved") return RETURN_OUTCOME.APPROVED;
  if (PENDING_TRANSACTION_STATUSES.includes(status)) return RETURN_OUTCOME.PENDING;
  return RETURN_OUTCOME.FAILED;
}

// URL сторінки «Дякуємо» для approved / pending / unknown. У query — лише order (і лише RAE_ +
// 8 цифр з валідним підписом) та status; жодних email, телефону, картки чи суми. Хост і шлях —
// константи з site-origin.js, з даних запиту нічого не береться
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

// Сторінка «Оплата не пройшла»: окремої сторінки у Webflow немає, тож віддає її сама функція.
// Лише статичний текст і посилання на корінь сайту (константа) — без даних запиту, тож
// екранувати нічого. Кошик лишається в localStorage сайту: покупець може спробувати ще раз
export function buildPaymentFailedHtml(env = process.env) {
  return [
    "<!DOCTYPE html>",
    '<html lang="uk">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex"><title>Оплата не пройшла</title></head>',
    '<body style="font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;text-align:center">',
    "<p>Оплата не пройшла. Поверніться на сайт і спробуйте ще раз.</p>",
    `<p><a href="${resolveSiteOrigin(env)}/">Повернутися на сайт</a></p>`,
    "</body></html>",
  ].join("");
}

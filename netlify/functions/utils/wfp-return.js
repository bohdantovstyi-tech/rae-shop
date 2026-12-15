// netlify/functions/utils/wfp-return.js
// Чиста логіка «перехідника» returnUrl (netlify/functions/wfp-return.js): перевірка підпису
// даних, з якими WFP повертає покупця, вибір результату і цільового URL для 303-редіректу.
//
// Поля й підпис на returnUrl вважаємо такими самими, як у serviceUrl-колбеку
// (merchantAccount;orderReference;amount;currency;authCode;cardPan;transactionStatus;reasonCode):
// у документації WFP returnUrl описано лише як «URL, на який система перенаправляє клієнта
// з результатом платежу», без окремого переліку полів. Тому перевикористовуємо ті самі
// утиліти, що й колбек, разом зі строгою перевіркою формату (захист від «оракула підпису»).
// Звірити на реальному POST від WFP — пункт у docs/prod-checklist.md.

import { ORDER_REFERENCE_PATTERN, validateCallbackFields } from "./wfp-callback-fields.js";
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

export const THANK_YOU_URL_VAR = "RAE_THANK_YOU_URL";
export const PAYMENT_FAILED_URL_VAR = "RAE_PAYMENT_FAILED_URL";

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

// URL з env: лише абсолютний https. Інакше (не задано, не парситься, http, javascript: …) — null,
// і функція віддає запасну HTML-сторінку замість редіректу
export function parseTargetUrl(value) {
  const text = s(value).trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" ? url : null;
  } catch (_) {
    return null;
  }
}

// Куди вести покупця. Повертає { location } або { missingVar } (назва змінної для console.error).
// У query — лише order (і лише RAE_ + 8 цифр з валідним підписом) та status; жодних email,
// телефону, картки чи суми. Хост і шлях — тільки з env, з даних запиту нічого не береться
export function buildReturnRedirect({ outcome, orderReference, isSignatureValid, env = process.env }) {
  const varName = outcome === RETURN_OUTCOME.FAILED ? PAYMENT_FAILED_URL_VAR : THANK_YOU_URL_VAR;
  const url = parseTargetUrl(env[varName]);
  if (!url) return { missingVar: varName };

  const reference = s(orderReference);
  if (isSignatureValid && ORDER_REFERENCE_PATTERN.test(reference)) {
    url.searchParams.set("order", reference);
  }
  if (outcome === RETURN_OUTCOME.APPROVED || outcome === RETURN_OUTCOME.PENDING) {
    url.searchParams.set("status", outcome);
  }
  return { location: url.toString() };
}

// Запасна сторінка, коли цільовий URL у env не задано чи невалідний. Лише статичний текст:
// без даних запиту (нема чого екранувати) і без посилання (адреси сайту ми не знаємо)
const FALLBACK_TEXT = {
  [RETURN_OUTCOME.APPROVED]: {
    title: "Дякуємо!",
    message: "Дякуємо! Оплату отримано. Підтвердження замовлення надійде на вашу пошту.",
  },
  [RETURN_OUTCOME.PENDING]: {
    title: "Оплата обробляється",
    message: "Дякуємо! Оплата ще обробляється. Щойно вона завершиться, підтвердження надійде на вашу пошту.",
  },
  [RETURN_OUTCOME.UNKNOWN]: {
    title: "Дякуємо!",
    message: "Дякуємо за замовлення! Якщо оплату завершено, підтвердження надійде на вашу пошту.",
  },
  [RETURN_OUTCOME.FAILED]: {
    title: "Оплата не пройшла",
    message: "Оплата не пройшла. Поверніться на сайт і спробуйте ще раз.",
  },
};

export function buildFallbackHtml(outcome) {
  const { title, message } = FALLBACK_TEXT[outcome] || FALLBACK_TEXT[RETURN_OUTCOME.FAILED];
  return [
    "<!DOCTYPE html>",
    '<html lang="uk">',
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="robots" content="noindex"><title>${title}</title></head>`,
    `<body style="font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;text-align:center">`,
    `<p>${message}</p>`,
    "</body></html>",
  ].join("");
}

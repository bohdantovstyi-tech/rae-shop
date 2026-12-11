// netlify/functions/utils/wfp-callback-fields.js
// Строга перевірка полів колбеку WFP, що входять у підпис, ДО перевірки HMAC.
//
// Навіщо: базові рядки підписів (колбек, ACK, Purchase) — це поля, склеєні через ";" без
// екранування, і всі вони підписуються одним ключем. Без перевірки формату атакувальник
// підбирає поля колбеку так, щоб його рядок буквально збігся з рядком, який сервер уже
// підписав для нього (ACK-відповідь або fallback-форма checkout), і отримує валідний
// підпис без секрету. Поле з ";" або не в тому форматі → тіло не від WFP → підпис невалідний.
//
// Формати звірено з документацією WFP (wiki.wayforpay.com/view/852102 — приклад колбеку,
// /en/view/852131 — статуси транзакцій).

import { WFP_CURRENCY } from "./validate-wfp.js";

export const ORDER_REFERENCE_PATTERN = /^RAE_\d{8}$/;

// Усі статуси з документації WFP. "inProcessing" у доці записано з малої літери,
// у реальних колбеках трапляється "InProcessing" — приймаємо обидва
export const WFP_TRANSACTION_STATUSES = Object.freeze([
  "InProcessing",
  "inProcessing",
  "WaitingAuthComplete",
  "Approved",
  "Pending",
  "Expired",
  "Refunded",
  "Voided",
  "Declined",
  "RefundInProcessing",
]);

// amount у колбеку — JSON-число (1547.36, 200) або рядок "200.00"
const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;
// reasonCode — числовий код відповіді WFP (1100, 1101, 4100…), буває і числом, і рядком
const REASON_CODE_PATTERN = /^\d{1,6}$/;
// authCode / cardPan можуть бути порожні (Declined, Expired); формат WFP не фіксує,
// тож лише обмежуємо довжину й забороняємо роздільник ";"
const FREE_FIELD_MAX_LENGTH = 64;

const s = (v) => (v == null ? "" : String(v));

// Повертає список назв полів, що не пройшли перевірку (без значень — їх у лог не пишемо).
// Порожній список = формат як у справжнього WFP-колбеку
export function validateCallbackFields(data = {}, { merchantAccount } = {}) {
  const invalid = [];

  // Налаштованого мерчанта немає (live без env) → жоден колбек не вважаємо валідним
  if (!merchantAccount || s(data.merchantAccount) !== merchantAccount) invalid.push("merchantAccount");
  if (!ORDER_REFERENCE_PATTERN.test(s(data.orderReference))) invalid.push("orderReference");
  if (!AMOUNT_PATTERN.test(s(data.amount)) || !(Number(data.amount) > 0)) invalid.push("amount");
  if (s(data.currency) !== WFP_CURRENCY) invalid.push("currency");
  if (!WFP_TRANSACTION_STATUSES.includes(s(data.transactionStatus))) invalid.push("transactionStatus");
  if (!REASON_CODE_PATTERN.test(s(data.reasonCode))) invalid.push("reasonCode");

  for (const field of ["authCode", "cardPan"]) {
    const value = s(data[field]);
    if (value.includes(";") || value.length > FREE_FIELD_MAX_LENGTH) invalid.push(field);
  }

  return invalid;
}

// Для логів: значення з тіла запиту обрізане (атакувальник контролює довжину)
export function truncateForLog(value, maxLength = 64) {
  const text = s(value);
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

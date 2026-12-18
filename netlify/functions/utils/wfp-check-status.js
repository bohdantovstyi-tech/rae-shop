// netlify/functions/utils/wfp-check-status.js
// CHECK_STATUS — запит статусу замовлення у WayForPay (лише читання).
// Дока: https://wiki.wayforpay.com/en/view/852117. Формат звірено на реальній sandbox-оплаті.
//
// Викликати лише для номера, підтвердженого токеном (utils/wfp-return-token.js).

import {
  normalizeReturnData,
  PENDING_TRANSACTION_STATUSES,
  REQUEST_ERROR_REASON_CODES,
  verifyReturnSignature,
} from "./wfp-return.js";
import { hmacMd5Hex } from "./wfp-signature.js";

const WFP_API_URL = "https://api.wayforpay.com/api";

// Покупець чекає на порожньому екрані, тож усе разом ≤ 5 с (ліміт функції Netlify — 10 с).
// Звичайна відповідь WFP — близько 0.5 с. Перша спроба не забирає весь бюджет, щоб після
// таймауту лишився час на другу
export const CHECK_STATUS_TIMING = Object.freeze({
  totalMs: 5000,
  firstAttemptMs: 3000,
  retryDelayMs: 700,
  minAttemptMs: 500, // коротшу другу спробу не починаємо
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Рядок підпису запиту: merchantAccount;orderReference
export function buildCheckStatusRequest({ merchantAccount, orderReference, secret }) {
  return {
    transactionType: "CHECK_STATUS",
    merchantAccount,
    orderReference,
    merchantSignature: hmacMd5Hex([merchantAccount, orderReference].join(";"), secret),
    apiVersion: 1,
  };
}

// Перевірка відповіді: формат полів, мерчант, валюта й підпис — як у колбеку, плюс той самий
// номер. Підписана відповідь про інше замовлення статусу нашого не доводить
export function verifyCheckStatusResponse(rawData, { merchantAccount, orderReference, secret }) {
  const data = normalizeReturnData(rawData);
  const { isSignatureValid, invalidFields } = verifyReturnSignature(data, { secret, merchantAccount });

  if (REQUEST_ERROR_REASON_CODES.includes(data.reasonCode)) {
    return { isSignatureValid, error: "wfp-error" };
  }
  if (!isSignatureValid) return { isSignatureValid, error: "invalid-signature", invalidFields };
  if (data.orderReference !== orderReference) return { isSignatureValid, error: "order-mismatch" };
  return { isSignatureValid, transactionStatus: data.transactionStatus };
}

async function requestStatus(params, timeoutMs) {
  try {
    const response = await fetch(WFP_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(buildCheckStatusRequest(params)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) return { error: "http", httpStatus: response.status };
    return verifyCheckStatusResponse(await response.json(), params);
  } catch (e) {
    // Лише тип: повідомлення SyntaxError містить уривок тіла відповіді
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return { error: "timeout" };
    if (e instanceof SyntaxError) return { error: "invalid-json" };
    return { error: "network" };
  }
}

// Повтор має сенс, лише коли за мить відповідь може стати іншою: тимчасовий збій або статус,
// який WFP ще не встиг оновити. Невалідний підпис чи фінальний статус не зміняться
function isRetryable({ error, httpStatus, transactionStatus }) {
  if (error === "http") return httpStatus >= 500 || httpStatus === 429;
  if (error) return error === "timeout" || error === "network";
  return PENDING_TRANSACTION_STATUSES.includes(transactionStatus);
}

// { transactionStatus } з перевіреної відповіді або { error }; ніколи не кидає.
// Щонайбільше дві спроби
export async function checkWfpStatus({ merchantAccount, orderReference, secret }, timing = CHECK_STATUS_TIMING) {
  const params = { merchantAccount, orderReference, secret };
  const deadline = Date.now() + timing.totalMs;

  const first = await requestStatus(params, timing.firstAttemptMs);
  const remainingMs = deadline - Date.now() - timing.retryDelayMs;
  if (!isRetryable(first) || remainingMs < timing.minAttemptMs) return { ...first, attempts: 1 };

  await sleep(timing.retryDelayMs);
  const second = await requestStatus(params, remainingMs);
  // Перевірений проміжний статус кращий за збій другої спроби
  const result = second.error && !first.error ? first : second;
  return { ...result, attempts: 2 };
}

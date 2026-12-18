// netlify/functions/wfp-return.js
// WayForPay — returnUrl («перехідник» на сторінку «Дякуємо»).
//
// Статична сторінка Webflow не прийме POST, яким WFP повертає покупця, і не знає статусу, тому:
// 1) якщо в тілі POST є дані з валідним підписом — беремо статус із них;
// 2) інакше (POST без придатних полів, GET) — якщо checkout підписав номер у ?r=…, питаємо
//    статус у WFP (CHECK_STATUS). Без валідного токена WFP не турбуємо;
// 3) відповідаємо 303 See Other: підтверджена відмова → головна без повідомлень, усе інше →
//    «Дякуємо» (статус невідомий — без параметрів). Корінь сайту — utils/site-origin.js.
//
// Стан замовлення не змінюємо й листів не шлемо — це робить лише колбек serviceUrl.
// Підпис, токен і значення полів у лог не пишемо (див. «оракул підпису» в docs/wayforpay.md).

import { parseCallbackBody } from "./utils/parse-callback-body.js";
import { ORDER_REFERENCE_PATTERN, WFP_TRANSACTION_STATUSES } from "./utils/wfp-callback-fields.js";
import { checkWfpStatus } from "./utils/wfp-check-status.js";
import { resolveMerchant, resolveWfpSecret } from "./utils/wfp-config.js";
import {
  buildReturnUrl,
  normalizeReturnData,
  REQUEST_ERROR_REASON_CODES,
  resolveCheckStatusOutcome,
  resolveReturnOutcome,
  RETURN_OUTCOME,
  verifyReturnSignature,
} from "./utils/wfp-return.js";
import { describeReturnRequest } from "./utils/wfp-return-diagnostics.js";
import { RETURN_TOKEN_PARAM, RETURN_TOKEN_STATE, verifyReturnParam } from "./utils/wfp-return-token.js";

const s = (v) => (v == null || typeof v === "object" ? "" : String(v));

// Редірект не кешується: результат залежить від тіла POST і поточного статусу у WFP
// Referrer-Policy на 303 діє на наступну навігацію: сторінка «Дякуємо» не отримає в
// document.referrer повний URL сторінки оплати WFP (а з ним — і теги аналітики)
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

// Тіло контролює відправник: у лог — лише значення з відомого формату, решта — позначка
const logReference = (v) => (v === "" || ORDER_REFERENCE_PATTERN.test(v) ? v : "<invalid>");
const logStatus = (v) => (v === "" || WFP_TRANSACTION_STATUSES.includes(v) ? v : "<invalid>");

// Завжди 303 на сайт: відмова → головна, решта → «Дякуємо»
function respond({ outcome, orderReference = "", isSignatureValid = false }) {
  return {
    statusCode: 303,
    headers: { ...NO_STORE, Location: buildReturnUrl({ outcome, orderReference, isSignatureValid }) },
    body: "",
  };
}

export async function handler(event) {
  try {
    return await handleReturn(event);
  } catch (err) {
    // Будь-який непередбачений збій → нейтральне «Дякуємо» без параметрів, не 500 зі стеком.
    // У лог лише тип помилки: повідомлення може містити дані з тіла запиту
    console.error("[wfp-return] Unexpected error:", s(err?.name) || "Error");
    return respond({ outcome: RETURN_OUTCOME.UNKNOWN });
  }
}

async function handleReturn(event) {
  const httpMethod = s(event?.httpMethod).toUpperCase();
  const isPost = httpMethod === "POST";

  const secret = resolveWfpSecret();
  const { merchantAccount } = resolveMerchant();
  if (!secret) {
    // Лише live без WFP_SECRET_KEY: ні підпис, ні токен не перевірити → «Дякуємо» без статусу
    console.error("[wfp-return] Missing WFP env var (live mode): WFP_SECRET_KEY");
  }

  // 1) Тіло POST
  let data = {};
  let isSignatureValid = false;
  let signatureLog = {};
  if (isPost) {
    // Вкладені об'єкти й масиви → "" (див. normalizeReturnData): далі лише рядки
    data = normalizeReturnData(parseCallbackBody(event));
    const verification = verifyReturnSignature(data, { secret, merchantAccount });
    isSignatureValid = verification.isSignatureValid;
    signatureLog = { signaturePresent: verification.signaturePresent, invalidFields: verification.invalidFields };
  }

  let orderReference = s(data.orderReference);
  let transactionStatus = s(data.transactionStatus);
  // Підписаний збій запиту (напр. 1112 Duplicate order ID) — не доказ відмови: питаємо WFP
  const isBodyUsable = isSignatureValid && !REQUEST_ERROR_REASON_CODES.includes(data.reasonCode);
  let outcome = resolveReturnOutcome({ httpMethod, isSignatureValid: isBodyUsable, transactionStatus });
  let statusSource = isBodyUsable ? "body" : "none";

  // 2) CHECK_STATUS — лише без придатного тіла і лише з валідним токеном
  const token = verifyReturnParam(event?.queryStringParameters?.[RETURN_TOKEN_PARAM], secret);
  let checkStatus;
  if (!isBodyUsable && (isPost || httpMethod === "GET") && token.state === RETURN_TOKEN_STATE.VALID) {
    orderReference = token.orderReference;
    checkStatus = await checkWfpStatus({ merchantAccount, orderReference, secret });
    transactionStatus = s(checkStatus.transactionStatus);
    outcome = resolveCheckStatusOutcome(transactionStatus);
    if (outcome !== RETURN_OUTCOME.UNKNOWN) statusSource = "check-status";
  }

  console.log("[wfp-return]", {
    method: httpMethod,
    orderReference: logReference(orderReference),
    transactionStatus: logStatus(transactionStatus),
    isSignatureValid, // підпис тіла POST; підпис відповіді WFP — у checkStatus
    ...(isPost && !isSignatureValid ? signatureLog : {}),
    tokenState: token.state,
    statusSource,
    ...(checkStatus ? { checkStatus } : {}),
    outcome,
    request: describeReturnRequest(event),
  });

  return respond({ outcome, orderReference, isSignatureValid: statusSource !== "none" });
}

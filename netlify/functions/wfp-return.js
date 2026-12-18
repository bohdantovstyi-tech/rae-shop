// netlify/functions/wfp-return.js
// WayForPay — returnUrl («перехідник» на «Дякуємо» або сторінка «Оплата не пройшла»).
//
// Після оплати WFP повертає покупця на returnUrl методом POST з полями транзакції.
// Статична сторінка Webflow POST не прийме й статусу не знає, тому:
// 1) розбираємо тіло (той самий парсер, що й у колбеку);
// 2) перевіряємо формат полів і підпис тим самим секретом, що й колбек (utils/wfp-config.js);
// 3) відмова з валідним підписом → 200 і сторінка «Оплата не пройшла» від самої функції;
//    усе інше → 303 See Other на «Дякуємо». Корінь сайту (прод чи staging) — utils/site-origin.js.
//
// Стан замовлення не змінюємо й листів не шлемо — це робить лише колбек serviceUrl.
// Підпис і сирі поля в лог не пишемо (див. «оракул підпису» в docs/wayforpay.md).

import { parseCallbackBody } from "./utils/parse-callback-body.js";
import { truncateForLog } from "./utils/wfp-callback-fields.js";
import { resolveMerchant, resolveWfpSecret } from "./utils/wfp-config.js";
import {
  buildPaymentFailedHtml,
  buildThankYouUrl,
  normalizeReturnData,
  resolveReturnOutcome,
  RETURN_OUTCOME,
  verifyReturnSignature,
} from "./utils/wfp-return.js";

const s = (v) => (v == null || typeof v === "object" ? "" : String(v));

// Редірект і сторінка відмови не кешуються: результат залежить від тіла POST
// Referrer-Policy на 303 діє на наступну навігацію: сторінка «Дякуємо» не отримає в
// document.referrer повний URL сторінки оплати WFP (а з ним — і теги аналітики)
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

// Відповідь за результатом: FAILED → власна сторінка, решта → 303 на «Дякуємо»
function respond({ outcome, orderReference = "", isSignatureValid = false }) {
  if (outcome === RETURN_OUTCOME.FAILED) {
    return {
      statusCode: 200,
      headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" },
      body: buildPaymentFailedHtml(),
    };
  }

  return {
    statusCode: 303,
    headers: { ...NO_STORE, Location: buildThankYouUrl({ outcome, orderReference, isSignatureValid }) },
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

function handleReturn(event) {
  const httpMethod = s(event?.httpMethod).toUpperCase();
  const isPost = httpMethod === "POST";

  let data = {};
  let isSignatureValid = false;
  let signatureLog = {};

  if (isPost) {
    // Вкладені об'єкти й масиви → "" (див. normalizeReturnData): далі лише рядки
    data = normalizeReturnData(parseCallbackBody(event));

    const secret = resolveWfpSecret();
    if (!secret) {
      // Лише live без WFP_SECRET_KEY: підпис не перевірити → нейтральне «Дякуємо» без статусу
      console.error("[wfp-return] Missing WFP env var (live mode): WFP_SECRET_KEY");
    }

    const verification = verifyReturnSignature(data, {
      secret,
      merchantAccount: resolveMerchant().merchantAccount,
    });
    isSignatureValid = verification.isSignatureValid;
    signatureLog = { signaturePresent: verification.signaturePresent, invalidFields: verification.invalidFields };
  }

  const orderReference = s(data.orderReference);
  const transactionStatus = s(data.transactionStatus);
  const outcome = resolveReturnOutcome({ httpMethod, isSignatureValid, transactionStatus });

  // Значення з тіла обрізаємо: їхню довжину контролює відправник
  console.log("[wfp-return]", {
    method: httpMethod,
    orderReference: truncateForLog(orderReference),
    transactionStatus: truncateForLog(transactionStatus),
    isSignatureValid,
    ...(isPost && !isSignatureValid ? signatureLog : {}),
    outcome,
  });

  return respond({ outcome, orderReference, isSignatureValid });
}

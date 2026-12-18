// netlify/functions/utils/wfp-return-token.js
// Підписаний номер замовлення в returnUrl: …/wfp-return/RAE_12345678.<токен>
//
// WFP повертає покупця без придатних полів транзакції (реальна оплата 2026-12-18), тож
// wfp-return сам питає статус у WFP (utils/wfp-check-status.js). Токен доводить, що номер
// видав наш checkout: без нього будь-хто перебирав би номери й навантажував API WFP.
// Доступу до оплати чи даних покупця токен не дає — лише до статусу одного замовлення.
//
// Саме шлях, а не ?r=…: Netlify дописує query запиту до Location, якщо в ній немає свого, і номер
// з токеном опинявся в адресі сайту (і в аналітиці) після відмови. ?r=… ще читаємо — для оплат,
// розпочатих до деплою цієї зміни.

import crypto from "crypto";
import { ORDER_REFERENCE_PATTERN } from "./wfp-callback-fields.js";
import { safeEqual } from "./wfp-signature.js";

export const RETURN_TOKEN_PARAM = "r";

// HMAC-SHA256 і власний префікс, хоча ключ той самий, що й для підписів WFP (HMAC-MD5):
// токен ніколи не збігається з підписом WFP і не годиться як «оракул» (docs/wayforpay.md)
const TOKEN_DOMAIN_PREFIX = "rae-return:v1:";

// 32 байти SHA-256 у base64url без "=" — рівно 43 символи
const RETURN_PARAM_PATTERN = /^(RAE_\d{8})\.([A-Za-z0-9_-]{43})$/;

export const RETURN_TOKEN_STATE = Object.freeze({
  MISSING: "missing", // токена немає
  MALFORMED: "malformed", // не той формат (зокрема якщо WFP дописав щось до адреси)
  INVALID: "invalid", // формат правильний, підпис ні (підробка, інший секрет/режим)
  VALID: "valid",
});

function signOrderReference(orderReference, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${TOKEN_DOMAIN_PREFIX}${orderReference}`, "utf8")
    .digest("base64url");
}

// Значення токена. Підписуємо лише номер у форматі магазину
export function createReturnParam(orderReference, secret) {
  if (!secret) throw new Error("Missing secret for return token");
  if (!ORDER_REFERENCE_PATTERN.test(orderReference)) throw new Error("Invalid orderReference for return token");
  return `${orderReference}.${signOrderReference(orderReference, secret)}`;
}

// { state, orderReference }: orderReference непорожній лише для VALID
export function verifyReturnParam(param, secret) {
  if (param == null || param === "") return { state: RETURN_TOKEN_STATE.MISSING, orderReference: "" };

  const match = typeof param === "string" ? RETURN_PARAM_PATTERN.exec(param) : null;
  if (!match) return { state: RETURN_TOKEN_STATE.MALFORMED, orderReference: "" };

  const [, orderReference, token] = match;
  if (!secret || !safeEqual(signOrderReference(orderReference, secret), token)) {
    return { state: RETURN_TOKEN_STATE.INVALID, orderReference: "" };
  }
  return { state: RETURN_TOKEN_STATE.VALID, orderReference };
}

// Токен із запиту: останній сегмент після /wfp-return/, інакше старий ?r=…
export function readReturnParam(event) {
  const [, fromPath] = /\/wfp-return\/([^/]+)\/?$/.exec(String(event?.path ?? "")) || [];
  return fromPath ?? event?.queryStringParameters?.[RETURN_TOKEN_PARAM];
}

// WFP_RETURN_URL + /<токен>, зі збереженням наявного query. Повернення не варте зірваної оплати:
// якщо env — не URL, лишаємо його як є, без токена
export function buildSignedReturnUrl(returnUrl, orderReference, secret) {
  if (!returnUrl) return "";
  try {
    const url = new URL(returnUrl);
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${createReturnParam(orderReference, secret)}`;
    return url.toString();
  } catch (e) {
    console.error("[checkout] Cannot sign WFP_RETURN_URL, using it as is:", e?.name || "Error");
    return returnUrl;
  }
}

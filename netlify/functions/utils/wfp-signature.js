// netlify/functions/utils/wfp-signature.js
// Базові рядки підпису WayForPay + HMAC-MD5 + перемикач live/test-секрету.
//
// Винесено в чисті функції, щоб checkout.js і wfp-callback.js рахували підпис
// однією й тією ж логікою і щоб її можна було покрити юніт-тестами.

import crypto from "crypto";

// Безпечний String: null/undefined -> ""
const s = (v) => (v == null ? "" : String(v));

// Рядок підпису Purchase-запиту. Порядок полів заданий докою WFP і не обговорюється:
// merchantAccount;merchantDomainName;orderReference;orderDate;amount;currency;
//   <усі productName>;<усі productCount>;<усі productPrice>
//
// УВАГА: спочатку counts, потім prices. Переплутати їх легко, а WFP у відповідь
// просто відмовляє без пояснення причини.
//
// serviceUrl і returnUrl у підпис НЕ входять.
export function buildPurchaseBaseString({
  merchantAccount,
  merchantDomainName,
  orderReference,
  orderDate,
  amount,
  currency,
  productName = [],
  productCount = [],
  productPrice = [],
}) {
  return [
    s(merchantAccount),
    s(merchantDomainName),
    s(orderReference),
    s(orderDate),
    s(amount),
    s(currency),
    ...productName.map(s),
    ...productCount.map(s),
    ...productPrice.map(s),
  ].join(";");
}

// Рядок підпису вхідного serviceUrl-колбеку:
// merchantAccount;orderReference;amount;currency;authCode;cardPan;transactionStatus;reasonCode
export function buildCallbackBaseString(data = {}) {
  return [
    s(data.merchantAccount),
    s(data.orderReference),
    s(data.amount),
    s(data.currency),
    s(data.authCode),
    s(data.cardPan),
    s(data.transactionStatus),
    s(data.reasonCode),
  ].join(";");
}

// Рядок підпису ACK-відповіді, яку ми повертаємо WFP: orderReference;status;time
export function buildAckBaseString(orderReference, status, time) {
  return [s(orderReference), s(status), s(time)].join(";");
}

// Порівняння підписів за сталий час (crypto.timingSafeEqual), щоб час відповіді
// не підказував, скільки символів підпису збіглося. Різна довжина → false
export function safeEqual(a, b) {
  const bufferA = Buffer.from(s(a));
  const bufferB = Buffer.from(s(b));
  return bufferA.length === bufferB.length && crypto.timingSafeEqual(bufferA, bufferB);
}

export function hmacMd5Hex(message, secret) {
  return crypto.createHmac("md5", secret).update(message, "utf8").digest("hex");
}

// resolveWfpSecret переїхав у ./wfp-config.js разом з рештою логіки вибору
// мерчанта й режиму. Ре-експорт лишено, щоб не було двох різних шляхів імпорту.
export { resolveWfpSecret } from "./wfp-config.js";

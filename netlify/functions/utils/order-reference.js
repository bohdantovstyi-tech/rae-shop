// netlify/functions/utils/order-reference.js
// Номер замовлення генерує лише сервер; значення з браузера ігнорується.
// Формат Rae: префікс магазину + "_" + 8 випадкових цифр (напр. "RAE_48213907").
// Префікс зменшує ризик збігу з іншими магазинами на тому ж мерчанті WFP.
// Перевірка на збіг — у checkout.js через saveOrderWithUniqueReference (Netlify Blobs, onlyIfNew).

import crypto from "crypto";

export const ORDER_REFERENCE_PREFIX = "RAE";
export const ORDER_REFERENCE_DIGITS = 8;

export function generateOrderReference(
  prefix = ORDER_REFERENCE_PREFIX,
  digits = ORDER_REFERENCE_DIGITS
) {
  const min = 10 ** (digits - 1);
  const number = crypto.randomInt(min, 10 ** digits);
  return `${prefix}_${number}`;
}

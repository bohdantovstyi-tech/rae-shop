// Перевірка типів/діапазонів payload перед підписом WayForPay.
// Джерело правди про товари тут відсутнє (немає серверного каталогу цін) —
// ця перевірка ловить некоректні/неузгоджені дані, а не підміну ціни товару.
// Деталі й план закриття — docs/prod-checklist.md, розділ 0 (серверна перевірка цін).

// Валюта магазину — лише UAH (рішення замовника, 2026-12-18); має збігатися з WFP_CURRENCY у
// public/app.js. Інша валюта → 400, а не тиха заміна на UAH: amount рахується у валюті запиту,
// тож підміна змінила б суму оплати в рази. USD теж 400 навмисно: його шле старий app.js з кешу
// браузера, разом із доларовими цінами.
// Не плутати з merchant-полями (їх клієнт не має слати і вони ігноруються мовчки).
export const WFP_CURRENCY = "UAH";
export const ALLOWED_CURRENCIES = [WFP_CURRENCY];

// Роздільник полів у базовому рядку підпису WFP. Значення з ";" зсуває поля в рядку і дає
// змогу підібрати тіло колбеку під уже виданий підпис (див. utils/wfp-callback-fields.js)
const SIGNATURE_SEPARATOR = ";";

export function validateWfpPayload(wfp) {
  const errors = [];

  const amount = Number(wfp.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    errors.push("amount must be a positive number");
  }

  if (!ALLOWED_CURRENCIES.includes(wfp.currency)) {
    errors.push(`currency must be one of: ${ALLOWED_CURRENCIES.join(", ")}`);
  }

  // orderDate — unix-секунди (unixSeconds() у app.js); іде в підпис як є
  if (!/^\d{1,12}$/.test(String(wfp.orderDate ?? ""))) {
    errors.push("orderDate must be unix seconds");
  }

  (wfp.productName || []).forEach((name, i) => {
    const text = String(name ?? "");
    if (text.trim() === "") {
      errors.push(`productName[${i}] must be a non-empty string`);
    } else if (text.includes(SIGNATURE_SEPARATOR)) {
      errors.push(`productName[${i}] must not contain ";"`);
    }
  });

  let pricesSum = 0;
  (wfp.productPrice || []).forEach((price, i) => {
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) {
      errors.push(`productPrice[${i}] must be a positive number`);
    }
    const count = Number((wfp.productCount || [])[i]);
    if (Number.isFinite(p) && Number.isFinite(count)) {
      pricesSum += p * count;
    }
  });

  (wfp.productCount || []).forEach((count, i) => {
    const c = Number(count);
    if (!Number.isInteger(c) || c <= 0) {
      errors.push(`productCount[${i}] must be a positive integer`);
    }
  });

  if (errors.length === 0 && Math.abs(pricesSum - amount) > 0.01) {
    errors.push("amount does not match sum(productPrice × productCount)");
  }

  return errors;
}

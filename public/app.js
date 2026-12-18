// cart script for webflow + wayforpay (Purchase)
//
// Увесь файл — одна IIFE: глобальних функцій немає. Назовні виставляється лише
// window.RaeCartUtils (чисті функції й константи) — його імпортує test/app-utils.test.js.
// DOM-логіка живе в Webflow.push(...): у тесті window.Webflow — звичайний масив,
// тож колбек лише стає в чергу й не виконується.
(function () {
"use strict";

// ==============================
// КОНСТАНТИ
// ==============================
// WayForPay. merchant-поля, секрет, orderReference, apiVersion і serviceUrl/returnUrl
// визначає лише бекенд — тут їх немає й бути не повинно.
// Валюта оплати — UAH, має збігатися з WFP_CURRENCY у netlify/functions/utils/validate-wfp.js
// (інша → 400). Конвертації немає: ціни в data-price мають бути в гривнях.
const WFP_CURRENCY = "UAH";
const WFP_DEFAULT_PSP = "card";
const WFP_PAYMENT_SYSTEMS = "card;googlePay;applePay";
const WFP_DELIVERY_LIST = "nova;nova_pl;other";

const CART_STORAGE_KEY = "cart";
// Сторінка «Дякуємо»: останнє повернення з оплати зберігаємо в sessionStorage (лише ця вкладка),
// щоб після перезавантаження номер і стан лишились видимими, а кошик не очищався вдруге.
const RETURN_STORAGE_KEY = "rae_last_return";
const RETURN_ORDER_PATTERN = /^RAE_\d{8}$/;
const RETURN_STATUSES = Object.freeze(["approved", "pending"]);
const CART_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 дні

// Таймаут однієї спроби checkout-запиту. З 2 повторами й паузами 0.8 + 1.6 с покупець
// у найгіршому випадку чекає ~32 с, після чого бачить повідомлення про помилку.
const CHECKOUT_TIMEOUT_MS = 10000;
const CHECKOUT_RETRIES = 2;
const CHECKOUT_RETRY_BASE_DELAY_MS = 800;

// ==============================
// ЧИСТІ ФУНКЦІЇ (покриті test/app-utils.test.js)
// ==============================

// Ціна з data-price: лишаємо цифри й крапку, округлюємо до центів.
// "1250" -> 1250, "1250.50" -> 1250.5, "$1,250.00" -> 1250. Невалідна або <= 0 -> NaN.
function parsePrice(rawPrice) {
  const cleaned = String(rawPrice ?? "").replace(/[^\d.]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return NaN;
  const price = Math.round(parseFloat(cleaned) * 100) / 100;
  return price > 0 ? price : NaN;
}

function toMoney(value) {
  // 100 -> "100.00", 547.3 -> "547.30"
  const n = Number(value || 0);
  return n.toFixed(2);
}

// Сума кошика, округлена до центів (щоб не тягнути артефакти float у UI)
function cartTotal(cart) {
  if (!Array.isArray(cart)) return 0;
  // toSafeNumber: нечислові/підмінені значення з localStorage дають 0, а не NaN у сумі
  const total = cart.reduce(
    (sum, item) => (item && typeof item === "object" ? sum + toSafeNumber(item.price) * toCount(item.cnt) : sum),
    0
  );
  return Math.round(total * 100) / 100;
}

// Кількість товарів у кошику: не масив -> 0. Кількість кожної позиції — через toCount
// (та сама нормалізація, що в рядку кошика й сумі): "2" -> 2, 1.7 -> 1, від'ємне/сміття -> 0.
function cartItemCount(cart) {
  if (!Array.isArray(cart)) return 0;
  return cart.reduce((sum, item) => {
    return item && typeof item === "object" ? sum + toCount(item.cnt) : sum;
  }, 0);
}

// Нормалізація значення опції (колір/матеріал) — та сама, що в inline-скрипті
// Products Template у Webflow: trim, lowercase, пробіли -> "-".
// "Orange Flame" -> "orange-flame". null/undefined -> "".
function normalizeOptionValue(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, "-");
}

// Зображення варіанта: перший кандидат {color, material, src}, у якого нормалізовані
// color і material збігаються з вибраними. Немає збігу, порожній вибір або порожній src
// -> fallback. Кандидати йдуть у порядку DOM, тож «перший» = головне зображення.
function pickVariantImage(candidates, color, material, fallback) {
  const wantedColor = normalizeOptionValue(color);
  const wantedMaterial = normalizeOptionValue(material);
  if (!wantedColor || !wantedMaterial || !Array.isArray(candidates)) return fallback;

  const match = candidates.find(
    (candidate) =>
      candidate &&
      candidate.src &&
      normalizeOptionValue(candidate.color) === wantedColor &&
      normalizeOptionValue(candidate.material) === wantedMaterial
  );
  return match ? match.src : fallback;
}

// Посилання на сторінку товару з вибраним варіантом: додає/замінює `color` і `material`
// у query (формат inline-скрипта Products Template: ?color=orange-flame&material=gloss,
// значення нормалізуються як normalizeOptionValue). Інші параметри й hash зберігаються,
// відносність посилання теж. Порожні значення не додаються; порожнє посилання — як є.
// Без URL-класу: він не вміє відносні шляхи без base.
function buildProductVariantUrl(productPageLink, colorValue, materialValue) {
  if (typeof productPageLink !== "string" || !productPageLink.trim()) return productPageLink;
  const color = normalizeOptionValue(colorValue);
  const material = normalizeOptionValue(materialValue);
  if (!color && !material) return productPageLink;

  const hashIndex = productPageLink.indexOf("#");
  const hash = hashIndex >= 0 ? productPageLink.slice(hashIndex) : "";
  const beforeHash = hashIndex >= 0 ? productPageLink.slice(0, hashIndex) : productPageLink;
  const queryIndex = beforeHash.indexOf("?");
  const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : "";

  const decodeKey = (raw) => {
    try {
      return decodeURIComponent(raw.replace(/\+/g, " "));
    } catch {
      return raw;
    }
  };
  const kept = query.split("&").filter((pair) => {
    if (!pair) return false;
    const key = decodeKey(pair.split("=")[0]);
    return !((key === "color" && color) || (key === "material" && material));
  });
  if (color) kept.push(`color=${encodeURIComponent(color)}`);
  if (material) kept.push(`material=${encodeURIComponent(material)}`);
  return `${path}?${kept.join("&")}${hash}`;
}

// Посилання на сторінку товару для позиції кошика: data-product-page, а якщо воно порожнє
// або відсутнє й це картка самого товару (є радіо варіантів) — поточний шлях без query/hash.
// Каталожна картка без data-product-page лишається з порожнім посиланням, як було.
function resolveProductPageLink(dataLink, pathname, isProductPage) {
  const link = typeof dataLink === "string" ? dataLink.trim() : "";
  if (link) return link;
  const path = typeof pathname === "string" ? pathname.trim() : "";
  return isProductPage && path ? path : "";
}

// Екранування для підстановки в HTML-атрибут/текст (кошик у localStorage — недовірені дані).
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Безпечний href: лише http(s), відносні шляхи (не //host), #, ?; javascript:/data:/vbscript: -> "#".
function safeHref(link) {
  const value = String(link ?? "").trim();
  // керуючі символи й пробіли всередині схеми ("java\tscript:") відсікаємо перед перевіркою
  const probe = value.replace(/[\u0000-\u0020]/g, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(probe);
  if (scheme && !/^https?$/i.test(scheme[1])) return "#";
  // protocol-relative (//host) і /\host браузер трактує як чужий абсолютний URL
  if (/^[/\\]{2}/.test(probe)) return "#";
  return value;
}

// Безпечний src для <img>: та сама політика, що й safeHref (лише http(s) і відносні шляхи).
// Нерядок, порожнє, javascript:/data:/vbscript:, protocol-relative -> "" (атрибут src не виводиться).
function safeImgSrc(value) {
  if (typeof value !== "string") return "";
  const href = safeHref(value);
  // "#" (небезпечне або буквальне) для зображення не має сенсу -> без src
  return href === "#" ? "" : href.trim();
}

// Текст для підстановки в HTML: лише рядки й скінченні числа, решта (null, обʼєкти, масиви,
// булеві) -> "". Екранування — окремо, через escapeHtml.
function toText(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

// Число з недовіреного значення: скінченне число або числовий рядок, інакше 0.
function toSafeNumber(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

// Кількість: ціле >= 0, інакше 0.
function toCount(value) {
  return Math.max(0, Math.floor(toSafeNumber(value)));
}

// HTML однієї позиції кошика. ВСІ значення з localStorage екрануються або приводяться до числа;
// класи й структура розмітки — контракт із Webflow-стилями (docs/dom-hooks.md), не змінювати.
function buildCartItemHtml(item, index) {
  const data = item && typeof item === "object" ? item : {};
  const text = (value) => escapeHtml(toText(value));
  const imgTag = (src, className, extra = "") => {
    const safeSrc = safeImgSrc(src);
    return `<img${safeSrc ? ` src="${escapeHtml(safeSrc)}"` : ""}${extra} class="${className}">`;
  };

  const material = text(data.material);
  const materialBlock = material
    ? `<div>|</div><div class="cart-product-material-wr flex-wrap"><div>${material}</div></div>`
    : "";

  // Посилання на товар із вибраним варіантом (старі позиції без colorValue/materialValue — як було)
  const productHref = escapeHtml(
    safeHref(buildProductVariantUrl(toText(data.productPageLink), toText(data.colorValue), toText(data.materialValue)))
  );
  const safeIndex = Number.isInteger(index) && index >= 0 ? index : 0;
  // Доступні імена кнопок +/− (div у шаблоні): роль, фокус і підпис із назвою позиції
  const nameText = text(data.name);
  const btnA11y = (action) =>
    `role="button" tabindex="0" aria-label="${action}${nameText ? `: ${nameText}` : ""}"`;

  return `
          <div class="summary-product" data-index="${safeIndex}">
            <a class="sum-image-wrap" href="${productHref}" aria-label="${nameText ? `${nameText} — відкрити товар` : "Відкрити товар"}">
              ${imgTag(data.imgSrc, "product-min-image", ' loading="lazy" alt=""')}
            </a>
            <div class="sum-info">
              <div class="sum-col">
                <div class="sum-product-name">${text(data.name)}</div>
                <div class="cart-product-info flex-wrap">
                  <div class="flex-wrap">
                    <div class="cart-product-color">
                      ${imgTag(data.colorSample, "cart-product-img")}
                    </div>
                    <div class="cart-product-size-wr flex-wrap">
                      <div class="cart-product-height">${text(data.height)}</div>
                      <div class="cart-product-size-text">х</div>
                      <div class="cart-product-radius">${text(data.radius)}</div>
                    </div>
                    <div>CM</div>
                  </div>
                  ${materialBlock}
                </div>
              </div>
              <div class="sum-col is-02">
                <div class="flex-wrap">
                  <div class="quantity-wrap">
                    <div class="minus-btn" ${btnA11y("Зменшити кількість")}><div>-</div></div>
                    <p class="cart-quantity-text">
                      (
                      <span class="quantity">${toCount(data.cnt)}</span>
                      )
                    </p>
                    <div class="plus-btn" ${btnA11y("Збільшити кількість")}><div>+</div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        `;
}

// Підпис перемикача кошика: з кількістю товарів, коли кошик не порожній
function cartToggleLabel(count) {
  const total = toCount(count);
  return total >= 1 ? `Відкрити кошик, товарів: ${total}` : "Відкрити кошик";
}

function composeProductName(item) {
  const data = item && typeof item === "object" ? item : {};
  const height = toText(data.height);
  const radius = toText(data.radius);
  const size = height && radius ? `${height}x${radius} CM` : "";
  const parts = [data.name, data.material, data.color].map(toText).concat(size).filter(Boolean);
  // WFP має ліміт довжини назви товару — підстраховуємось обрізанням
  return parts.join(", ").slice(0, 255);
}

function mapCartToWfpArrays(cart) {
  // однаковий порядок для всіх масивів — критично для підпису
  const productName = [];
  const productPrice = [];
  const productCount = [];

  cart.forEach((item) => {
    productName.push(composeProductName(item));
    productPrice.push(toMoney(item.price));
    productCount.push(String(toCount(item.cnt)));
  });

  return { productName, productPrice, productCount };
}

function unixSeconds(date = new Date()) {
  return Math.floor(date.getTime() / 1000);
}

// Payload для checkout-функції. БЕЗ merchant-полів, підпису, orderReference, apiVersion,
// serviceUrl і returnUrl — усе це додає бекенд (env / генерація на сервері)
function buildWfpPayload(cart) {
  const { productName, productPrice, productCount } = mapCartToWfpArrays(cart);

  return {
    language: "EN",

    orderDate: unixSeconds(),
    amount: toMoney(cartTotal(cart)),
    currency: WFP_CURRENCY,

    productName,
    productPrice,
    productCount,

    defaultPaymentSystem: WFP_DEFAULT_PSP,
    paymentSystems: WFP_PAYMENT_SYSTEMS,
    deliveryList: WFP_DELIVERY_LIST,
  };
}

// ---- Сторінка «Дякуємо» (повернення з оплати: ?order=RAE_12345678&status=approved|pending) ----

// Перевірені параметри повернення з рядка запиту: невалідне -> порожній рядок.
function parseReturnParams(search) {
  let params;
  try {
    params = new URLSearchParams(typeof search === "string" ? search : "");
  } catch {
    params = new URLSearchParams("");
  }
  const order = (params.get("order") || "").trim();
  const status = (params.get("status") || "").trim().toLowerCase();
  return {
    orderReference: RETURN_ORDER_PATTERN.test(order) ? order : "",
    status: RETURN_STATUSES.includes(status) ? status : "",
  };
}

// Адреса без order/status: інші параметри й їх кодування лишаються як є.
function stripReturnParams(search) {
  if (typeof search !== "string") return "";
  const decodeKey = (raw) => {
    try {
      return decodeURIComponent(raw.replace(/\+/g, " "));
    } catch {
      return raw;
    }
  };
  const kept = search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => {
      if (!pair) return false;
      const key = decodeKey(pair.split("=")[0]);
      return key !== "order" && key !== "status";
    });
  return kept.length ? `?${kept.join("&")}` : "";
}

// Запис із sessionStorage -> {orderReference, status, cleared} або null (сміття, невалідні значення).
function parseStoredReturn(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    const orderReference = typeof data.orderReference === "string" ? data.orderReference : "";
    const status = typeof data.status === "string" ? data.status : "";
    if (!RETURN_ORDER_PATTERN.test(orderReference) || !RETURN_STATUSES.includes(status)) return null;
    return { orderReference, status, cleared: data.cleared === true };
  } catch {
    return null;
  }
}

// Що показати на сторінці «Дякуємо».
// params — {orderReference, status} з адреси (вже перевірені), stored — запис із sessionStorage.
// Повертає {state: approved|pending|unknown, orderReference, clearCart, record}:
// - валідна пара з адреси -> стан зі status; кошик чистимо лише для approved і лише якщо цей
//   номер ще не позначений як «кошик очищено» (повторне відкриття того ж посилання);
// - немає параметрів, але є запис -> показуємо його, кошик НЕ чіпаємо (перезавантаження);
// - нічого немає (прямий захід) або status без валідного номера -> unknown, кошик не чіпаємо.
function resolveReturnView(params, stored) {
  const orderReference = params && typeof params.orderReference === "string" ? params.orderReference : "";
  const status = params && typeof params.status === "string" ? params.status : "";
  if (RETURN_ORDER_PATTERN.test(orderReference) && RETURN_STATUSES.includes(status)) {
    const alreadyCleared = Boolean(stored && stored.orderReference === orderReference && stored.cleared);
    const clearCart = status === "approved" && !alreadyCleared;
    return {
      state: status,
      orderReference,
      clearCart,
      record: { orderReference, status, cleared: status === "approved" && (clearCart || alreadyCleared) },
    };
  }
  if (stored) {
    return { state: stored.status, orderReference: stored.orderReference, clearCart: false, record: stored };
  }
  return { state: "unknown", orderReference: "", clearCart: false, record: null };
}

// Кошик у localStorage (TTL 3 дні)
function setCartWithExpiry(cart) {
  // currency: ціни кошика прив'язані до валюти оплати; запис в іншій валюті (або старий без поля) не читаємо
  const data = { items: cart, savedAt: Date.now(), currency: WFP_CURRENCY };
  localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(data));
}

// Нормалізація позицій кошика з localStorage: лише обʼєкти з назвою, ціною > 0 і кількістю >= 1;
// price/cnt приводяться до чисел (toSafeNumber/toCount). Решта (null, рядки, сміття) відкидається,
// тож addToCart, +/−, checkout і рендер отримують лише валідні позиції.
function normalizeCartItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map((item) => ({ ...item, price: toSafeNumber(item.price), cnt: toCount(item.cnt) }))
    .filter((item) => toText(item.name).trim() !== "" && item.price > 0 && item.cnt >= 1);
}

function getCartWithExpiry() {
  const dataStr = localStorage.getItem(CART_STORAGE_KEY);
  if (!dataStr) return [];
  try {
    const data = JSON.parse(dataStr);
    const savedAt = data ? data.savedAt : NaN;
    // savedAt має бути скінченним числом, не з майбутнього й не старшим за TTL
    if (!Number.isFinite(savedAt) || savedAt <= 0 || savedAt > Date.now() || Date.now() - savedAt > CART_TTL_MS) {
      localStorage.removeItem(CART_STORAGE_KEY);
      return [];
    }
    // Валюта запису != валюті оплати (зокрема старий запис без поля): ціни були в іншій валюті,
    // оформлювати їх у поточній не можна — видаляємо, як прострочений.
    if (data.currency !== WFP_CURRENCY) {
      localStorage.removeItem(CART_STORAGE_KEY);
      return [];
    }
    return normalizeCartItems(data.items);
  } catch (e) {
    console.error("Помилка читання кошика:", e);
    localStorage.removeItem(CART_STORAGE_KEY);
    return [];
  }
}

// fetch з повторами (пауза росте вдвічі) і таймаутом на кожну спробу.
// 4xx НЕ повторюються — це помилка запиту, повтор дасть той самий результат.
// Таймаут (abort) вважається тимчасовим збоєм і повторюється.
async function fetchWithRetry(
  url,
  options = {},
  {
    retries = CHECKOUT_RETRIES,
    baseDelayMs = CHECKOUT_RETRY_BASE_DELAY_MS,
    timeoutMs = CHECKOUT_TIMEOUT_MS,
  } = {}
) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // власний signal з options не перетираємо
      const res = await fetch(url, { signal: controller.signal, ...options });
      if (res.ok || (res.status >= 400 && res.status < 500)) {
        return res;
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    } finally {
      clearTimeout(timeoutId);
    }

    if (attempt < retries) {
      const delay = baseDelayMs * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

// Зони вмісту кошика: клік у них (на мобайлі) НЕ закриває модалку. Усе інше всередині
// <dialog> (.cart-wrap, .order-summary, порожня частина #cart-container, .cart-close-btn-wr) —
// це розтягнуті на весь екран обгортки, тобто візуально «оверлей».
const CART_CONTENT_SELECTOR = [
  ".summary-product",
  ".cart-bottom",
  ".checkout-button",
  ".checkout-button-empty",
  ".cart-inner-empty-text",
  ".cart-inner-empty-wrap",
].join(", ");

// Чи закривати кошик за кліком усередині <dialog>.
// target === dialog (backdrop) закриває завжди. На мобайлі (isMobile) оверлей — це ще й
// «порожні» обгортки панелі, тож закриваємо, якщо клік не влучив у зону вмісту.
// На десктопі клік у панелі нічого не закриває.
// closest() працює й на відʼєднаному вузлі (кошик перерендерюється через innerHTML).
function shouldCloseCartOnClick(target, dialog, isMobile) {
  if (!target || !dialog) return false;
  if (target === dialog) return true;
  if (!isMobile) return false;
  if (typeof target.closest !== "function") return false;
  return !target.closest(CART_CONTENT_SELECTOR);
}

// Клавіші, що означають навігацію з клавіатури (показуємо кільце фокусу): Tab, Enter, Space, стрілки,
// Esc, Home/End, PageUp/PageDown. Самі модифікатори (Shift/Ctrl/Alt/Meta) і літери — ні.
const KEYBOARD_NAV_KEYS = Object.freeze([
  "Tab", "Enter", " ", "Spacebar", "Escape", "Esc",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown",
]);
const KEYBOARD_MODALITY_CLASS = "rae-kbd";

function isKeyboardNavKey(key) {
  return typeof key === "string" && KEYBOARD_NAV_KEYS.includes(key);
}

window.RaeCartUtils = Object.freeze({
  WFP_CURRENCY,
  WFP_DEFAULT_PSP,
  WFP_PAYMENT_SYSTEMS,
  WFP_DELIVERY_LIST,
  CART_STORAGE_KEY,
  CART_TTL_MS,
  CHECKOUT_TIMEOUT_MS,
  CHECKOUT_RETRIES,
  CHECKOUT_RETRY_BASE_DELAY_MS,
  parsePrice,
  toMoney,
  cartTotal,
  cartItemCount,
  normalizeOptionValue,
  pickVariantImage,
  buildProductVariantUrl,
  resolveProductPageLink,
  escapeHtml,
  safeHref,
  safeImgSrc,
  toText,
  toSafeNumber,
  toCount,
  buildCartItemHtml,
  cartToggleLabel,
  composeProductName,
  mapCartToWfpArrays,
  unixSeconds,
  buildWfpPayload,
  setCartWithExpiry,
  getCartWithExpiry,
  normalizeCartItems,
  fetchWithRetry,
  CART_CONTENT_SELECTOR,
  shouldCloseCartOnClick,
  KEYBOARD_NAV_KEYS,
  KEYBOARD_MODALITY_CLASS,
  isKeyboardNavKey,
  RETURN_STORAGE_KEY,
  parseReturnParams,
  stripReturnParams,
  parseStoredReturn,
  resolveReturnView,
});

// ==============================
// DOM-ЛОГІКА (виконується Webflow після завантаження сторінки)
// ==============================
window.Webflow ||= [];
window.Webflow.push(() => {
  const ENABLE_AUTO_REDIRECT = true;

  // Бекенд (Netlify Function), який рахує HMAC і викликає WayForPay offline.
  // Збірки немає, тож підставити значення на етапі build нікому — це константа.
  // window.RAE_CHECKOUT_ENDPOINT виставляється ЛИШЕ в test/local-preview.html,
  // щоб можна було перемкнути на localhost/тунель без правки цього файлу.
  const CHECKOUT_ENDPOINT =
    window.RAE_CHECKOUT_ENDPOINT || "https://rae-shop.netlify.app/.netlify/functions/checkout";

  // Сторінка кошика на Webflow-сайті. Порожньо = редірект після додавання вимкнено.
  // Свідомо вимкнено (кошик у модалках); заповнити, лише якщо редірект вирішать
  // увімкнути (див. docs/prod-checklist.md, розділ 4).
  const CART_PAGE_URL = "";

  // АНАЛІТИКА (public/analytics.js, у Head Webflow). Файл може бути не підключений або вимкнений
  // (enabled:false) — тоді виклик нічого не робить, а помилка аналітики ніколи не ламає кошик.
  // items — позиції кошика (для «+1/−1» передаємо копію з cnt: 1).
  function trackAnalytics(eventName, items) {
    try {
      const analytics = window.RaeAnalytics;
      if (analytics && typeof analytics.track === "function") {
        analytics.track(eventName, items, { currency: WFP_CURRENCY });
      }
    } catch (err) {
      console.warn("Аналітика:", err);
    }
  }

  // Чи аналітика ввімкнена (щоб не читати кошик дарма). Помилка -> false.
  function isAnalyticsEnabled() {
    try {
      const analytics = window.RaeAnalytics;
      return Boolean(analytics && typeof analytics.isEnabled === "function" && analytics.isEnabled());
    } catch (err) {
      return false;
    }
  }

  // Зберегти очікувану покупку перед редіректом на оплату (purchase стріляє на сторінці «Дякуємо»).
  function rememberPendingPurchase(orderReference, items) {
    try {
      const analytics = window.RaeAnalytics;
      if (analytics && typeof analytics.rememberPendingPurchase === "function") {
        analytics.rememberPendingPurchase(orderReference, items, WFP_CURRENCY);
      }
    } catch (err) {
      console.warn("Аналітика:", err);
    }
  }

  // "undefined"/"null"/порожнє в data-* -> ""
  const cleanOption = (raw) => (!raw || raw === "undefined" || raw === "null" ? "" : raw);

  // СТОРІНКА ТОВАРУ
  // ==============================
  const isProductPage = !!document.querySelector('.product');
  const materialInputs = document.querySelectorAll('input[name="product-material"]');
  const colorInputs = document.querySelectorAll('input[name="product-color"]');

  // data-product-* на .product — лише запасний варіант: чужий inline-скрипт сторінки
  // відновлює вибір (URL/sessionStorage) через input.checked БЕЗ події change, тож
  // атрибути можуть відставати. Джерело правди в момент додавання — :checked.
  function syncProductAttrs(input) {
    const productEl = input.closest('[data-item="product-wrapper"]')?.querySelector('.product');
    if (!productEl) {
      console.warn('Не знайдено .product для радіо', input.name);
      return;
    }
    if (input.name === 'product-material') {
      productEl.setAttribute('data-product-material', input.dataset.material ?? '');
    } else {
      productEl.setAttribute('data-product-color', input.dataset.color ?? '');
      productEl.setAttribute('data-product-color-sample', input.dataset.colorSample || '');
    }
  }

  function bindOptionInputs(inputs) {
    inputs.forEach((input) => {
      input.addEventListener('change', () => syncProductAttrs(input));
    });
    // Нічого не позначено -> вмикаємо перший; позначене не чіпаємо (його могли
    // відновити з URL/sessionStorage), лише синхронізуємо запасні атрибути.
    const checked = Array.from(inputs).find((input) => input.checked);
    if (checked) {
      syncProductAttrs(checked);
    } else {
      inputs[0].checked = true;
      inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  if (isProductPage && materialInputs.length) bindOptionInputs(materialInputs);
  if (isProductPage && colorInputs.length) bindOptionInputs(colorInputs);

  // view_item: один раз на сторінку. Сторінка товару = картка `.product` у обгортці з радіо
  // конфігурації; якщо радіо немає, а `.product` на сторінці рівно один — теж вона. Каталог
  // (багато карток без радіо) подію не шле.
  (function trackProductView() {
    const products = Array.from(document.querySelectorAll('.product'));
    const withOptions = products.find((product) => {
      const scope = product.closest('[data-item="product-wrapper"]') || product;
      return scope.querySelector('input[name="product-color"], input[name="product-material"]');
    });
    const product = withOptions || (products.length === 1 ? products[0] : null);
    if (!product) return;
    const price = parsePrice(product.dataset.price || "");
    if (!product.dataset.name || Number.isNaN(price)) return;
    const scope = product.closest('[data-item="product-wrapper"]') || product;
    const checkedColor = scope.querySelector('input[name="product-color"]:checked');
    const checkedMaterial = scope.querySelector('input[name="product-material"]:checked');
    trackAnalytics("view_item", [{
      rawName: product.dataset.name,
      name: product.dataset.name,
      price,
      cnt: 1,
      height: cleanOption(product.dataset.productHeight),
      radius: cleanOption(product.dataset.productRadius),
      material: cleanOption(checkedMaterial ? checkedMaterial.dataset.material || checkedMaterial.getAttribute('value') : product.dataset.productMaterial),
      color: cleanOption(checkedColor ? checkedColor.dataset.color || checkedColor.getAttribute('value') : product.dataset.productColor),
    }]);
  })();

  // Зображення варіантів: .product-images-list [data-color][data-material] (на самому
  // <img> або на обгортці з <img>). Дублікати слайдів Swiper (loop) пропускаємо.
  function collectVariantImages() {
    const nodes = document.querySelectorAll('.product-images-list [data-color][data-material]');
    const candidates = [];
    nodes.forEach((node) => {
      if (node.closest('.swiper-slide-duplicate')) return;
      const img = node.tagName === 'IMG' ? node : node.querySelector('img');
      const src = img?.getAttribute('src');
      if (!src) return;
      candidates.push({ color: node.dataset.color, material: node.dataset.material, src });
    });
    return candidates;
  }

  // ==============================
  // ДОДАВАННЯ / ІНКРЕМЕНТ / ДЕКРЕМЕНТ / ВИДАЛЕННЯ
  // ==============================
  function addToCart(button) {
    const product = button?.closest(".product");
    if (!product) {
      console.warn("addToCart: .product не знайдено для кнопки", button);
      return false;
    }

    const rawName = product.dataset.name;
    const rawPrice = product.dataset.price || "";
    const price = parsePrice(rawPrice);

    const height = cleanOption(product.dataset.productHeight);
    const radius = cleanOption(product.dataset.productRadius);

    // Колір і матеріал — з позначених радіо в момент кліку; data-product-* — запасний
    // варіант (картки каталогу без радіо). Для зіставлення із зображеннями беремо атрибут value
    // інпута: він збігається зі slug у data-color/data-material зображень (getAttribute, бо
    // властивість .value радіо без атрибута дає "on"). У кошик і лист іде читабельне
    // dataset-значення.
    const scope = product.closest('[data-item="product-wrapper"]') || product;
    const checkedColor = scope.querySelector('input[name="product-color"]:checked');
    const checkedMaterial = scope.querySelector('input[name="product-material"]:checked');

    const material = cleanOption(checkedMaterial ? checkedMaterial.dataset.material || checkedMaterial.getAttribute('value') : product.dataset.productMaterial);
    const color = cleanOption(checkedColor ? checkedColor.dataset.color || checkedColor.getAttribute('value') : product.dataset.productColor);
    const colorSample = checkedColor ? checkedColor.dataset.colorSample || "" : product.dataset.productColorSample;

    // Машинні ключі варіанта (атрибут value радіо) — для посилання з кошика на сторінку товару
    // data-product-page на staging порожній -> фолбек на location.pathname для картки товару
    const productPageLink = resolveProductPageLink(
      product.dataset.productPage,
      window.location.pathname,
      Boolean(checkedColor || checkedMaterial)
    );
    const colorValue = checkedColor ? checkedColor.getAttribute('value') || "" : "";
    const materialValue = checkedMaterial ? checkedMaterial.getAttribute('value') || "" : "";

    // Мініатюра = головне зображення вибраного варіанта; немає такого -> data-img-src
    const imgSrc = pickVariantImage(
      collectVariantImages(),
      checkedColor ? checkedColor.getAttribute('value') || checkedColor.dataset.color : "",
      checkedMaterial ? checkedMaterial.getAttribute('value') || checkedMaterial.dataset.material : "",
      product.dataset.imgSrc
    );

    if (!rawName || Number.isNaN(price)) {
      console.warn("addToCart: відсутня назва або невалідна ціна в data-* атрибутах", { rawName, rawPrice });
      return false;
    }

    // const variantParts = [size, material].filter(Boolean);
    // const name = variantParts.length ? `${rawName}, ${variantParts.join(", ")}` : rawName;
    const name = rawName;
    const cart = getCartWithExpiry();

    const existing = cart.find(
      (item) => item.rawName === rawName && item.price === price && item.height === height && item.radius === radius && item.material === material && item.color === color
    );

    let addedItem;
    if (existing) {
      existing.cnt = toCount(existing.cnt) + 1;
      addedItem = existing;
    } else {
      addedItem = { rawName, name, imgSrc, price, cnt: 1, productPageLink, height, radius, material, color, colorSample, colorValue, materialValue };
      cart.push(addedItem);
    }

    setCartWithExpiry(cart);
    renderCart();
    updateGlobalCartQuantity();
    trackAnalytics("add_to_cart", [{ ...addedItem, cnt: 1 }]);
    return true;
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-add-to-cart");
    if (!btn) return;
    if (btn.tagName === "A") e.preventDefault();
    // Невдале додавання (немає назви/ціни) — нічого не відкриваємо й не редіректимо
    if (!addToCart(btn)) return;

    if (CART_PAGE_URL) {
      setTimeout(() => {
        window.location.href = CART_PAGE_URL;
      }, 100);
      return;
    }

    // Кошик уже оновлений (renderCart) — одразу показуємо модалку
    openCartAfterAdd();
  });

  // Інкремент/декремент
  document.addEventListener("click", (e) => {
    const plus = e.target.closest(".plus-btn");
    if (plus) {
      e.stopPropagation();
      const wrap = plus.closest(".summary-product");
      const index = wrap ? Number(wrap.dataset.index) : -1;
      if (index >= 0) {
        incrementItem(index);
        if (e.detail === 0) restoreItemFocus(".plus-btn", index);
      }
      return;
    }
    const minus = e.target.closest(".minus-btn");
    if (minus) {
      e.stopPropagation();
      const wrap = minus.closest(".summary-product");
      const index = wrap ? Number(wrap.dataset.index) : -1;
      if (index >= 0) {
        decrementItem(index);
        if (e.detail === 0) restoreItemFocus(".minus-btn", index);
      }
      return;
    }
  });

  // Після дії з клавіатури renderCart перемальовує список і фокус губиться: повертаємо його на ту саму
  // кнопку позиції; якщо позицію видалено — на діалог (tabindex="-1"), щоб Tab продовжив з початку кошика.
  function restoreItemFocus(btnSelector, index) {
    const target = document.querySelector(`.summary-product[data-index="${index}"] ${btnSelector}`);
    if (target) {
      target.focus();
      return;
    }
    const dialog = document.querySelector("dialog[open]");
    if (dialog) {
      dialog.setAttribute("tabindex", "-1");
      dialog.focus();
    }
  }

  function incrementItem(index) {
    const cart = getCartWithExpiry();
    if (index < 0 || index >= cart.length) return;
    if (!cart[index] || typeof cart[index] !== "object") return;
    cart[index].cnt = toCount(cart[index].cnt) + 1;
    setCartWithExpiry(cart);
    renderCart();
    updateGlobalCartQuantity();
    // «+» у кошику — це ще одна одиниця в кошик (quantity 1)
    trackAnalytics("add_to_cart", [{ ...cart[index], cnt: 1 }]);
  }

  function decrementItem(index) {
    const cart = getCartWithExpiry();
    if (index < 0 || index >= cart.length) return;
    const current = cart[index] && typeof cart[index] === "object" ? toCount(cart[index].cnt) : 0;
    const itemSnapshot = cart[index];
    if (current > 1) cart[index].cnt = current - 1;
    else cart.splice(index, 1);
    setCartWithExpiry(cart);
    renderCart();
    updateGlobalCartQuantity();
    // «−» знімає одну одиницю (в т.ч. останню -> позиція зникла)
    if (itemSnapshot && typeof itemSnapshot === "object") trackAnalytics("remove_from_cart", [{ ...itemSnapshot, cnt: 1 }]);
  }

  // Видалення
  function removeFromCart(index) {
    const cart = getCartWithExpiry();
    if (index < 0 || index >= cart.length) return;
    const [removedItem] = cart.splice(index, 1);
    setCartWithExpiry(cart);
    renderCart();
    updateGlobalCartQuantity();
    // видалення позиції цілком: у події — вся її кількість
    if (removedItem && typeof removedItem === "object") trackAnalytics("remove_from_cart", [removedItem]);
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".remove-btn");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const wrap = btn.closest(".summary-product");
    const index = wrap ? Number(wrap.dataset.index) : -1;
    if (index >= 0) removeFromCart(index);
  });

  // РЕНДЕР КОШИКА
  // ==============================
  function renderCart() {
    const cart = getCartWithExpiry();
    const container = document.getElementById("cart-container");
    const cartBottom = document.querySelector(".cart-bottom");

    if (!container) return;
    container.innerHTML = "";

    if (cart.length === 0) {
      container.innerHTML += `
        <div class="cart-inner-empty-wrap">
          <p class="cart-inner-empty-text">Ваш кошик пустий</p>
          <a href="/" class="checkout-button-empty">Перейти до каталогу</a>
        </div>
      `;
      // Шапка лишається в DOM і на всіх ширинах показується як «КОШИК» (app.css).
      // Відкрита модалка при видаленні останньої позиції не закривається — лишається порожній стан.
      if (cartBottom) {
        cartBottom.classList.add("is-empty");
        cartBottom.style.display = "";
      }
    } else {
      // один запис у innerHTML; data-index = індекс у масиві localStorage
      container.innerHTML = cart.map((item, index) => buildCartItemHtml(item, index)).join("");

      if (cartBottom) {
        cartBottom.classList.remove("is-empty");
        cartBottom.style.display = "block";
      }
    }

    const checkoutPriceEl = document.querySelector(".checkout-cost");
    if (checkoutPriceEl) checkoutPriceEl.textContent = `${cartTotal(cart)}`;
    syncCheckoutA11y();
  }

  function updateGlobalCartQuantity() {
    const cart = getCartWithExpiry();
    const totalItems = cartItemCount(cart);
    document.querySelectorAll(".cart-total-quantity").forEach((el) => {
      el.textContent = totalItems;
    });
    const toggleLabel = cartToggleLabel(totalItems);
    [cartGlobalToggle, cartToggleProductBtn].forEach((btn) => btn?.setAttribute("aria-label", toggleLabel));
    // Порожній кошик: у кнопці на головній ховаємо весь блок «(N)» (див. .is-empty в app.css)
    cartGlobalToggle?.classList.toggle("is-empty", totalItems === 0);
    // Кнопка глобального кошика видима завжди, також при порожньому кошику
    if (cartGlobalWrapper) {
      cartGlobalWrapper.style.display = 'flex';
    }
    if (cartTotalProductEl){
      cartTotalProductEl.style.opacity = totalItems > 0 ? 1 : 0;
    }
  }

  // WFP: fallback-відправка POST-формою (якщо бек поверне mode: "form")
  // ==============================
  function postViaForm(actionUrl, fields) {
    const form = document.createElement("form");
    form.method = "POST";
    form.action = actionUrl;
    form.acceptCharset = "utf-8";
    form.style.display = "none";

    Object.entries(fields).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        value.forEach((v) => {
          const input = document.createElement("input");
          input.name = key.endsWith("[]") ? key : `${key}[]`;
          input.value = String(v);
          form.appendChild(input);
        });
      } else {
        const input = document.createElement("input");
        input.name = key;
        input.value = String(value);
        form.appendChild(input);
      }
    });

    document.body.appendChild(form);
    form.submit();
  }

  // ==============================
  // UTILS: touch-scroll-lock
  // ==============================
  // Сам html.no-scroll (overflow:hidden) не встигає зупинити вже запущену
  // інерцію свайпу на iOS/WebKit — рух іде на окремому compositor-потоці й
  // ігнорує зміни стилів з основного JS-потоку. Тому додатково перехоплюємо
  // сам touchmove: скролити дозволяємо лише
  // всередині контейнера, який реально може скролитись (напр. список
  // товарів у кошику), і лише поки в нього є куди — на межі (початок/кінець
  // списку) свайп теж гаситься, щоб він не "просочився" далі на фон.
  function createTouchScrollGuard() {
    let touchStartY = 0;
    let scrollableTarget = null;

    function findScrollableAncestor(el) {
      while (el && el !== document.body) {
        if (el.scrollHeight > el.clientHeight) return el;
        el = el.parentElement;
      }
      return null;
    }

    function onTouchStart(e) {
      touchStartY = e.touches[0].clientY;
      scrollableTarget = findScrollableAncestor(e.target);
    }

    function onTouchMove(e) {
      if (!scrollableTarget) {
        e.preventDefault();
        return;
      }

      const deltaY = e.touches[0].clientY - touchStartY;
      const isSwipingDown = deltaY > 0; // палець вниз -> контент їде до початку списку
      const atTop = scrollableTarget.scrollTop <= 0;
      const atBottom = scrollableTarget.scrollTop + scrollableTarget.clientHeight >= scrollableTarget.scrollHeight;

      if ((isSwipingDown && atTop) || (!isSwipingDown && atBottom)) {
        e.preventDefault();
      }
    }

    return {
      lock() {
        document.addEventListener('touchstart', onTouchStart, { passive: true });
        document.addEventListener('touchmove', onTouchMove, { passive: false });
      },
      unlock() {
        document.removeEventListener('touchstart', onTouchStart);
        document.removeEventListener('touchmove', onTouchMove);
        scrollableTarget = null;
      },
    };
  }

  const touchScrollGuard = createTouchScrollGuard();

  // OPEN/CLOSE CART MODAL
  // ==============================
  const cartGlobalWrapper = document.getElementById('cart-global-el');
  const cartGlobalToggle = document.getElementById('cart-global-toggle-btn');
  const cartGlobalHolder = document.getElementById('cart-global-main');
  const closeCartGlobalBtn = document.querySelector('[data-cart-global-button="close"]')
  
  const cartToggleProductBtn = document.getElementById('cart-product-toggle-btn');
  const cartProductHolder = document.getElementById('cart-product-main');
  const closeCartProductBtn = document.querySelector('[data-cart-product-button="close"]')
  const cartTotalProductEl = document.getElementById('cart-product-total-el');

  let isScrollLocked = false;

  function lockBackgroundScroll() {
    if (isScrollLocked) return;
    isScrollLocked = true;
    document.documentElement.classList.add('no-scroll');
    touchScrollGuard.lock();
  }

  function unlockBackgroundScroll() {
    if (!isScrollLocked) return;
    isScrollLocked = false;
    document.documentElement.classList.remove('no-scroll');
    touchScrollGuard.unlock();
  }

  const isMobileViewport = () => window.matchMedia('(max-width: 767px)').matches;
  // Брейкпойнти Webflow main/medium: до 991px кошик показано повноекранним оверлеєм
  // (на 768–991 теж), тож закриття по оверлею діє на всіх цих ширинах. Десктоп ≥992 — backdrop.
  const isOverlayViewport = () => window.matchMedia('(max-width: 991px)').matches;

  // Подвійний клік/тап по «додати» не повинен одразу закрити щойно відкритий кошик:
  // другий тап влучає в оверлей під пальцем. Закриття по кліку ігноруємо короткий час після відкриття.
  const CART_OPEN_CLOSE_GUARD_MS = 400;
  let cartOpenedAt = 0;
  const isCartJustOpened = () => Date.now() - cartOpenedAt < CART_OPEN_CLOSE_GUARD_MS;

  // Єдине місце відкриття: перемикачі й add-to-cart. Повторний showModal() на вже
  // відкритому <dialog> кидає InvalidStateError, тому відкриваємо лише закритий.
  function openCartModal(holder, toggleBtn) {
    if (!holder) return;
    if (!holder.open) {
      holder.showModal();
      cartOpenedAt = Date.now();
      if (isAnalyticsEnabled()) {
        const cartForAnalytics = getCartWithExpiry();
        if (cartForAnalytics.length) trackAnalytics("view_cart", cartForAnalytics);
      }
      // Фокус на сам діалог (а не на першому фокусованому — це міг би бути лого/невидимий елемент);
      // скрінрідер озвучує aria-label «Кошик», Tab іде з першої кнопки. Повернення фокуса на
      // перемикач при close() робить браузер.
      holder.setAttribute('tabindex', '-1');
      holder.focus({ preventScroll: true });
    }
    toggleBtn?.setAttribute('aria-expanded', 'true');
    if (isMobileViewport()) lockBackgroundScroll();
  }

  // Після додавання: модалка сторінки товару, інакше глобальна; немає жодної — нічого.
  function openCartAfterAdd() {
    if (cartProductHolder) openCartModal(cartProductHolder, cartToggleProductBtn);
    else if (cartGlobalHolder) openCartModal(cartGlobalHolder, cartGlobalToggle);
  }

  // Рух пальця/курсора між натисканням і click понад цей поріг — це свайп/скрол, а не тап.
  const CLICK_MOVE_TOLERANCE_PX = 10;

  // Закриття кошика кліком по оверлею. Логіка рішення — у чистій shouldCloseCartOnClick.
  function bindCartOverlayClose(holder) {
    let downX = null;
    let downY = null;

    holder.addEventListener('pointerdown', function (e) {
      downX = e.clientX;
      downY = e.clientY;
    }, true);

    holder.addEventListener('click', function (e) {
      // e.detail === 0 — клік з клавіатури, без координат
      const moved = downX !== null && e.detail !== 0 &&
        (Math.abs(e.clientX - downX) > CLICK_MOVE_TOLERANCE_PX ||
         Math.abs(e.clientY - downY) > CLICK_MOVE_TOLERANCE_PX);
      downX = null;
      downY = null;
      if (moved) return;
      if (isCartJustOpened()) return;
      if (shouldCloseCartOnClick(e.target, holder, isOverlayViewport())) holder.close();
    });
  }

  function setupCartModal(holder, toggleBtn, closeBtn) {
    if (!holder) return;
    holder.setAttribute('aria-label', 'Кошик');

    if (toggleBtn) {
      toggleBtn.setAttribute('aria-controls', holder.id);
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.addEventListener('click', function () {
        openCartModal(holder, toggleBtn);
      });
    }

    bindCartOverlayClose(holder);

    holder.addEventListener('close', function () {
      toggleBtn?.setAttribute('aria-expanded', 'false');
      unlockBackgroundScroll();
    });

    // Хрестик теж під захистом: після відкриття він опиняється під пальцем на мобайлі
    closeBtn?.addEventListener('click', function () {
      if (isCartJustOpened()) return;
      holder.close();
    });
  }

  // Кастомний код сторінки товару (Webflow) слухає touchstart/touchmove/touchend/wheel на window
  // й перемикає товар свайпом/колесом. Поки відкрита модалка кошика, гасимо ці події на document
  // (бульбашкова фаза, перед window). touchScrollGuard теж на document — stopPropagation не
  // перешкоджає іншим слухачам того самого вузла, тож він працює як і раніше.
  ['touchstart', 'touchmove', 'touchend', 'wheel'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      if (e.target instanceof Element && e.target.closest('dialog[open]')) e.stopPropagation();
    });
  });

  setupCartModal(cartGlobalHolder, cartGlobalToggle, closeCartGlobalBtn);
  setupCartModal(cartProductHolder, cartToggleProductBtn, closeCartProductBtn);

  // ГЛОБАЛЬНИЙ КОШИК НА ГОЛОВНІЙ: уся обгортка .cart-visibility-wr видима лише ВИЩЕ секції .philosophy-in-interior
  // ==============================
  // Фази обгортки:
  //   shown   — видима;
  //   fading  — згасає (клас is-cart-faded: opacity 0 за 0.5s, pointer-events: none);
  //   faded   — згасла, display:none ще не поставлено (мить між кінцем згасання й hidden);
  //   hidden  — клас is-cart-hidden (display: none), ставиться ПІСЛЯ завершення згасання.
  // «Приховано» = верх секції зайшов у viewport (top < нижнього краю): на секції й усіх блоках нижче
  // обгортка не повертається. Показ — лише коли секція повністю нижче viewport: знімаємо display:none,
  // примусовий reflow, і лише тоді is-cart-faded, щоб transition спрацював. Швидка прокрутка туди-назад
  // скасовує згасання без display:none (transition розвертається з поточного opacity).
  // Модалка #cart-global-main лежить усередині обгортки: поки вона відкрита, обгортку НЕ згасаємо й не
  // ховаємо (pointer-events успадковується, display:none сховав би діалог); після close — перевіряємо знову.
  (function setupCartBtnHideOverSection() {
    const section = document.querySelector('.philosophy-in-interior');
    const wrap = document.querySelector('.cart-visibility-wr');
    const btn = cartGlobalToggle;
    if (!section || !wrap || !btn || typeof IntersectionObserver !== 'function') return;

    const FADED_CLASS = 'is-cart-faded';
    const HIDDEN_CLASS = 'is-cart-hidden';
    const FADE_MS = 500;
    const FADE_SAFETY_MS = 550; // страховий таймер, якщо transitionend не прийде
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

    let phase = 'shown';
    let isCoveredBySection = false; // верх секції зайшов у viewport (або вже вище нього)
    let fadeTimer = null;

    const isModalOpen = () => Boolean(cartGlobalHolder && cartGlobalHolder.open);

    // Фокус не лишаємо на кнопці, що згасає/зникає
    function blurIfFocusInside(container) {
      const active = document.activeElement;
      if (active && active !== document.body && container.contains(active)) active.blur();
    }

    function tryHide() {
      if (phase !== 'faded' || !isCoveredBySection || isModalOpen()) return;
      blurIfFocusInside(wrap);
      wrap.classList.add(HIDDEN_CLASS);
      phase = 'hidden';
    }

    function onFadeEnd() {
      clearTimeout(fadeTimer);
      fadeTimer = null;
      if (phase !== 'fading') return; // розвернули назад, поки згасала
      if (isModalOpen()) { // модалку відкрили посеред згасання — повертаємо обгортку
        show();
        return;
      }
      phase = 'faded';
      tryHide();
    }

    function startFade(isInstant) {
      if (isModalOpen()) return; // див. коментар вище: з відкритою модалкою не згасаємо
      blurIfFocusInside(btn);
      wrap.classList.add(FADED_CLASS);
      if (isInstant || reducedMotionQuery.matches) {
        phase = 'faded';
        tryHide();
        return;
      }
      phase = 'fading';
      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(onFadeEnd, FADE_SAFETY_MS);
    }

    function show() {
      clearTimeout(fadeTimer);
      fadeTimer = null;
      if (phase === 'shown') return;
      if (phase === 'hidden') {
        wrap.classList.remove(HIDDEN_CLASS);
        // Reflow: обгортка вже у DOM з opacity 0, інакше transition до 1 не спрацює
        void wrap.offsetWidth;
      }
      wrap.classList.remove(FADED_CLASS);
      phase = 'shown';
    }

    wrap.addEventListener('transitionend', function (e) {
      if (e.target === wrap && e.propertyName === 'opacity') onFadeEnd();
    });

    // Модалку закрили — якщо верх секції вже у viewport (або вище), згасаємо обгортку й ховаємо
    cartGlobalHolder?.addEventListener('close', function () {
      applyState(isCoveredBySection, false);
    });

    // isInstant: перше визначення стану (завантаження/перезавантаження посеред чи внизу сторінки,
    // якір, відновлена прокрутка) — ховаємо без анімації, щоб кнопка не мерехтіла
    function applyState(covered, isInstant) {
      isCoveredBySection = covered;
      if (covered) {
        if (phase === 'shown') startFade(isInstant);
        else if (phase === 'faded') tryHide();
      } else {
        show();
      }
    }

    // Початкове позиціонування (якір, відновлена браузером прокрутка) може статися вже після
    // першого розрахунку — тож «без анімації» діє, доки сторінка не завантажилась + короткий запас.
    const INITIAL_INSTANT_MS = 400;
    let loadedAt = document.readyState === 'complete' ? performance.now() : null;
    window.addEventListener('load', function () { loadedAt = performance.now(); }, { once: true });
    const isInitialPhase = () => loadedAt === null || performance.now() - loadedAt < INITIAL_INSTANT_MS;

    applyState(section.getBoundingClientRect().top < window.innerHeight, true);

    // Стан беремо з boundingClientRect.top, а не з isIntersecting: коли секцію проскролили повністю
    // вниз (вона вище viewport), isIntersecting = false, але кнопка має лишатися схованою.
    const observer = new IntersectionObserver(function (entries) {
      const lastEntry = entries[entries.length - 1];
      const viewportBottom = lastEntry.rootBounds ? lastEntry.rootBounds.bottom : window.innerHeight;
      applyState(lastEntry.boundingClientRect.top < viewportBottom, isInitialPhase());
    }, { threshold: 0 });
    observer.observe(section);
  })();

  // ДОСТУПНІСТЬ: Webflow-елементи — звичайні div, тож роль, фокус і підпис ставить скрипт.
  // ==============================
  function makeButton(el, label) {
    if (!el) return;
    if (el.tagName !== 'BUTTON') {
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
    }
    el.setAttribute('aria-label', label);
  }

  // Приховуємо від фокусу й скрінрідера вкладене лого всередині checkout-кнопки
  document.querySelectorAll('.checkout-button .checkout-logo-link').forEach(function (logo) {
    logo.setAttribute('tabindex', '-1');
    logo.setAttribute('aria-hidden', 'true');
  });
  makeButton(closeCartGlobalBtn, 'Закрити кошик');
  makeButton(closeCartProductBtn, 'Закрити кошик');
  makeButton(cartGlobalToggle, cartToggleLabel(0));
  makeButton(cartToggleProductBtn, cartToggleLabel(0));
  document.querySelectorAll('.checkout-button').forEach(function (btn) {
    makeButton(btn, 'Оформити покупку');
  });

  // Порожній кошик: смуга «КОШИК» не кнопка — поза порядком Tab, aria-disabled
  function syncCheckoutA11y() {
    document.querySelectorAll('.checkout-button').forEach(function (btn) {
      if (btn.closest('.cart-bottom.is-empty')) {
        btn.setAttribute('tabindex', '-1');
        btn.setAttribute('aria-disabled', 'true');
      } else {
        if (btn.tagName !== 'BUTTON') btn.setAttribute('tabindex', '0');
        // aria-disabled під час запиту належить setCheckoutButtonLoading
        if (!btn.classList.contains('is-loading')) btn.removeAttribute('aria-disabled');
      }
    });
  }
  syncCheckoutA11y();

  // Модальність вводу: кільце фокусу лише після клавіші навігації (клас на <html>), після будь-якого
  // pointer-вводу — прибираємо. Не покладаємось на :focus-visible: мобільні браузери (iOS Safari) після
  // програмного focus() на діалог і повернення фокуса на перемикач можуть вмикати його й після тапу.
  const kbdRoot = document.documentElement;
  const { isKeyboardNavKey, KEYBOARD_MODALITY_CLASS } = window.RaeCartUtils;
  document.addEventListener('keydown', function (e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (isKeyboardNavKey(e.key)) kbdRoot.classList.add(KEYBOARD_MODALITY_CLASS);
  }, true);
  ['pointerdown', 'mousedown', 'touchstart'].forEach(function (type) {
    document.addEventListener(type, function () {
      kbdRoot.classList.remove(KEYBOARD_MODALITY_CLASS);
    }, { capture: true, passive: true });
  });

  // Enter/Space на role="button" з наших селекторів = клік. Нативні button/a не чіпаємо.
  const KEYBOARD_BUTTON_SELECTOR = [
    '#cart-global-toggle-btn', '#cart-product-toggle-btn',
    '[data-cart-global-button="close"]', '[data-cart-product-button="close"]',
    '.checkout-button', '.plus-btn', '.minus-btn',
  ].join(',');
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = e.target instanceof Element ? e.target.closest(KEYBOARD_BUTTON_SELECTOR) : null;
    if (!el || e.target !== el) return;
    if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') !== 'button') return;
    e.preventDefault(); // Space не скролить сторінку
    if (e.repeat) return; // утримання клавіші не дублює дію
    el.click(); // detail === 0
  });

  // ЧЕК-АУТ
  // ==============================
  function setCheckoutButtonLoading(btn, isLoading) {
    // Міняємо лише текст .checkout-button-text, щоб не знищити розмітку смуги
    // (іконка, лічильник, сума). Фолбек — вся кнопка, якщо такого елемента немає.
    const label = btn.querySelector(".checkout-button-text") || btn;
    if (isLoading) {
      label.dataset.originalText = label.textContent;
      label.textContent = "Обробка...";
      btn.setAttribute("aria-disabled", "true");
      btn.classList.add("is-loading");
      if (btn.tagName === "BUTTON") btn.disabled = true;
    } else {
      label.textContent = label.dataset.originalText || label.textContent;
      btn.removeAttribute("aria-disabled");
      btn.classList.remove("is-loading");
      if (btn.tagName === "BUTTON") btn.disabled = false;
    }
  }

  // Нова спроба оплати робить запис про попереднє повернення недійсним: інакше «Дякуємо» без
  // параметрів показало б старий номер і «оплату отримано» для нового замовлення.
  function forgetLastReturn() {
    try {
      window.sessionStorage.removeItem(RETURN_STORAGE_KEY);
    } catch {
      /* sessionStorage недоступний — оплату не блокуємо */
    }
  }

  async function submitOrder(btn) {
    const cart = getCartWithExpiry();
    if (cart.length === 0) {
      alert("Ваш кошик порожній!");
      setCheckoutButtonLoading(btn, false);
      return;
    }

    // намір оформити: раз на клік (повтори fetch усередині fetchWithRetry події не дублюють)
    trackAnalytics("begin_checkout", cart);

    try {
      // payload усередині try: будь-яка помилка повертає кнопку зі стану «Обробка...»
      const wfpPayload = buildWfpPayload(cart);
      const res = await fetchWithRetry(CHECKOUT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "wayforpay",
          wfp: wfpPayload, 
        }),
      });
      const data = await res.json();
      console.log("Відповідь з Netlify (checkout):", data);

      if (data && data.mode === "offline" && data.payUrl) {
        console.log("payUrl:", data.payUrl);
        rememberPendingPurchase(data.orderReference, cart);
        if (ENABLE_AUTO_REDIRECT) {
          forgetLastReturn();
          window.location.href = data.payUrl; // редірект на платіжну сторінку
        }
        return;
      }

      if (data && data.mode === "form" && data.wfp?.actionUrl && data.wfp?.fields) {
        console.log("Fallback to form POST:", data.wfp);
        rememberPendingPurchase(data.wfp.fields.orderReference, cart);
        if (ENABLE_AUTO_REDIRECT) {
          forgetLastReturn();
          postViaForm(data.wfp.actionUrl, data.wfp.fields);
        }
        return;
      }

      console.error("Не отримано даних для оплати WayForPay:", data);
      alert("Не вдалося ініціювати оплату. Спробуйте ще раз.");
      setCheckoutButtonLoading(btn, false);
    } catch (err) {
      console.error("Помилка оформлення замовлення (WayForPay):", err);
      alert("Не вдалося створити замовлення. Спробуйте ще раз.");
      setCheckoutButtonLoading(btn, false);
    }
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".checkout-button");
    if (!btn || btn.getAttribute("aria-disabled") === "true") return;
    // порожній кошик: шапка «КОШИК» не є кнопкою оформлення
    if (btn.closest(".cart-bottom.is-empty")) return;
    e.preventDefault();
    setCheckoutButtonLoading(btn, true);
    submitOrder(btn);
  });

  // Повернення «Назад» зі сторінки оплати WFP: браузер відновлює сторінку з bfcache разом
  // зі станом «Обробка...» і aria-disabled — без скидання клік по кнопці ігнорується.
  // Скидаємо кнопки й перемальовуємо кошик з localStorage (міг змінитись в іншій вкладці).
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;

    document.querySelectorAll(".checkout-button").forEach((btn) => {
      if (btn.getAttribute("aria-disabled") === "true" || btn.classList.contains("is-loading")) {
        setCheckoutButtonLoading(btn, false);
      }
    });
    renderCart();
    updateGlobalCartQuantity();
  });

  // ==============================
  // Сторінка «Дякуємо»: стан оплати, номер замовлення, очищення кошика після approved
  // ==============================
  function initThankYouPage() {
    const root = document.querySelector("[data-rae-thank-you]");
    if (!root) return;

    // analytics.js (Head) прибирає order/status з адреси раніше за цей скрипт і віддає
    // перевірені значення в window.RaeReturnParams. Немає його (analytics вимкнено/не
    // завантажився) — розбираємо адресу самі й прибираємо параметри.
    let params = window.RaeReturnParams;
    if (!params || typeof params !== "object") {
      params = parseReturnParams(window.location.search);
      try {
        const cleanSearch = stripReturnParams(window.location.search);
        if (cleanSearch !== window.location.search && window.history?.replaceState) {
          window.history.replaceState(window.history.state, "", window.location.pathname + cleanSearch + window.location.hash);
        }
      } catch (err) {
        console.warn("Не вдалося прибрати параметри повернення з адреси", err);
      }
    }

    let stored = null;
    try {
      stored = parseStoredReturn(window.sessionStorage.getItem(RETURN_STORAGE_KEY));
    } catch {
      stored = null; // sessionStorage недоступний — працюємо без нього
    }

    const view = resolveReturnView(params, stored);

    root.querySelectorAll("[data-rae-return-state]").forEach((el) => {
      el.classList.toggle("is-active", el.getAttribute("data-rae-return-state") === view.state);
    });
    const orderBlock = root.querySelector("[data-rae-order-block]");
    const orderNumberEl = root.querySelector("[data-rae-order-number]");
    if (orderNumberEl) orderNumberEl.textContent = view.orderReference;
    orderBlock?.classList.toggle("is-active", Boolean(view.orderReference));

    // Кошик чистимо один раз на покупку; мітку пишемо ДО очищення, щоб збій не дав повтору.
    try {
      if (view.record) window.sessionStorage.setItem(RETURN_STORAGE_KEY, JSON.stringify(view.record));
    } catch {
      /* ігноруємо */
    }
    if (view.clearCart) {
      try {
        localStorage.removeItem(CART_STORAGE_KEY);
      } catch (err) {
        console.warn("Не вдалося очистити кошик", err);
      }
    }
  }

  initThankYouPage();
  renderCart();
  updateGlobalCartQuantity();
});
})();

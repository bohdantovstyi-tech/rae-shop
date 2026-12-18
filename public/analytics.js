// Аналітика Rae: Microsoft Clarity + Google Analytics 4 (gtag.js) + Meta Pixel.
//
// Підключається окремим <script src=".../analytics.js"></script> у Head Webflow — РАНІШЕ за app.js
// (app.js у footer). Збірки немає: файл іде в браузер як є (без import/export/process.env).
//
// Сервіси вантажаться ЛИШЕ після згоди: людина натискає «Погодитись» (#cookie-btn) у кукі-банері.
// Банером керує окремий скрипт у Webflow Custom code; контракт із ним — ключ localStorage
// rae_cookie_consent (мітка часу згоди) і подія window "rae:cookie-consent" (docs/analytics.md, «Згода»).
// До згоди (і поки ANALYTICS_CONFIG.enabled === false): нуль запитів до сторонніх сервісів, нуль кук,
// нуль записів аналітики в localStorage; window.RaeAnalytics існує, але всі методи — тихий no-op.
// Докладніше й чекліст активації — docs/analytics.md.
//
// Назовні: window.RaeAnalytics (публічний API для app.js) і window.RaeAnalyticsUtils
// (чисті функції, покриті test/analytics-utils.test.js). Обидва заморожені.
(function () {
"use strict";

// ==============================
// КОНФІГ — єдине місце, яке правиться для запуску
// ==============================
// Запуск поетапно: сервіс з порожнім ID не вантажиться, події йдуть лише в завантажені сервіси.
// Етап 1 — лише Clarity: enabled: true + clarityProjectId. Пізніше — просто вписати ga4MeasurementId
// і/або metaPixelId (усе інше для них уже готове). Деталі — docs/analytics.md, «Чекліст активації».
const ANALYTICS_CONFIG = {
  enabled: true,         // головний вимикач: false -> жодного мережевого запиту й жодної куки
  clarityProjectId: "ztgmn6spvb", // Microsoft Clarity: Settings -> Overview -> Project ID. Порожньо -> не вантажиться
  ga4MeasurementId: "",  // GA4: Admin -> Data streams -> Measurement ID, "G-XXXXXXXXXX". Порожньо -> не вантажиться
  metaPixelId: "",       // Meta: Events Manager -> Data sources -> Pixel ID (лише цифри). Порожньо -> не вантажиться
};
// window.RAE_ANALYTICS_CONFIG перевизначає конфіг ЛИШЕ в test/local-preview.html та
// test/analytics-preview.html (так само, як RAE_CHECKOUT_ENDPOINT в app.js). У проді його не задають.

// ==============================
// КОНСТАНТИ
// ==============================
const ANALYTICS_CURRENCY = "UAH"; // = WFP_CURRENCY в app.js
const GA4_ID_PATTERN = /^G-[A-Z0-9]+$/;
const META_PIXEL_ID_PATTERN = /^\d{5,20}$/;
const CLARITY_ID_PATTERN = /^[a-z0-9]{3,32}$/;
const ORDER_REFERENCE_PATTERN = /^RAE_\d{8}$/;

const PENDING_PURCHASE_KEY = "rae_pending_purchase";
const SENT_ORDERS_KEY = "rae_analytics_sent_orders";
const CONSENT_KEY = "rae_cookie_consent";      // мітка часу (мс) згоди; пише скрипт банера в Webflow
const CONSENT_EVENT = "rae:cookie-consent";    // подія на window одразу після кліку «Погодитись»
const DEBUG_STORAGE_KEY = "rae_analytics_debug";
const DEBUG_QUERY_PARAM = "rae_analytics_debug";

const PENDING_PURCHASE_TTL_MS = 24 * 60 * 60 * 1000; // 1 доба
const PENDING_PURCHASE_MAX = 5;                       // спроби оформлення, що ще чекають оплати
const SENT_ORDERS_MAX = 20;                           // скільки відправлених покупок пам'ятаємо для дедупу
const CONSENT_TTL_MS = 365 * 24 * 60 * 60 * 1000;     // згода діє 12 місяців (як у скрипті банера)

const THANK_YOU_SELECTOR = "[data-rae-thank-you]";

// Межі «розумних» значень: усе, що поза ними, — сміття з localStorage/підміна, у сервіси не йде.
const MAX_PRICE = 1000000;       // ціна одиниці, UAH (столики — десятки тисяч, найдорожчі ~80–90 тис.)
const MAX_QUANTITY = 1000;       // кількість однієї позиції
const MAX_ITEMS = 200;           // ліміт items у GA4 на подію
const MAX_EVENT_VALUE = 10000000; // сума події, UAH (понад 100 найдорожчих столиків)
const PURCHASE_VALUE_TOLERANCE = 0.01;

// ==============================
// ЧИСТІ ФУНКЦІЇ (покриті test/analytics-utils.test.js)
// ==============================

// Ті самі нормалізації, що toSafeNumber/toCount в app.js (analytics.js вантажиться раніше за
// app.js, тож залежати від RaeCartUtils не можна; збіг перевіряє тест).
function toSafeNumber(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

function toCount(value) {
  return Math.max(0, Math.floor(toSafeNumber(value)));
}

function toText(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function round2(value) {
  const rounded = Math.round(value * 100) / 100;
  return Number.isFinite(rounded) ? rounded : 0;
}

function isValidGa4Id(id) {
  return typeof id === "string" && GA4_ID_PATTERN.test(id);
}
function isValidMetaPixelId(id) {
  return typeof id === "string" && META_PIXEL_ID_PATTERN.test(id);
}
function isValidClarityId(id) {
  return typeof id === "string" && CLARITY_ID_PATTERN.test(id);
}
function isValidOrderReference(ref) {
  return typeof ref === "string" && ORDER_REFERENCE_PATTERN.test(ref);
}

// Конфіг із можливим перевизначенням. Повертає {enabled, clarityId, ga4Id, metaPixelId, warnings}:
// ID — або валідний, або "" (порожній/невалідний -> сервіс пропускається; невалідний додає warning).
// enabled лише при строгому `true`. Значення ID у warning не потрапляє.
function resolveConfig(base, override) {
  const merged = { ...(base || {}), ...(override && typeof override === "object" ? override : {}) };
  const warnings = [];
  const pick = (value, isValid, serviceName) => {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return "";
    if (!isValid(raw)) {
      warnings.push(`${serviceName}: невалідний ID, сервіс пропущено`);
      return "";
    }
    return raw;
  };
  return {
    enabled: merged.enabled === true,
    clarityId: pick(merged.clarityProjectId, isValidClarityId, "Clarity"),
    ga4Id: pick(merged.ga4MeasurementId, isValidGa4Id, "GA4"),
    metaPixelId: pick(merged.metaPixelId, isValidMetaPixelId, "Meta Pixel"),
    warnings,
  };
}

// Чи можна на цьому хості застосовувати window.RAE_ANALYTICS_CONFIG: лише тестові середовища —
// localhost, 127.0.0.1, file:, тунель Netlify (*.netlify.live), staging Webflow (*.webflow.io).
// Суфікс строгий: перед ним обов'язкова крапка (тож "evil-webflow.io", "xnetlify.live",
// "webflow.io.evil.com" -> false). Регістр не важливий; порожній hostname (поза file:) -> false.
function isOverrideAllowedHost(hostname, protocol) {
  if (protocol === "file:") return true;
  const host = typeof hostname === "string" ? hostname.trim().toLowerCase() : "";
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1") return true;
  return host.endsWith(".webflow.io") || host.endsWith(".netlify.live");
}

// Стабільний id товару з назви (SKU на сайті немає): "Aria Table" -> "aria-table".
function slugifyName(name) {
  const slug = toText(name)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

// Конфігурація позиції для item_variant: "Black / Дуб / 45x60 CM" (порожні частини пропускаються).
// Назви товару тут немає — вона в item_name (на відміну від composeProductName з app.js).
function buildVariant(item) {
  const data = item && typeof item === "object" ? item : {};
  const clean = (value) => {
    const text = toText(value).trim();
    return text === "undefined" || text === "null" ? "" : text;
  };
  const height = clean(data.height);
  const radius = clean(data.radius);
  const size = height && radius ? `${height}x${radius} CM` : "";
  return [clean(data.color), clean(data.material), size].filter(Boolean).join(" / ");
}

// Позиції кошика (або «на 1 шт» копії) -> нормалізовані рядки. Невалідні (без назви, ціна <= 0,
// кількість < 1) відкидаються; нереальні (ціна > MAX_PRICE, кількість > MAX_QUANTITY) — теж, цілком,
// а не обрізаються: подія з вигаданими числами гірша за відсутню. Не більше MAX_ITEMS рядків.
// Числа — як у кошику (toSafeNumber/toCount), без NaN/Infinity.
function normalizeLines(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map((item) => {
      const name = toText(item.name || item.rawName).trim();
      return {
        id: slugifyName(item.rawName || item.name),
        name,
        variant: buildVariant(item),
        price: round2(toSafeNumber(item.price)),
        quantity: toCount(item.cnt),
      };
    })
    .filter(
      (line) =>
        line.name !== "" &&
        line.price > 0 && line.price <= MAX_PRICE &&
        line.quantity >= 1 && line.quantity <= MAX_QUANTITY
    )
    .slice(0, MAX_ITEMS);
}

function sumValue(lines) {
  return round2(lines.reduce((sum, line) => sum + line.price * line.quantity, 0));
}

function toGa4Item(line) {
  const item = { item_id: line.id, item_name: line.name };
  if (line.variant) item.item_variant = line.variant;
  item.price = line.price;
  item.quantity = line.quantity;
  return item;
}

function buildGa4Params(lines, currency) {
  return {
    currency: currency || ANALYTICS_CURRENCY,
    value: sumValue(lines),
    items: lines.map(toGa4Item),
  };
}

function buildMetaParams(lines, currency, { withNumItems = false } = {}) {
  const params = {
    currency: currency || ANALYTICS_CURRENCY,
    value: sumValue(lines),
    content_type: "product",
    content_ids: Array.from(new Set(lines.map((line) => line.id))),
    contents: lines.map((line) => ({ id: line.id, quantity: line.quantity })),
  };
  if (withNumItems) params.num_items = lines.reduce((sum, line) => sum + line.quantity, 0);
  return params;
}

// Таблиця «подія -> що слати кожному сервісу». null для сервісу = йому цю подію не шлемо.
const EVENT_MAP = Object.freeze({
  view_item: { meta: "ViewContent", clarity: null },
  add_to_cart: { meta: "AddToCart", clarity: "add_to_cart" },
  remove_from_cart: { meta: null, clarity: null },
  view_cart: { meta: null, clarity: null },
  begin_checkout: { meta: "InitiateCheckout", clarity: "begin_checkout" },
  purchase: { meta: "Purchase", clarity: "purchase" },
});

// План події для всіх сервісів: {ga4:{name,params}, meta:{name,params}|null, clarity:name|null}.
// null — невідома подія, немає валідних позицій або (для purchase) невалідний transactionId.
// options: {currency, transactionId, value} (value — лише для purchase: сума із очікуваної покупки).
function buildEventPlan(eventName, items, options = {}) {
  const mapping = EVENT_MAP[eventName];
  if (!mapping) return null;
  const lines = normalizeLines(items);
  if (lines.length === 0) return null;
  // нереальна сума події -> не шлемо
  if (sumValue(lines) > MAX_EVENT_VALUE) return null;
  // валюта лише UAH (як WFP_CURRENCY); параметр options.currency поки не змінює її
  const currency = ANALYTICS_CURRENCY;

  const ga4Params = buildGa4Params(lines, currency);
  const metaParams = buildMetaParams(lines, currency, { withNumItems: eventName === "begin_checkout" });

  if (eventName === "purchase") {
    if (!isValidOrderReference(options.transactionId)) return null;
    ga4Params.transaction_id = options.transactionId;
    // value із запису pending використовуємо, лише якщо він збігається з сумою позицій (±0.01);
    // розбіжність (підміна/сміття) -> лишається сума позицій, яку ми можемо перевірити. Подію не
    // скасовуємо: покупка справжня, а суму все одно задають самі позиції.
    const explicitValue = toSafeNumber(options.value);
    const itemsValue = sumValue(lines);
    if (explicitValue > 0 && Math.abs(explicitValue - itemsValue) <= PURCHASE_VALUE_TOLERANCE) {
      ga4Params.value = round2(explicitValue);
      metaParams.value = round2(explicitValue);
    }
  }

  return {
    ga4: { name: eventName, params: ga4Params },
    meta: mapping.meta ? { name: mapping.meta, params: metaParams } : null,
    clarity: mapping.clarity,
  };
}

// ---- очікувана покупка (localStorage) ----

// Мінімальний вигляд позиції для збереження: без картинок/посилань, лише потрібне для подій.
function slimCartItem(item) {
  return {
    rawName: toText(item.rawName),
    name: toText(item.name),
    price: toSafeNumber(item.price),
    cnt: toCount(item.cnt),
    color: toText(item.color),
    material: toText(item.material),
    height: toText(item.height),
    radius: toText(item.radius),
  };
}

// Запис очікуваної покупки або null (невалідний orderReference / немає валідних позицій).
function buildPendingPurchase({ orderReference, items, currency, now }) {
  if (!isValidOrderReference(orderReference)) return null;
  const lines = normalizeLines(items);
  if (lines.length === 0) return null;
  const validItems = (Array.isArray(items) ? items : [])
    .filter((item) => normalizeLines([item]).length === 1)
    .slice(0, MAX_ITEMS);
  return {
    orderReference,
    value: sumValue(normalizeLines(validItems)),
    currency: currency === ANALYTICS_CURRENCY ? currency : ANALYTICS_CURRENCY,
    items: validItems.map(slimCartItem),
    savedAt: toSafeNumber(now),
  };
}

function isPendingFresh(record, now) {
  if (!record || typeof record !== "object") return false;
  const savedAt = toSafeNumber(record.savedAt);
  return savedAt > 0 && savedAt <= now && now - savedAt <= PENDING_PURCHASE_TTL_MS;
}

// Сирий рядок localStorage -> масив структурно валідних записів (сміття й записи не в ANALYTICS_CURRENCY відкидаються).
function parsePendingList(raw) {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (record) =>
        record &&
        typeof record === "object" &&
        isValidOrderReference(record.orderReference) &&
        Array.isArray(record.items) &&
        Number.isFinite(record.savedAt) &&
        // запис в іншій валюті (або старий без поля) не шлемо: сума була б у чужій валюті
        record.currency === ANALYTICS_CURRENCY
    );
  } catch {
    return [];
  }
}

// Додає запис: прострочені відкидаються, той самий orderReference замінюється, лишається останні N.
function upsertPendingPurchase(list, record, now) {
  const kept = (Array.isArray(list) ? list : []).filter(
    (item) => isPendingFresh(item, now) && item.orderReference !== record.orderReference
  );
  kept.push(record);
  return kept.slice(-PENDING_PURCHASE_MAX);
}

function findPendingPurchase(list, orderReference, now) {
  if (!isValidOrderReference(orderReference)) return null;
  return (Array.isArray(list) ? list : []).find(
    (record) => record.orderReference === orderReference && isPendingFresh(record, now)
  ) || null;
}

function removePendingPurchase(list, orderReference) {
  return (Array.isArray(list) ? list : []).filter((record) => record.orderReference !== orderReference);
}

// Список відправлених покупок (дедуп): масив валідних orderReference, не більше SENT_ORDERS_MAX.
function parseSentOrders(raw) {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(isValidOrderReference).slice(-SENT_ORDERS_MAX) : [];
  } catch {
    return [];
  }
}

function appendSentOrder(list, orderReference) {
  const base = (Array.isArray(list) ? list : []).filter((ref) => ref !== orderReference);
  base.push(orderReference);
  return base.slice(-SENT_ORDERS_MAX);
}

// Параметри повернення зі сторінки «Дякуємо»: ?order=RAE_12345678&status=approved.
// order — лише валідний формат (інакше ""), status — trim + lowercase.
function parseReturnParams(search) {
  let params;
  try {
    params = new URLSearchParams(typeof search === "string" ? search : "");
  } catch {
    params = new URLSearchParams("");
  }
  const order = (params.get("order") || "").trim();
  return {
    order: isValidOrderReference(order) ? order : "",
    status: (params.get("status") || "").trim().toLowerCase(),
  };
}

// Адреса без параметрів повернення (order, status): інші параметри й їх порядок/кодування
// зберігаються як є. "?a=1&order=RAE_1&status=approved" -> "?a=1"; нічого не лишилось -> "".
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

// Рішення «чи стріляти purchase». {fire, reason, record}. Усі умови з п.3 завдання:
// маркер на сторінці, status=approved, валідний order, ще не відправлявся, є очікувана покупка.
function decidePurchase({ hasMarker, search, pending, sent, now }) {
  if (!hasMarker) return { fire: false, reason: "no-marker", record: null };
  const { order, status } = parseReturnParams(search);
  if (!order) return { fire: false, reason: "bad-order", record: null };
  if (status !== "approved") return { fire: false, reason: "bad-status", record: null };
  if ((Array.isArray(sent) ? sent : []).includes(order)) return { fire: false, reason: "already-sent", record: null };
  const record = findPendingPurchase(pending, order, now);
  if (!record) return { fire: false, reason: "no-pending", record: null };
  return { fire: true, reason: "ok", record };
}

// ---- згода ----

// Згода чинна, якщо збережена мітка часу додатна, не з майбутнього і їй менше 12 місяців.
// Порожнє, "0", сміття, об'єкти -> false. Той самий критерій, що в скрипті банера (Webflow).
function hasValidConsent(raw, now) {
  const givenAt = toSafeNumber(raw);
  const age = now - givenAt;
  return givenAt > 0 && age >= 0 && age < CONSENT_TTL_MS;
}

// ---- дебаг ----

function isDebugEnabled(search, storedFlag) {
  let fromQuery = false;
  try {
    fromQuery = new URLSearchParams(typeof search === "string" ? search : "").get(DEBUG_QUERY_PARAM) === "1";
  } catch {
    fromQuery = false;
  }
  return fromQuery || storedFlag === "1";
}

window.RaeAnalyticsUtils = Object.freeze({
  ANALYTICS_CURRENCY,
  PENDING_PURCHASE_KEY,
  SENT_ORDERS_KEY,
  CONSENT_KEY,
  CONSENT_EVENT,
  PENDING_PURCHASE_TTL_MS,
  PENDING_PURCHASE_MAX,
  SENT_ORDERS_MAX,
  CONSENT_TTL_MS,
  MAX_PRICE,
  MAX_QUANTITY,
  MAX_ITEMS,
  MAX_EVENT_VALUE,
  EVENT_MAP,
  isValidGa4Id,
  isValidMetaPixelId,
  isValidClarityId,
  isValidOrderReference,
  resolveConfig,
  isOverrideAllowedHost,
  slugifyName,
  buildVariant,
  normalizeLines,
  sumValue,
  toGa4Item,
  buildGa4Params,
  buildMetaParams,
  buildEventPlan,
  slimCartItem,
  buildPendingPurchase,
  isPendingFresh,
  parsePendingList,
  upsertPendingPurchase,
  findPendingPurchase,
  removePendingPurchase,
  parseSentOrders,
  appendSentOrder,
  parseReturnParams,
  stripReturnParams,
  decidePurchase,
  hasValidConsent,
  isDebugEnabled,
});

// ==============================
// DOM / СЕРВІСИ (лише в браузері)
// ==============================
const noop = () => false;
const inertApi = Object.freeze({ isEnabled: () => false, track: noop, rememberPendingPurchase: noop });

if (typeof document === "undefined") {
  // vitest (node): лише чисті функції
  window.RaeAnalytics = inertApi;
  return;
}

// Override конфігу діє лише в тестових середовищах; на іншому хості (прод) — тільки конфіг із файлу.
const overrideAllowed = isOverrideAllowedHost(window.location.hostname, window.location.protocol);
const config = resolveConfig(ANALYTICS_CONFIG, overrideAllowed ? window.RAE_ANALYTICS_CONFIG : undefined);

if (!config.enabled) {
  // Вимкнено: жодних запитів, кук, записів у сховище, слухачів (навіть події згоди). Лише порожній API.
  window.RaeAnalytics = inertApi;
  return;
}

// ---- параметри повернення (order, status): забираємо з адреси ДО ініціалізації сервісів ----
// Інакше номер замовлення потрапив би в page_location GA4, Meta PageView і URL сесії Clarity.
// Робимо на старті незалежно від згоди: людина може погодитись уже на цій сторінці, і до того
// моменту номера в адресі бути не має. Значення лишаються в замиканні; інші query-параметри
// й hash не чіпаємо. Лише при enabled:true.
const returnSearch = window.location.search;
// Перевірені значення для app.js (він стартує пізніше, коли адреса вже очищена): сторінка «Дякуємо»
// показує по них стан і номер та очищає кошик. Лише валідний формат, інакше порожні рядки.
(function exposeReturnParams() {
  const parsed = parseReturnParams(returnSearch);
  window.RaeReturnParams = Object.freeze({
    orderReference: parsed.order,
    status: parsed.status === "approved" || parsed.status === "pending" ? parsed.status : "",
  });
})();
(function stripReturnParamsFromUrl() {
  try {
    const cleanSearch = stripReturnParams(returnSearch);
    if (cleanSearch !== returnSearch && window.history && typeof window.history.replaceState === "function") {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + cleanSearch + window.location.hash
      );
    }
  } catch (err) {
    console.warn("[RaeAnalytics] не вдалося прибрати параметри повернення з адреси", err);
  }
})();

// ---- сховище (приватний режим/квота не повинні ламати сайт) ----
function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
function removeStorage(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ігноруємо */
  }
}

const isDebug = isDebugEnabled(window.location.search, readStorage(DEBUG_STORAGE_KEY));
function debugLog(...args) {
  if (isDebug) console.log("[RaeAnalytics]", ...args);
}

if (!overrideAllowed && window.RAE_ANALYTICS_CONFIG !== undefined) {
  debugLog("window.RAE_ANALYTICS_CONFIG проігноровано: хост не тестовий", window.location.hostname);
}
config.warnings.forEach((message) => console.warn(`[RaeAnalytics] ${message}`));

function appendScript(src) {
  const script = document.createElement("script");
  script.async = true;
  script.src = src;
  (document.head || document.documentElement).appendChild(script);
}

// ---- GA4 (gtag.js) ----
function initGa4(measurementId) {
  window.dataLayer = window.dataLayer || [];
  // gtag ОБОВ'ЯЗКОВО пушить об'єкт arguments (не масив) — так вимагає gtag.js
  window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };
  // Тег вантажиться лише після того, як людина погодилась у банері, тож Consent Mode v2 тут
  // 'granted' (виставляємо явно, щоб поведінка тега була передбачуваною).
  window.gtag("consent", "default", {
    ad_storage: "granted",
    analytics_storage: "granted",
    ad_user_data: "granted",
    ad_personalization: "granted",
  });
  window.gtag("js", new Date());
  window.gtag("config", measurementId); // page_view шлеться автоматично
  appendScript(`https://www.googletagmanager.com/gtag/js?id=${measurementId}`);
}

// ---- Meta Pixel ----
function initMetaPixel(pixelId) {
  if (!window.fbq) {
    // стандартний base code: стаб із чергою, поки fbevents.js не завантажився
    const fbq = function () {
      if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
      else fbq.queue.push(arguments);
    };
    window.fbq = fbq;
    if (!window._fbq) window._fbq = fbq;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    appendScript("https://connect.facebook.net/en_US/fbevents.js");
  }
  window.fbq("init", pixelId);
  window.fbq("track", "PageView");
}

// ---- Microsoft Clarity ----
function initClarity(projectId) {
  window.clarity = window.clarity || function () {
    (window.clarity.q = window.clarity.q || []).push(arguments);
  };
  appendScript(`https://www.clarity.ms/tag/${projectId}`);
  // З жовтня 2025 Clarity вимагає сигнал згоди для ЄЕЗ/UK/CH. Тег вантажиться лише після згоди -> granted.
  // Регістр «ad_Storage»/«analytics_Storage» — саме як у документації Clarity.
  window.clarity("consentv2", { ad_Storage: "granted", analytics_Storage: "granted" });
}

const active = { ga4: false, meta: false, clarity: false };
let activated = false; // true лише після згоди й запуску сервісів

function safeInit(name, id, init) {
  if (!id) return;
  try {
    init(id);
    active[name] = true;
  } catch (err) {
    console.warn(`[RaeAnalytics] ${name}: помилка ініціалізації`, err);
  }
}

// Запуск сервісів і обробка сторінки «Дякуємо». Рівно один раз: повторні виклики (кілька подій згоди,
// чинна згода + подія) нічого не роблять.
function activate() {
  if (activated) return;
  activated = true;
  safeInit("ga4", config.ga4Id, initGa4);
  safeInit("meta", config.metaPixelId, initMetaPixel);
  safeInit("clarity", config.clarityId, initClarity);
  debugLog("ініціалізовано", { ...active });
  whenDomReady(() => {
    try { handleThankYouPage(); } catch (err) { console.warn("[RaeAnalytics] purchase", err); }
  });
}

function whenDomReady(callback) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", callback, { once: true });
  else callback();
}

// ---- відправка подій ----
function dispatchPlan(plan) {
  if (active.ga4 && window.gtag) {
    try { window.gtag("event", plan.ga4.name, plan.ga4.params); } catch (err) { console.warn("[RaeAnalytics] GA4", err); }
  }
  if (active.meta && window.fbq && plan.meta) {
    try { window.fbq("track", plan.meta.name, plan.meta.params); } catch (err) { console.warn("[RaeAnalytics] Meta", err); }
  }
  if (active.clarity && window.clarity && plan.clarity) {
    try { window.clarity("event", plan.clarity); } catch (err) { console.warn("[RaeAnalytics] Clarity", err); }
  }
}

// track(eventName, items, options): items — позиції кошика (або їх копії з потрібним cnt).
// Ніколи не кидає виняток: аналітика не має ламати кошик.
function track(eventName, items, options) {
  if (!activated) return false; // до згоди нічого не шлемо й не буферизуємо
  try {
    const plan = buildEventPlan(eventName, items, options || {});
    if (!plan) {
      debugLog("подію пропущено (немає валідних даних)", eventName);
      return false;
    }
    debugLog(eventName, plan);
    dispatchPlan(plan);
    return true;
  } catch (err) {
    console.warn("[RaeAnalytics] помилка події", eventName, err);
    return false;
  }
}

// Зберегти очікувану покупку перед редіректом на оплату. Повертає true, якщо записано.
function rememberPendingPurchase(orderReference, items, currency) {
  if (!activated) return false; // до згоди нічого не пишемо в localStorage
  try {
    const now = Date.now();
    const record = buildPendingPurchase({ orderReference, items, currency, now });
    if (!record) {
      debugLog("очікувану покупку не збережено (невалідні дані)", orderReference);
      return false;
    }
    const list = upsertPendingPurchase(parsePendingList(readStorage(PENDING_PURCHASE_KEY)), record, now);
    debugLog("очікувана покупка збережена", record);
    return writeStorage(PENDING_PURCHASE_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn("[RaeAnalytics] помилка збереження покупки", err);
    return false;
  }
}

window.RaeAnalytics = Object.freeze({
  isEnabled: () => activated,
  track,
  rememberPendingPurchase,
});

// ---- покупка на сторінці «Дякуємо» ----
function handleThankYouPage() {
  const hasMarker = Boolean(document.querySelector(THANK_YOU_SELECTOR));
  if (!hasMarker) return;
  const now = Date.now();
  const pending = parsePendingList(readStorage(PENDING_PURCHASE_KEY));
  const sent = parseSentOrders(readStorage(SENT_ORDERS_KEY));
  const decision = decidePurchase({ hasMarker, search: returnSearch, pending, sent, now });
  debugLog("purchase: рішення", decision.reason);
  if (!decision.fire) return;

  const record = decision.record;
  // Спершу фіксуємо «відправлено» й прибираємо очікувану покупку — тоді навіть збій у події
  // не дасть дубля при перезавантаженні.
  writeStorage(SENT_ORDERS_KEY, JSON.stringify(appendSentOrder(sent, record.orderReference)));
  const rest = removePendingPurchase(pending, record.orderReference);
  if (rest.length) writeStorage(PENDING_PURCHASE_KEY, JSON.stringify(rest));
  else removeStorage(PENDING_PURCHASE_KEY);

  track("purchase", record.items, {
    transactionId: record.orderReference,
    value: record.value,
    currency: record.currency,
  });
}

// ---- згода: єдине джерело — банер у Webflow (#cookie-btn) ----
// Чинна згода в сховищі -> запуск одразу (синхронно). Інакше чекаємо подію «rae:cookie-consent»
// (її скрипт банера шле одразу після кліку, навіть якщо localStorage недоступний) і запускаємось
// на цій же сторінці без перезавантаження. Старий ключ rae_cookie_banner_closed — не згода, ігнорується.
if (hasValidConsent(readStorage(CONSENT_KEY), Date.now())) {
  activate();
} else {
  window.addEventListener(CONSENT_EVENT, activate, { once: true });
}
})();

// Юніт-тести чистих функцій аналітики з public/analytics.js.
// Збірки немає, тож файл імпортується як є: без document функція лише виставляє
// window.RaeAnalyticsUtils і порожній window.RaeAnalytics (DOM-частина не виконується).
import { describe, it, expect, beforeAll } from "vitest";

let utils;
let cartUtils;

beforeAll(async () => {
  globalThis.window = { Webflow: [] };
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  await import("../public/analytics.js");
  await import("../public/app.js");
  utils = globalThis.window.RaeAnalyticsUtils;
  cartUtils = globalThis.window.RaeCartUtils;
});

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const ariaItem = {
  rawName: "Aria",
  name: "Aria",
  price: 1200,
  cnt: 2,
  color: "Black",
  material: "Дуб",
  height: "45",
  radius: "60",
  imgSrc: "https://example.com/a.png",
};
const novaItem = { rawName: "Nova", name: "Nova", price: 800.5, cnt: 1, color: "", material: "", height: "", radius: "" };

describe("підключення analytics.js", () => {
  it("виставляє заморожені RaeAnalyticsUtils і інертний RaeAnalytics (без document)", () => {
    expect(Object.isFrozen(utils)).toBe(true);
    const api = globalThis.window.RaeAnalytics;
    expect(Object.isFrozen(api)).toBe(true);
    expect(api.isEnabled()).toBe(false);
    expect(api.track("add_to_cart", [ariaItem])).toBe(false);
    expect(api.rememberPendingPurchase("RAE_12345678", [ariaItem])).toBe(false);
  });

  it("не створює глобальних функцій", () => {
    expect(globalThis.buildEventPlan).toBeUndefined();
    expect(globalThis.gtag).toBeUndefined();
    expect(globalThis.fbq).toBeUndefined();
  });

  it("нормалізація чисел збігається з app.js (toSafeNumber/toCount)", () => {
    const samples = [1, "2", "abc", NaN, Infinity, -3, 1.7, null, undefined, "", " 4 ", {}];
    for (const value of samples) {
      const line = utils.normalizeLines([{ name: "X", price: value, cnt: value }]);
      const expectedPrice = Math.round(cartUtils.toSafeNumber(value) * 100) / 100;
      const expectedCount = cartUtils.toCount(value);
      if (expectedPrice > 0 && expectedCount >= 1) {
        expect(line[0].price).toBe(expectedPrice);
        expect(line[0].quantity).toBe(expectedCount);
      } else {
        expect(line).toEqual([]);
      }
    }
  });
});

describe("валідація ID", () => {
  it.each([
    ["G-ABC123XYZ", true],
    ["G-1", true],
    ["g-abc123", false],
    ["G-", false],
    ["UA-12345-1", false],
    ["G-AB C", false],
    ['G-A"><script>', false],
    ["", false],
    [null, false],
    [12345, false],
  ])("GA4 %j -> %s", (id, expected) => {
    expect(utils.isValidGa4Id(id)).toBe(expected);
  });

  it.each([
    ["1234567890123456", true],
    ["12345", true],
    ["1234", false],
    ["12ab5678", false],
    ["1234567890'); alert(1);//", false],
    ["", false],
    [123456789, false],
  ])("Meta Pixel %j -> %s", (id, expected) => {
    expect(utils.isValidMetaPixelId(id)).toBe(expected);
  });

  it.each([
    ["abcd1234ef", true],
    ["ab", false],
    ["ABCD1234", false],
    ["abcd/../x", false],
    ["abcd1234?x=1", false],
    ["", false],
    [undefined, false],
  ])("Clarity %j -> %s", (id, expected) => {
    expect(utils.isValidClarityId(id)).toBe(expected);
  });

  it.each([
    ["RAE_12345678", true],
    ["RAE_1234567", false],
    ["RAE_123456789", false],
    ["rae_12345678", false],
    ["RAE_12345678 ", false],
    ["RAE_1234567a", false],
    [null, false],
  ])("orderReference %j -> %s", (ref, expected) => {
    expect(utils.isValidOrderReference(ref)).toBe(expected);
  });
});

describe("resolveConfig", () => {
  const base = { enabled: false, clarityProjectId: "", ga4MeasurementId: "", metaPixelId: "" };

  it("дефолт: вимкнено, усі ID порожні, без попереджень", () => {
    expect(utils.resolveConfig(base, undefined)).toEqual({
      enabled: false, clarityId: "", ga4Id: "", metaPixelId: "", warnings: [],
    });
  });

  it("enabled лише при строгому true", () => {
    expect(utils.resolveConfig({ ...base, enabled: "true" }).enabled).toBe(false);
    expect(utils.resolveConfig({ ...base, enabled: 1 }).enabled).toBe(false);
    expect(utils.resolveConfig({ ...base, enabled: true }).enabled).toBe(true);
  });

  it("override перекриває базу; валідні ID проходять", () => {
    const cfg = utils.resolveConfig(base, {
      enabled: true, clarityProjectId: "abcd1234ef", ga4MeasurementId: "G-TEST123456", metaPixelId: "1234567890123456",
    });
    expect(cfg).toMatchObject({
      enabled: true, clarityId: "abcd1234ef", ga4Id: "G-TEST123456", metaPixelId: "1234567890123456", warnings: [],
    });
  });

  it("порожній ID — без попередження; невалідний — порожній + warning без значення ID", () => {
    const cfg = utils.resolveConfig(base, {
      enabled: true, clarityProjectId: "", ga4MeasurementId: "G-bad id", metaPixelId: "abc",
    });
    expect(cfg.ga4Id).toBe("");
    expect(cfg.metaPixelId).toBe("");
    expect(cfg.warnings).toHaveLength(2);
    expect(cfg.warnings.join(" ")).not.toContain("G-bad id");
  });

  it("не-рядкові ID й не-об'єкт override ігноруються", () => {
    const cfg = utils.resolveConfig(base, "evil");
    expect(cfg.enabled).toBe(false);
    expect(utils.resolveConfig(base, { ga4MeasurementId: 123 }).ga4Id).toBe("");
  });
});

describe("slugifyName / buildVariant", () => {
  it.each([
    ["Aria", "aria"],
    ["Aria Table 2", "aria-table-2"],
    ["  Nova!! ", "nova"],
    ["Стіл Рея", "стіл-рея"],
    ["", "item"],
    [null, "item"],
    ["---", "item"],
  ])("slugifyName(%j) -> %j", (name, expected) => {
    expect(utils.slugifyName(name)).toBe(expected);
  });

  it("buildVariant: колір / матеріал / розмір; порожнє пропускається", () => {
    expect(utils.buildVariant(ariaItem)).toBe("Black / Дуб / 45x60 CM");
    expect(utils.buildVariant(novaItem)).toBe("");
    expect(utils.buildVariant({ color: "Black", height: "45" })).toBe("Black");
    expect(utils.buildVariant({ material: "undefined", color: "null", radius: "5" })).toBe("");
    expect(utils.buildVariant(null)).toBe("");
  });
});

describe("normalizeLines / sumValue", () => {
  it("відкидає невалідні позиції, числа без NaN", () => {
    const lines = utils.normalizeLines([
      ariaItem,
      null,
      "x",
      [],
      { name: "", price: 10, cnt: 1 },
      { name: "Bad", price: 0, cnt: 1 },
      { name: "Bad2", price: 5, cnt: 0 },
      { name: "Str", price: "10.5", cnt: "2" },
    ]);
    expect(lines.map((line) => line.name)).toEqual(["Aria", "Str"]);
    expect(lines[1]).toMatchObject({ price: 10.5, quantity: 2 });
    expect(utils.normalizeLines("nope")).toEqual([]);
  });

  it("sumValue = Σ price×quantity, округлено до центів", () => {
    const lines = utils.normalizeLines([ariaItem, novaItem, { name: "T", price: 0.1, cnt: 3 }]);
    expect(utils.sumValue(lines)).toBe(2400 + 800.5 + 0.3);
  });
});

describe("buildEventPlan", () => {
  it("add_to_cart: GA4 + Meta AddToCart + Clarity", () => {
    const plan = utils.buildEventPlan("add_to_cart", [{ ...ariaItem, cnt: 1 }]);
    expect(plan.ga4).toEqual({
      name: "add_to_cart",
      params: {
        currency: "UAH",
        value: 1200,
        items: [{ item_id: "aria", item_name: "Aria", item_variant: "Black / Дуб / 45x60 CM", price: 1200, quantity: 1 }],
      },
    });
    expect(plan.meta).toEqual({
      name: "AddToCart",
      params: {
        currency: "UAH",
        value: 1200,
        content_type: "product",
        content_ids: ["aria"],
        contents: [{ id: "aria", quantity: 1 }],
      },
    });
    expect(plan.clarity).toBe("add_to_cart");
  });

  it("item_variant не додається, коли конфігурації немає", () => {
    const plan = utils.buildEventPlan("add_to_cart", [novaItem]);
    expect(plan.ga4.params.items[0]).toEqual({ item_id: "nova", item_name: "Nova", price: 800.5, quantity: 1 });
  });

  it.each([
    ["view_item", "ViewContent", null],
    ["add_to_cart", "AddToCart", "add_to_cart"],
    ["remove_from_cart", null, null],
    ["view_cart", null, null],
    ["begin_checkout", "InitiateCheckout", "begin_checkout"],
  ])("%s -> Meta %s, Clarity %s", (eventName, metaName, clarityName) => {
    const plan = utils.buildEventPlan(eventName, [ariaItem]);
    expect(plan.ga4.name).toBe(eventName);
    expect(plan.meta ? plan.meta.name : null).toBe(metaName);
    expect(plan.clarity).toBe(clarityName);
  });

  it("begin_checkout: весь кошик, value і num_items", () => {
    const plan = utils.buildEventPlan("begin_checkout", [ariaItem, novaItem]);
    expect(plan.ga4.params.value).toBe(3200.5);
    expect(plan.ga4.params.items).toHaveLength(2);
    expect(plan.meta.params.num_items).toBe(3);
    expect(plan.meta.params.content_ids).toEqual(["aria", "nova"]);
    expect(plan.meta.params.contents).toEqual([{ id: "aria", quantity: 2 }, { id: "nova", quantity: 1 }]);
  });

  it("num_items лише в InitiateCheckout", () => {
    expect(utils.buildEventPlan("add_to_cart", [ariaItem]).meta.params.num_items).toBeUndefined();
  });

  it("content_ids без дублів, коли два варіанти одного товару", () => {
    const plan = utils.buildEventPlan("view_cart", [ariaItem, { ...ariaItem, color: "Sand Beige" }]);
    expect(plan.meta).toBeNull();
    const meta = utils.buildEventPlan("begin_checkout", [ariaItem, { ...ariaItem, color: "Sand Beige" }]).meta;
    expect(meta.params.content_ids).toEqual(["aria"]);
    expect(meta.params.contents).toHaveLength(2);
  });

  it("невідома подія, порожні/невалідні позиції -> null", () => {
    expect(utils.buildEventPlan("page_view", [ariaItem])).toBeNull();
    expect(utils.buildEventPlan("add_to_cart", [])).toBeNull();
    expect(utils.buildEventPlan("add_to_cart", [{ name: "x", price: "abc", cnt: 1 }])).toBeNull();
    expect(utils.buildEventPlan("add_to_cart", undefined)).toBeNull();
  });

  it("валюта завжди UAH, навіть якщо options.currency інша", () => {
    expect(utils.buildEventPlan("add_to_cart", [ariaItem], { currency: "USD" }).ga4.params.currency).toBe("UAH");
  });

  it("purchase: transaction_id і value із запису; без валідного order -> null", () => {
    const plan = utils.buildEventPlan("purchase", [ariaItem], { transactionId: "RAE_12345678", value: 2400 });
    expect(plan.ga4.params.transaction_id).toBe("RAE_12345678");
    expect(plan.ga4.params.value).toBe(2400);
    expect(plan.meta.name).toBe("Purchase");
    expect(plan.meta.params.value).toBe(2400);
    expect(plan.clarity).toBe("purchase");
    expect(utils.buildEventPlan("purchase", [ariaItem], {})).toBeNull();
    expect(utils.buildEventPlan("purchase", [ariaItem], { transactionId: "bad" })).toBeNull();
  });

  it("не-purchase події не містять transaction_id; PII-полів у payload немає", () => {
    const plan = utils.buildEventPlan("add_to_cart", [{ ...ariaItem, email: "a@b.c", phone: "123" }]);
    expect(JSON.stringify(plan)).not.toMatch(/a@b\.c|123|transaction_id|email|phone/);
  });
});

describe("очікувана покупка", () => {
  it("buildPendingPurchase: лише валідні позиції, slim, value", () => {
    const record = utils.buildPendingPurchase({
      orderReference: "RAE_12345678",
      items: [ariaItem, { name: "", price: 5, cnt: 1 }, novaItem],
      currency: "UAH",
      now: NOW,
    });
    expect(record.orderReference).toBe("RAE_12345678");
    expect(record.value).toBe(3200.5);
    expect(record.currency).toBe("UAH");
    expect(record.savedAt).toBe(NOW);
    expect(record.items).toHaveLength(2);
    expect(record.items[0]).not.toHaveProperty("imgSrc");
    expect(utils.buildPendingPurchase({ orderReference: "x", items: [ariaItem], now: NOW })).toBeNull();
    expect(utils.buildPendingPurchase({ orderReference: "RAE_12345678", items: [], now: NOW })).toBeNull();
  });

  const record = (ref, savedAt) => utils.buildPendingPurchase({ orderReference: ref, items: [ariaItem], currency: "UAH", now: savedAt });

  it("isPendingFresh: TTL 1 доба, майбутнє — ні", () => {
    expect(utils.isPendingFresh(record("RAE_00000001", NOW - DAY + 1000), NOW)).toBe(true);
    expect(utils.isPendingFresh(record("RAE_00000001", NOW - DAY - 1000), NOW)).toBe(false);
    expect(utils.isPendingFresh(record("RAE_00000001", NOW + 1000), NOW)).toBe(false);
    expect(utils.isPendingFresh(null, NOW)).toBe(false);
  });

  it("parsePendingList відкидає сміття", () => {
    expect(utils.parsePendingList(null)).toEqual([]);
    expect(utils.parsePendingList("{bad")).toEqual([]);
    expect(utils.parsePendingList('{"a":1}')).toEqual([]);
    const good = record("RAE_00000001", NOW);
    const list = utils.parsePendingList(JSON.stringify([good, { orderReference: "bad", items: [], savedAt: 1 }, null, 5]));
    expect(list).toEqual([good]);
  });

  it("parsePendingList: USD і запис без currency відкидаються, UAH лишається", () => {
    const uah = record("RAE_00000001", NOW);
    const usd = { ...record("RAE_00000002", NOW), currency: "USD" };
    const { currency, ...noCurrency } = record("RAE_00000003", NOW);
    expect(utils.parsePendingList(JSON.stringify([usd]))).toEqual([]);
    expect(utils.parsePendingList(JSON.stringify([noCurrency]))).toEqual([]);
    expect(utils.parsePendingList(JSON.stringify([uah]))).toEqual([uah]);
    expect(utils.parsePendingList(JSON.stringify([usd, uah, noCurrency]))).toEqual([uah]);
  });

  it("upsertPendingPurchase: заміна того самого order, обрізання до MAX, прострочені відкидаються", () => {
    let list = [];
    for (let i = 1; i <= 7; i++) {
      list = utils.upsertPendingPurchase(list, record(`RAE_0000000${i}`, NOW), NOW);
    }
    expect(list).toHaveLength(utils.PENDING_PURCHASE_MAX);
    expect(list[0].orderReference).toBe("RAE_00000003");
    const replaced = utils.upsertPendingPurchase(list, record("RAE_00000007", NOW), NOW);
    expect(replaced.filter((r) => r.orderReference === "RAE_00000007")).toHaveLength(1);
    const stale = [record("RAE_00000009", NOW - 2 * DAY)];
    expect(utils.upsertPendingPurchase(stale, record("RAE_00000008", NOW), NOW).map((r) => r.orderReference)).toEqual(["RAE_00000008"]);
  });

  it("find/remove", () => {
    const list = [record("RAE_00000001", NOW), record("RAE_00000002", NOW - 2 * DAY)];
    expect(utils.findPendingPurchase(list, "RAE_00000001", NOW).orderReference).toBe("RAE_00000001");
    expect(utils.findPendingPurchase(list, "RAE_00000002", NOW)).toBeNull(); // протермінована
    expect(utils.findPendingPurchase(list, "RAE_00000003", NOW)).toBeNull();
    expect(utils.findPendingPurchase(list, "bad", NOW)).toBeNull();
    expect(utils.removePendingPurchase(list, "RAE_00000001").map((r) => r.orderReference)).toEqual(["RAE_00000002"]);
  });
});

describe("список відправлених покупок", () => {
  it("parseSentOrders / appendSentOrder: дедуп і ліміт 20", () => {
    expect(utils.parseSentOrders(null)).toEqual([]);
    expect(utils.parseSentOrders("{bad")).toEqual([]);
    expect(utils.parseSentOrders('["RAE_00000001","x",5]')).toEqual(["RAE_00000001"]);
    let list = [];
    for (let i = 0; i < 25; i++) list = utils.appendSentOrder(list, `RAE_${String(i).padStart(8, "0")}`);
    expect(list).toHaveLength(utils.SENT_ORDERS_MAX);
    expect(list[list.length - 1]).toBe("RAE_00000024");
    expect(list[0]).toBe("RAE_00000005");
    expect(utils.appendSentOrder(["RAE_00000001"], "RAE_00000001")).toEqual(["RAE_00000001"]);
  });
});

describe("parseReturnParams", () => {
  it("валідний order і status у нижньому регістрі", () => {
    expect(utils.parseReturnParams("?order=RAE_12345678&status=Approved")).toEqual({ order: "RAE_12345678", status: "approved" });
  });
  it("невалідний order -> '', порожній search", () => {
    expect(utils.parseReturnParams("?order=<script>&status=approved")).toEqual({ order: "", status: "approved" });
    expect(utils.parseReturnParams("")).toEqual({ order: "", status: "" });
    expect(utils.parseReturnParams(undefined)).toEqual({ order: "", status: "" });
  });
});

describe("decidePurchase", () => {
  // utils з'являється лише після beforeAll, тож база будується ліниво
  const makeBase = () => ({
    hasMarker: true,
    search: "?order=RAE_12345678&status=approved",
    pending: [utils.buildPendingPurchase({ orderReference: "RAE_12345678", items: [ariaItem], currency: "UAH", now: NOW - 1000 })],
    sent: [],
    now: NOW,
  });

  it("усі умови виконано -> fire", () => {
    const decision = utils.decidePurchase(makeBase());
    expect(decision.fire).toBe(true);
    expect(decision.record.orderReference).toBe("RAE_12345678");
  });

  it.each([
    ["без маркера", { hasMarker: false }, "no-marker"],
    ["status=pending", { search: "?order=RAE_12345678&status=pending" }, "bad-status"],
    ["status=declined", { search: "?order=RAE_12345678&status=declined" }, "bad-status"],
    ["без status", { search: "?order=RAE_12345678" }, "bad-status"],
    ["невалідний order", { search: "?order=RAE_1&status=approved" }, "bad-order"],
    ["без order", { search: "?status=approved" }, "bad-order"],
    ["order не збігається з очікуваним", { search: "?order=RAE_99999999&status=approved" }, "no-pending"],
    ["немає очікуваної покупки", { pending: [] }, "no-pending"],
    ["очікувана протермінована", { now: NOW + 2 * DAY }, "no-pending"],
    ["вже відправлено", { sent: ["RAE_12345678"] }, "already-sent"],
  ])("%s -> не fire (%s)", (_label, override, reason) => {
    const decision = utils.decidePurchase({ ...makeBase(), ...override });
    expect(decision.fire).toBe(false);
    expect(decision.reason).toBe(reason);
    expect(decision.record).toBeNull();
  });
});

describe("hasValidConsent", () => {
  it("чинна згода (менше 12 місяців тому, у т.ч. щойно) -> true", () => {
    expect(utils.hasValidConsent(String(NOW - 30 * DAY), NOW)).toBe(true);
    expect(utils.hasValidConsent(String(NOW - 364 * DAY), NOW)).toBe(true);
    expect(utils.hasValidConsent(String(NOW), NOW)).toBe(true);
  });
  it("протермінована (від 365 діб) -> false", () => {
    expect(utils.hasValidConsent(String(NOW - 365 * DAY), NOW)).toBe(false);
    expect(utils.hasValidConsent(String(NOW - 366 * DAY), NOW)).toBe(false);
  });
  it("майбутня мітка -> false", () => {
    expect(utils.hasValidConsent(String(NOW + DAY), NOW)).toBe(false);
  });
  it("порожнє, null, \"0\", сміття -> false", () => {
    expect(utils.hasValidConsent(null, NOW)).toBe(false);
    expect(utils.hasValidConsent(undefined, NOW)).toBe(false);
    expect(utils.hasValidConsent("", NOW)).toBe(false);
    expect(utils.hasValidConsent("0", NOW)).toBe(false);
    expect(utils.hasValidConsent("-5", NOW)).toBe(false);
    expect(utils.hasValidConsent("abc", NOW)).toBe(false);
    expect(utils.hasValidConsent("Infinity", NOW)).toBe(false);
    expect(utils.hasValidConsent("{}", NOW)).toBe(false);
    expect(utils.hasValidConsent({}, NOW)).toBe(false);
  });
  it("контракт: ключ, подія, термін", () => {
    expect(utils.CONSENT_KEY).toBe("rae_cookie_consent");
    expect(utils.CONSENT_EVENT).toBe("rae:cookie-consent");
    expect(utils.CONSENT_TTL_MS).toBe(365 * DAY);
    expect(utils.isBannerDismissed).toBeUndefined();
  });
});

describe("isDebugEnabled", () => {
  it("query-параметр або прапорець localStorage", () => {
    expect(utils.isDebugEnabled("?rae_analytics_debug=1", null)).toBe(true);
    expect(utils.isDebugEnabled("", "1")).toBe(true);
    expect(utils.isDebugEnabled("?rae_analytics_debug=0", null)).toBe(false);
    expect(utils.isDebugEnabled("?x=1", "0")).toBe(false);
    expect(utils.isDebugEnabled(undefined, null)).toBe(false);
  });
});

describe("межі значень", () => {
  it("відкидає нереальні ціну й кількість (а не обрізає)", () => {
    const lines = utils.normalizeLines([
      { name: "Ok", price: 100, cnt: 1 },
      { name: "Дорого", price: utils.MAX_PRICE + 1, cnt: 1 },
      { name: "Межа", price: utils.MAX_PRICE, cnt: 1 },
      { name: "Багато", price: 10, cnt: utils.MAX_QUANTITY + 1 },
      { name: "Межа к-сті", price: 10, cnt: utils.MAX_QUANTITY },
      { name: "Inf", price: Infinity, cnt: 1 },
      { name: "InfCnt", price: 10, cnt: Infinity },
      { name: "1e999", price: "1e999", cnt: 1 },
    ]);
    expect(lines.map((line) => line.name)).toEqual(["Ok", "Межа", "Межа к-сті"]);
  });

  it("не більше MAX_ITEMS позицій", () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ name: `P${i}`, price: 1, cnt: 1 }));
    expect(utils.normalizeLines(many)).toHaveLength(200);
    expect(utils.buildEventPlan("view_cart", many).ga4.params.items).toHaveLength(200);
    const record = utils.buildPendingPurchase({ orderReference: "RAE_12345678", items: many, currency: "UAH", now: NOW });
    expect(record.items).toHaveLength(200);
    expect(record.value).toBe(200);
  });

  it("сума події понад MAX_EVENT_VALUE -> подія не йде", () => {
    const big = [{ name: "Big", price: utils.MAX_PRICE, cnt: 11 }];
    expect(utils.buildEventPlan("add_to_cart", big)).toBeNull();
    const ok = [{ name: "Big", price: utils.MAX_PRICE, cnt: 10 }];
    expect(utils.buildEventPlan("add_to_cart", ok).ga4.params.value).toBe(10000000);
  });

  it("гривневі ціни столиків не відсікаються", () => {
    const cart = [{ name: "Aria", price: 90000, cnt: 10 }, { name: "Nova", price: 21500.5, cnt: 2 }];
    expect(utils.buildEventPlan("begin_checkout", cart).ga4.params.value).toBe(943001);
  });

  it("sumValue ніколи не повертає NaN/Infinity", () => {
    expect(utils.sumValue([{ price: Infinity, quantity: 1 }])).toBe(0);
    expect(utils.sumValue([])).toBe(0);
  });

  it("purchase: value із запису, що розходиться із сумою позицій, ігнорується", () => {
    const mismatch = utils.buildEventPlan("purchase", [ariaItem], { transactionId: "RAE_12345678", value: 999999 });
    expect(mismatch.ga4.params.value).toBe(2400);
    expect(mismatch.meta.params.value).toBe(2400);
    const within = utils.buildEventPlan("purchase", [ariaItem], { transactionId: "RAE_12345678", value: 2400.005 });
    expect(within.ga4.params.value).toBe(2400.01);
    const negative = utils.buildEventPlan("purchase", [ariaItem], { transactionId: "RAE_12345678", value: -5 });
    expect(negative.ga4.params.value).toBe(2400);
  });
});

describe("stripReturnParams", () => {
  it.each([
    ["?order=RAE_12345678&status=approved", ""],
    ["?a=1&order=RAE_12345678&status=approved", "?a=1"],
    ["?status=approved&b=x%20y&order=RAE_12345678&c=3", "?b=x%20y&c=3"],
    ["?color=black&material=oak", "?color=black&material=oak"],
    ["?order=RAE_12345678", ""],
    ["?%6Frder=RAE_12345678&k=1", "?k=1"],
    ["?orders=1&statuses=2", "?orders=1&statuses=2"],
    ["", ""],
    [undefined, ""],
  ])("%j -> %j", (input, expected) => {
    expect(utils.stripReturnParams(input)).toBe(expected);
  });

  it("decidePurchase працює зі збереженим оригінальним search (адресу вже очищено)", () => {
    const original = "?order=RAE_12345678&status=approved";
    const record = utils.buildPendingPurchase({ orderReference: "RAE_12345678", items: [ariaItem], currency: "UAH", now: NOW - 1000 });
    expect(utils.decidePurchase({ hasMarker: true, search: original, pending: [record], sent: [], now: NOW }).fire).toBe(true);
    expect(utils.decidePurchase({ hasMarker: true, search: utils.stripReturnParams(original), pending: [record], sent: [], now: NOW }).fire).toBe(false);
  });
});

describe("isOverrideAllowedHost", () => {
  it.each([
    ["localhost", "http:"],
    ["127.0.0.1", "http:"],
    ["LOCALHOST", "http:"],
    ["", "file:"],
    ["rae-otsedesign.webflow.io", "https:"],
    ["RAE-OtseDesign.Webflow.IO", "https:"],
    ["x--rae-shop.netlify.live", "https:"],
  ])("%j (%s) -> дозволено", (hostname, protocol) => {
    expect(utils.isOverrideAllowedHost(hostname, protocol)).toBe(true);
  });

  it.each([
    ["evil-webflow.io", "https:"],
    ["webflow.io.evil.com", "https:"],
    ["webflow.io", "https:"],
    ["xnetlify.live", "https:"],
    ["netlify.live.evil.com", "https:"],
    ["rae.com", "https:"],
    ["www.rae-shop.com", "https:"],
    ["localhost.evil.com", "https:"],
    ["127.0.0.1.evil.com", "https:"],
    ["", "https:"],
    ["   ", "http:"],
    [undefined, "https:"],
    [null, undefined],
  ])("%j (%s) -> заборонено", (hostname, protocol) => {
    expect(utils.isOverrideAllowedHost(hostname, protocol)).toBe(false);
  });
});

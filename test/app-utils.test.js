// Юніт-тести чистих функцій фронту з public/app.js.
// Збірки немає, тож app.js імпортується як є: стабимо window і localStorage,
// а DOM-логіка в Webflow.push лише стає в чергу (window.Webflow — звичайний масив).
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";

function createLocalStorageStub() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

let utils;

beforeAll(async () => {
  globalThis.window = { Webflow: [] };
  globalThis.localStorage = createLocalStorageStub();
  await import("../public/app.js");
  utils = globalThis.window.RaeCartUtils;
});

describe("підключення app.js", () => {
  it("DOM-колбек лише в черзі Webflow, назовні — заморожений RaeCartUtils", () => {
    expect(globalThis.window.Webflow).toHaveLength(1);
    expect(typeof globalThis.window.Webflow[0]).toBe("function");
    expect(Object.isFrozen(utils)).toBe(true);
  });

  it("не створює глобальних функцій", () => {
    expect(globalThis.toMoney).toBeUndefined();
    expect(globalThis.getCartWithExpiry).toBeUndefined();
    expect(globalThis.fetchWithRetry).toBeUndefined();
  });
});

describe("parsePrice", () => {
  it.each([
    ["1250", 1250],
    ["1250.50", 1250.5],
    ["$1,250.00", 1250],
    ["1250.505", 1250.51],
    [" 800 ", 800],
  ])("%j -> %j", (raw, expected) => {
    expect(utils.parsePrice(raw)).toBe(expected);
  });

  it.each([[""], ["abc"], ["1.2.3"], ["0"], ["0.00"], [undefined], [null], ["."]])(
    "невалідне %j -> NaN",
    (raw) => {
      expect(utils.parsePrice(raw)).toBeNaN();
    }
  );
});

describe("toMoney", () => {
  it("форматує до двох знаків", () => {
    expect(utils.toMoney(100)).toBe("100.00");
    expect(utils.toMoney(547.3)).toBe("547.30");
    expect(utils.toMoney(undefined)).toBe("0.00");
  });
});

describe("cartTotal", () => {
  it("сумує price × cnt і прибирає артефакти float", () => {
    expect(utils.cartTotal([{ price: 0.1, cnt: 3 }])).toBe(0.3);
    expect(utils.cartTotal([])).toBe(0);
  });
});

describe("cartItemCount", () => {
  it.each([undefined, null, {}, "abc", 5])("не масив (%s) -> 0", (value) => {
    expect(utils.cartItemCount(value)).toBe(0);
  });

  it("порожній масив -> 0", () => {
    expect(utils.cartItemCount([])).toBe(0);
  });

  it("сумує cnt звичайних позицій", () => {
    expect(utils.cartItemCount([{ cnt: 2 }, { cnt: 3 }, { cnt: 1 }])).toBe(6);
  });

  it("cnt = 0 не впливає на суму", () => {
    expect(utils.cartItemCount([{ cnt: 0 }, { cnt: 2 }])).toBe(2);
  });

  it("ігнорує рядок, NaN, Infinity, від'ємне й дробове cnt", () => {
    const cart = [
      { cnt: 2 },
      { cnt: "3" },
      { cnt: NaN },
      { cnt: Infinity },
      { cnt: -4 },
      { cnt: 1.5 },
    ];
    expect(utils.cartItemCount(cart)).toBe(2);
  });

  it("ігнорує null-позиції та позиції без cnt", () => {
    expect(utils.cartItemCount([null, undefined, {}, { cnt: 4 }])).toBe(4);
  });
});

describe("normalizeOptionValue", () => {
  it.each([
    ["Orange Flame", "orange-flame"],
    ["  Steel   Blue ", "steel-blue"],
    ["GLOSS", "gloss"],
    ["mat", "mat"],
    [null, ""],
    [undefined, ""],
  ])("%j -> %j", (input, expected) => {
    expect(utils.normalizeOptionValue(input)).toBe(expected);
  });
});

describe("pickVariantImage", () => {
  const candidates = [
    { color: "steel-blue", material: "gloss", src: "blue-gloss.webp" },
    { color: "steel-blue", material: "mat", src: "blue-mat.webp" },
    { color: "orange-flame", material: "gloss", src: "orange-gloss.webp" },
    { color: "orange-flame", material: "gloss", src: "orange-gloss-dup.webp" },
  ];

  it("знаходить варіант за кольором і матеріалом з нормалізацією", () => {
    expect(utils.pickVariantImage(candidates, "Steel Blue", "mat", "fb")).toBe("blue-mat.webp");
    expect(utils.pickVariantImage(candidates, " orange flame ", "GLOSS", "fb")).toBe("orange-gloss.webp");
  });

  it("при дублікатах бере перший у порядку DOM", () => {
    expect(utils.pickVariantImage(candidates, "orange-flame", "gloss", "fb")).toBe("orange-gloss.webp");
  });

  it("не плутає матеріали одного кольору", () => {
    expect(utils.pickVariantImage(candidates, "steel-blue", "gloss", "fb")).toBe("blue-gloss.webp");
  });

  it("фолбек: немає збігу, порожній вибір, немає кандидатів", () => {
    expect(utils.pickVariantImage(candidates, "core-black", "gloss", "fb")).toBe("fb");
    expect(utils.pickVariantImage(candidates, "", "gloss", "fb")).toBe("fb");
    expect(utils.pickVariantImage(candidates, "steel-blue", "", "fb")).toBe("fb");
    expect(utils.pickVariantImage([], "steel-blue", "gloss", "fb")).toBe("fb");
    expect(utils.pickVariantImage(undefined, "steel-blue", "gloss", "fb")).toBe("fb");
  });

  it("пропускає кандидатів без src", () => {
    const list = [{ color: "a", material: "b", src: "" }, { color: "a", material: "b", src: "ok.webp" }];
    expect(utils.pickVariantImage(list, "a", "b", "fb")).toBe("ok.webp");
  });
});

describe("composeProductName", () => {
  it("вшиває матеріал, колір і розмір", () => {
    const item = { name: "Table", material: "Oak", color: "Black", height: "75", radius: "90" };
    expect(utils.composeProductName(item)).toBe("Table, Oak, Black, 75x90 CM");
  });

  it("без розміру, якщо бракує height або radius, і без порожніх частин", () => {
    expect(utils.composeProductName({ name: "Table", height: "75", color: "Red" })).toBe("Table, Red");
  });

  it("обрізає до 255 символів", () => {
    expect(utils.composeProductName({ name: "x".repeat(300) })).toHaveLength(255);
  });
});

describe("mapCartToWfpArrays", () => {
  it("однаковий порядок у всіх масивах", () => {
    const cart = [
      { name: "A", material: "Oak", price: 1200, cnt: 1 },
      { name: "B", price: 85.5, cnt: 2 },
    ];
    expect(utils.mapCartToWfpArrays(cart)).toEqual({
      productName: ["A, Oak", "B"],
      productPrice: ["1200.00", "85.50"],
      productCount: ["1", "2"],
    });
  });

  it("порожній кошик -> порожні масиви", () => {
    expect(utils.mapCartToWfpArrays([])).toEqual({ productName: [], productPrice: [], productCount: [] });
  });
});

describe("buildWfpPayload", () => {
  const cart = [
    { name: "A", price: 1250.5, cnt: 2 },
    { name: "B", price: 100, cnt: 1 },
  ];

  it("amount = сума з дробовими цінами, масиви дзеркалять кошик", () => {
    const payload = utils.buildWfpPayload(cart);
    expect(payload.amount).toBe("2601.00");
    expect(payload.currency).toBe(utils.WFP_CURRENCY);
    expect(payload.productPrice).toEqual(["1250.50", "100.00"]);
    expect(payload.productCount).toEqual(["2", "1"]);
    expect(Number.isInteger(payload.orderDate)).toBe(true);
  });

  it("не містить серверних полів", () => {
    const payload = utils.buildWfpPayload(cart);
    [
      "merchantAccount",
      "merchantDomainName",
      "merchantSignature",
      "orderReference",
      "apiVersion",
      "serviceUrl",
      "returnUrl",
    ].forEach((field) => expect(payload).not.toHaveProperty(field));
  });
});

describe("кошик у localStorage", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("записує й читає позиції", () => {
    const cart = [{ name: "A", price: 1, cnt: 1 }];
    utils.setCartWithExpiry(cart);
    expect(utils.getCartWithExpiry()).toEqual(cart);
  });

  it("порожньо, якщо нічого не збережено", () => {
    expect(utils.getCartWithExpiry()).toEqual([]);
  });

  it("живе рівно TTL, після — очищається", () => {
    utils.setCartWithExpiry([{ name: "A", price: 1, cnt: 1 }]);
    vi.advanceTimersByTime(utils.CART_TTL_MS);
    expect(utils.getCartWithExpiry()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(utils.getCartWithExpiry()).toEqual([]);
    expect(globalThis.localStorage.getItem(utils.CART_STORAGE_KEY)).toBeNull();
  });

  it("битий JSON -> [] і ключ видалено", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    globalThis.localStorage.setItem(utils.CART_STORAGE_KEY, "{not json");
    expect(utils.getCartWithExpiry()).toEqual([]);
    expect(globalThis.localStorage.getItem(utils.CART_STORAGE_KEY)).toBeNull();
    errorSpy.mockRestore();
  });
});

describe("fetchWithRetry", () => {
  const originalFetch = globalThis.fetch;
  const response = (status) => ({ ok: status >= 200 && status < 300, status });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it("успіх з першої спроби — один виклик", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(response(200));
    const res = await utils.fetchWithRetry("/x", { method: "POST" });
    expect(res.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][1].method).toBe("POST");
    expect(globalThis.fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("5xx повторюється з паузами 800 і 1600 мс", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(response(500))
      .mockResolvedValueOnce(response(502))
      .mockResolvedValueOnce(response(200));

    const promise = utils.fetchWithRetry("/x");
    await vi.advanceTimersByTimeAsync(0);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(799);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1600);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    expect((await promise).status).toBe(200);
  });

  it("4xx не повторюється", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(response(404));
    const res = await utils.fetchWithRetry("/x");
    expect(res.status).toBe(404);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("мережева помилка на всіх спробах -> throw після 3 викликів", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const promise = utils.fetchWithRetry("/x");
    const assertion = expect(promise).rejects.toThrow("Failed to fetch");
    await vi.runAllTimersAsync();
    await assertion;
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });

  it("зависла спроба відміняється через таймаут і повторюється; після 3 — throw", async () => {
    // fetch, що відповідає лише на abort — як справжній fetch із signal
    globalThis.fetch = vi.fn(
      (url, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        })
    );

    const promise = utils.fetchWithRetry("/x");
    const assertion = expect(promise).rejects.toThrow("Aborted");

    await vi.advanceTimersByTimeAsync(utils.CHECKOUT_TIMEOUT_MS - 1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 800);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(utils.CHECKOUT_TIMEOUT_MS + 1600);
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(utils.CHECKOUT_TIMEOUT_MS);

    await assertion;
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
  });

  it("зависла спроба, а наступна успішна -> повертає відповідь", async () => {
    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(
        (url, { signal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          })
      )
      .mockResolvedValueOnce(response(200));

    const promise = utils.fetchWithRetry("/x");
    await vi.advanceTimersByTimeAsync(utils.CHECKOUT_TIMEOUT_MS + 800);
    expect((await promise).status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});

describe("buildProductVariantUrl", () => {
  it("додає color і material до відносного посилання", () => {
    expect(utils.buildProductVariantUrl("/products/table", "Orange Flame", "gloss")).toBe(
      "/products/table?color=orange-flame&material=gloss"
    );
  });

  it("абсолютне посилання лишається абсолютним", () => {
    expect(utils.buildProductVariantUrl("https://rae.webflow.io/products/t", "Black", "mat")).toBe(
      "https://rae.webflow.io/products/t?color=black&material=mat"
    );
  });

  it("замінює наявні color/material, зберігає інші параметри й hash", () => {
    expect(utils.buildProductVariantUrl("/p?a=1&color=old&material=old&b=2#x", "Red", "mat")).toBe(
      "/p?a=1&b=2&color=red&material=mat#x"
    );
  });

  it("порожнє значення не додається й не стирає наявний параметр", () => {
    expect(utils.buildProductVariantUrl("/p", "Red", "")).toBe("/p?color=red");
    expect(utils.buildProductVariantUrl("/p?material=mat", "Red", "")).toBe("/p?material=mat&color=red");
    expect(utils.buildProductVariantUrl("/p?a=1#h", "", "")).toBe("/p?a=1#h");
    expect(utils.buildProductVariantUrl("/p", undefined, null)).toBe("/p");
  });

  it("порожнє/відсутнє посилання повертається як є", () => {
    expect(utils.buildProductVariantUrl("", "a", "b")).toBe("");
    expect(utils.buildProductVariantUrl(undefined, "a", "b")).toBeUndefined();
  });

  it("спецсимволи в значенні кодуються", () => {
    expect(utils.buildProductVariantUrl("/p", 'a&b="x"', "")).toBe("/p?color=a%26b%3D%22x%22");
  });
});

describe("escapeHtml / safeHref", () => {
  it("екранує атрибутні спецсимволи", () => {
    expect(utils.escapeHtml(`"><img src=x onerror='a'>&`)).toBe(
      "&quot;&gt;&lt;img src=x onerror=&#39;a&#39;&gt;&amp;"
    );
    expect(utils.escapeHtml(undefined)).toBe("");
  });

  it("безпечні посилання проходять, небезпечні схеми -> #", () => {
    expect(utils.safeHref("/products/a?color=b")).toBe("/products/a?color=b");
    expect(utils.safeHref("https://x.io/a")).toBe("https://x.io/a");
    expect(utils.safeHref("javascript:alert(1)")).toBe("#");
    expect(utils.safeHref("  JaVaScRiPt:alert(1)")).toBe("#");
    expect(utils.safeHref("java\tscript:alert(1)")).toBe("#");
    expect(utils.safeHref("data:text/html,x")).toBe("#");
    expect(utils.safeHref(undefined)).toBe("");
  });
});

describe("resolveProductPageLink + safeHref (protocol-relative)", () => {
  it("data-product-page має пріоритет", () => {
    expect(utils.resolveProductPageLink("/products/a", "/products/b", true)).toBe("/products/a");
  });

  it("порожній/відсутній атрибут на сторінці товару -> pathname", () => {
    expect(utils.resolveProductPageLink("", "/products/coffee-table-form001-s", true)).toBe("/products/coffee-table-form001-s");
    expect(utils.resolveProductPageLink(undefined, "/products/x", true)).toBe("/products/x");
    expect(utils.resolveProductPageLink("  ", "/products/x", true)).toBe("/products/x");
  });

  it("каталожна картка без посилання -> порожньо; без pathname -> порожньо", () => {
    expect(utils.resolveProductPageLink("", "/", false)).toBe("");
    expect(utils.resolveProductPageLink(undefined, undefined, true)).toBe("");
  });

  it("повний ланцюг: порожній атрибут -> /products/slug?color=..&material=..", () => {
    const link = utils.resolveProductPageLink("", "/products/coffee-table-form001-s", true);
    expect(utils.buildProductVariantUrl(link, "Steel Blue", "mat")).toBe(
      "/products/coffee-table-form001-s?color=steel-blue&material=mat"
    );
  });

  it("safeHref блокує //host і /\\host", () => {
    expect(utils.safeHref("//evil.example/x")).toBe("#");
    expect(utils.safeHref("/\\evil.example/x")).toBe("#");
    expect(utils.safeHref("\\\\evil.example")).toBe("#");
    expect(utils.safeHref("/products/a")).toBe("/products/a");
  });
});

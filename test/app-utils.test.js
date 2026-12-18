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

  it("одна нормалізація toCount: числовий рядок і дробове рахуються, NaN/Infinity/від'ємне -> 0", () => {
    const cart = [{ cnt: 2 }, { cnt: "3" }, { cnt: NaN }, { cnt: Infinity }, { cnt: -4 }, { cnt: 1.5 }];
    expect(utils.cartItemCount(cart)).toBe(2 + 3 + 1);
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
    expect(payload.currency).toBe("UAH"); // = WFP_CURRENCY у validate-wfp.js, інакше checkout дасть 400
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

describe("safeImgSrc", () => {
  it("http(s) і відносні шляхи проходять", () => {
    expect(utils.safeImgSrc("https://cdn.x/a.jpg")).toBe("https://cdn.x/a.jpg");
    expect(utils.safeImgSrc("/img/a.jpg")).toBe("/img/a.jpg");
    expect(utils.safeImgSrc("img/a.jpg")).toBe("img/a.jpg");
  });

  it("небезпечне, порожнє й нерядкове -> порожній рядок", () => {
    ["javascript:alert(1)", " JaVa\tScript:alert(1)", "data:text/html,<b>", "vbscript:x", "//evil.io/a.png", "/\\evil.io", "#", "", "  "].forEach(
      (value) => expect(utils.safeImgSrc(value)).toBe("")
    );
    [null, undefined, 5, {}, ["a"], true].forEach((value) => expect(utils.safeImgSrc(value)).toBe(""));
  });
});

describe("toText / toSafeNumber / toCount", () => {
  it("toText: лише рядки й скінченні числа", () => {
    expect(utils.toText("Стіл & 'Рае'")).toBe("Стіл & 'Рае'");
    expect(utils.toText(5)).toBe("5");
    [null, undefined, {}, [], true, NaN, Infinity].forEach((v) => expect(utils.toText(v)).toBe(""));
  });

  it("toSafeNumber: числа й числові рядки, решта -> 0", () => {
    expect(utils.toSafeNumber(12.5)).toBe(12.5);
    expect(utils.toSafeNumber("12.5")).toBe(12.5);
    [null, undefined, "", "abc", {}, [], NaN, Infinity].forEach((v) => expect(utils.toSafeNumber(v)).toBe(0));
  });

  it("toCount: ціле >= 0", () => {
    expect(utils.toCount(3)).toBe(3);
    expect(utils.toCount("2")).toBe(2);
    expect(utils.toCount(2.7)).toBe(2);
    expect(utils.toCount(-4)).toBe(0);
    expect(utils.toCount({})).toBe(0);
  });
});

describe("cartTotal з недовіреними даними", () => {
  it("нечислові значення й не-обʼєкти не дають NaN", () => {
    expect(utils.cartTotal([{ price: 10, cnt: 2 }, null, "x", { price: {}, cnt: 1 }, { price: "5", cnt: "2" }])).toBe(30);
    expect(utils.cartTotal(null)).toBe(0);
  });
});

describe("getCartWithExpiry: items не масив", () => {
  it("обʼєкт замість масиву -> []", () => {
    localStorage.setItem(utils.CART_STORAGE_KEY, JSON.stringify({ items: { a: 1 }, savedAt: Date.now(), currency: utils.WFP_CURRENCY }));
    expect(utils.getCartWithExpiry()).toEqual([]);
    localStorage.clear();
  });
});

describe("доступність кошика", () => {
  it("кнопки +/− у шаблоні мають role, tabindex й екрановані aria-label з назвою", () => {
    const html = utils.buildCartItemHtml({ name: 'Стіл "<b>x</b>"', price: 1, cnt: 2 }, 0);
    expect(html).toContain('class="minus-btn" role="button" tabindex="0" aria-label="Зменшити кількість: Стіл &quot;&lt;b&gt;x&lt;/b&gt;&quot;"');
    expect(html).toContain('class="plus-btn" role="button" tabindex="0" aria-label="Збільшити кількість: Стіл');
    expect(html).not.toContain("<b>x</b>");
  });

  it("посилання .sum-image-wrap має екранований aria-label з назвою", () => {
    const html = utils.buildCartItemHtml({ name: '<i>T</i>', price: 1, cnt: 1 }, 0);
    expect(html).toContain('aria-label="&lt;i&gt;T&lt;/i&gt; — відкрити товар"');
    expect(utils.buildCartItemHtml({ name: null, price: 1, cnt: 1 }, 0)).toContain('aria-label="Відкрити товар"');
  });

  it("без назви aria-label без двокрапки", () => {
    const html = utils.buildCartItemHtml({ name: null, price: 1, cnt: 1 }, 0);
    expect(html).toContain('aria-label="Збільшити кількість"');
  });

  it("cartToggleLabel: з кількістю лише для непорожнього кошика", () => {
    expect(utils.cartToggleLabel(0)).toBe("Відкрити кошик");
    expect(utils.cartToggleLabel(undefined)).toBe("Відкрити кошик");
    expect(utils.cartToggleLabel(-3)).toBe("Відкрити кошик");
    expect(utils.cartToggleLabel(2)).toBe("Відкрити кошик, товарів: 2");
  });
});

describe("buildCartItemHtml", () => {
  const goodItem = {
    name: "Стіл О'Брайен & Co",
    imgSrc: "https://cdn.x/a.jpg",
    colorSample: "/s/orange.png",
    material: "Глянець",
    color: "Orange Flame",
    height: "45",
    radius: "60",
    cnt: 3,
    price: 100,
    productPageLink: "/products/a",
    colorValue: "Orange Flame",
    materialValue: "gloss",
  };

  it("нормальна позиція: структура, класи, кирилиця й апостроф без подвійного екранування", () => {
    const html = utils.buildCartItemHtml(goodItem, 2);
    expect(html).toContain('class="summary-product" data-index="2"');
    expect(html).toContain('href="/products/a?color=orange-flame&amp;material=gloss"');
    expect(html).toContain('<img src="https://cdn.x/a.jpg" loading="lazy" alt="" class="product-min-image">');
    expect(html).toContain('<img src="/s/orange.png" class="cart-product-img">');
    expect(html).toContain('<div class="sum-product-name">Стіл О&#39;Брайен &amp; Co</div>');
    expect(html).toContain('<div class="cart-product-material-wr flex-wrap"><div>Глянець</div></div>');
    expect(html).toContain('<span class="quantity">3</span>');
    ["minus-btn", "plus-btn", "sum-image-wrap", "cart-product-height", "cart-product-radius"].forEach((c) =>
      expect(html).toContain(c)
    );
  });

  // Парсимо як DOM-подібний рядок: жодних сирих небезпечних конструкцій
  it("шкідливі значення екрануються, небезпечні src відкидаються", () => {
    const html = utils.buildCartItemHtml(
      {
        ...goodItem,
        name: "<img src=x onerror=alert(1)>",
        imgSrc: 'x" onerror="alert(1)',
        colorSample: "data:text/html,<script>alert(1)</script>",
        material: '"><script>alert(1)</script>',
        height: "<b>1</b>",
        radius: { toString: () => "<i>" },
        productPageLink: 'javascript:alert("x")',
        cnt: "<u>9</u>",
      },
      '"><x>'
    );
    expect(html).not.toMatch(/<(script|b|i|u|x)\b/);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain('data-index="0"');
    expect(html).toContain('href="#"');
    // imgSrc з лапкою — відносний шлях, але лапка екранована, атрибут не виривається
    expect(html).toContain('src="x&quot; onerror=&quot;alert(1)"');
    // data: -> без src
    expect(html).toContain('<img class="cart-product-img">');
    expect(html).toContain('<span class="quantity">0</span>');
  });

  it("javascript: у imgSrc -> без src; нерядкові типи й null не падають", () => {
    const html = utils.buildCartItemHtml({ imgSrc: "javascript:alert(1)", name: null, material: 5, height: {}, radius: [], cnt: null }, 1);
    expect(html).toContain('<img loading="lazy" alt="" class="product-min-image">');
    expect(html).toContain('<div class="sum-product-name"></div>');
    expect(html).toContain("<div>5</div>");
    expect(() => utils.buildCartItemHtml(null, 0)).not.toThrow();
    expect(() => utils.buildCartItemHtml("str", 0)).not.toThrow();
  });
});

describe("нормалізація кількості: лічильник, сума, рядок узгоджені", () => {
  it.each([["2", 2], [-5, 0], [1.7, 1]])("cnt=%j -> %i усюди", (cnt, expected) => {
    const cart = [{ price: 10, cnt }];
    expect(utils.cartItemCount(cart)).toBe(expected);
    expect(utils.cartTotal(cart)).toBe(expected * 10);
    expect(utils.buildCartItemHtml(cart[0], 0)).toContain(`<span class="quantity">${expected}</span>`);
  });
});

describe("composeProductName / mapCartToWfpArrays зі сміттям", () => {
  it("не падає на null, нерядкових полях", () => {
    expect(utils.composeProductName(null)).toBe("");
    expect(utils.composeProductName({ name: { a: 1 }, material: "Mat", height: {}, radius: "5" })).toBe("Mat");
    expect(utils.mapCartToWfpArrays([{ name: "T", price: 1, cnt: "2" }]).productCount).toEqual(["2"]);
  });
});

describe("normalizeCartItems", () => {
  it("відкидає не-обʼєкти, без назви/ціни/кількості; нормалізує price і cnt", () => {
    const out = utils.normalizeCartItems([
      null, "x", 5, [], { name: "A", price: "10", cnt: "2" }, { name: "", price: 1, cnt: 1 },
      { name: "B", price: 0, cnt: 1 }, { name: "C", price: 5, cnt: 0 }, { name: {}, price: 5, cnt: 1 },
      { name: "D", price: 1.5, cnt: 1.9, extra: "k" },
    ]);
    expect(out).toEqual([
      { name: "A", price: 10, cnt: 2 },
      { name: "D", price: 1.5, cnt: 1, extra: "k" },
    ]);
    expect(utils.normalizeCartItems("nope")).toEqual([]);
  });
});

describe("getCartWithExpiry: валідація savedAt й позицій", () => {
  afterEach(() => localStorage.clear());
  const put = (items, savedAt, currency = utils.WFP_CURRENCY) =>
    localStorage.setItem(utils.CART_STORAGE_KEY, JSON.stringify({ items, savedAt, currency }));
  const good = { name: "A", price: 1, cnt: 1 };

  it("null-позиції відкидаються", () => {
    put([null, good], Date.now());
    expect(utils.getCartWithExpiry()).toEqual([good]);
  });

  it.each(["abc", null, 0, -1, Date.now() + 86400000])("savedAt=%j -> кошик прострочений", (savedAt) => {
    put([good], savedAt);
    expect(utils.getCartWithExpiry()).toEqual([]);
    expect(localStorage.getItem(utils.CART_STORAGE_KEY)).toBeNull();
  });

  it("запис без currency (старий кошик) -> [] і ключ видалено", () => {
    localStorage.setItem(utils.CART_STORAGE_KEY, JSON.stringify({ items: [good], savedAt: Date.now() }));
    expect(utils.getCartWithExpiry()).toEqual([]);
    expect(localStorage.getItem(utils.CART_STORAGE_KEY)).toBeNull();
  });

  it("currency не збігається з валютою оплати (USD) -> [] і ключ видалено", () => {
    put([good], Date.now(), "USD");
    expect(utils.getCartWithExpiry()).toEqual([]);
    expect(localStorage.getItem(utils.CART_STORAGE_KEY)).toBeNull();
  });

  it("currency збігається (UAH) -> кошик цілий", () => {
    put([good], Date.now(), "UAH");
    expect(utils.getCartWithExpiry()).toEqual([good]);
    expect(localStorage.getItem(utils.CART_STORAGE_KEY)).not.toBeNull();
  });

  it("setCartWithExpiry пише поточну валюту", () => {
    utils.setCartWithExpiry([good]);
    expect(JSON.parse(localStorage.getItem(utils.CART_STORAGE_KEY)).currency).toBe(utils.WFP_CURRENCY);
  });

  it("JSON null -> []", () => {
    localStorage.setItem(utils.CART_STORAGE_KEY, "null");
    expect(utils.getCartWithExpiry()).toEqual([]);
  });
});

describe("shouldCloseCartOnClick", () => {
  // Мінімальні фейки вузлів: closest() повертає збіг лише для селекторів із переліку зон.
  const dialog = { closest: () => null };
  const makeNode = (zones) => ({
    closest: (selector) => (zones.some((zone) => selector.split(", ").includes(zone)) ? {} : null),
  });
  const wrapper = makeNode([]); // .cart-wrap / .order-summary / порожній #cart-container

  it("клік по самому dialog (backdrop) закриває на десктопі й мобайлі", () => {
    expect(utils.shouldCloseCartOnClick(dialog, dialog, false)).toBe(true);
    expect(utils.shouldCloseCartOnClick(dialog, dialog, true)).toBe(true);
  });

  it("мобайл: порожня обгортка оверлею закриває", () => {
    expect(utils.shouldCloseCartOnClick(wrapper, dialog, true)).toBe(true);
  });

  it("десктоп: клік у вмісті панелі не закриває", () => {
    expect(utils.shouldCloseCartOnClick(wrapper, dialog, false)).toBe(false);
  });

  it.each([
    ".summary-product",
    ".cart-bottom",
    ".checkout-button",
    ".checkout-button-empty",
    ".cart-inner-empty-text",
    ".cart-inner-empty-wrap",
  ])("мобайл: клік у зоні %s не закриває", (zone) => {
    expect(utils.shouldCloseCartOnClick(makeNode([zone]), dialog, true)).toBe(false);
  });

  it("кожна зона вмісту є в CART_CONTENT_SELECTOR", () => {
    for (const zone of [".summary-product", ".cart-bottom", ".checkout-button", ".checkout-button-empty"]) {
      expect(utils.CART_CONTENT_SELECTOR.split(", ")).toContain(zone);
    }
  });

  it("порожні/некоректні аргументи не закривають і не кидають", () => {
    expect(utils.shouldCloseCartOnClick(null, dialog, true)).toBe(false);
    expect(utils.shouldCloseCartOnClick(wrapper, null, true)).toBe(false);
    expect(utils.shouldCloseCartOnClick({}, dialog, true)).toBe(false);
  });
});

describe("isKeyboardNavKey", () => {
  it("розпізнає навігаційні клавіші", () => {
    for (const key of ["Tab", "Enter", " ", "Escape", "ArrowDown", "Home", "PageUp"]) {
      expect(utils.isKeyboardNavKey(key)).toBe(true);
    }
  });

  it("ігнорує модифікатори, літери й нестроки", () => {
    for (const key of ["Shift", "Control", "Alt", "Meta", "a", "1", "", undefined, null, 9]) {
      expect(utils.isKeyboardNavKey(key)).toBe(false);
    }
  });

  it("клас модальності — rae-kbd", () => {
    expect(utils.KEYBOARD_MODALITY_CLASS).toBe("rae-kbd");
  });
});

describe("сторінка «Дякуємо»: параметри повернення", () => {
  it("parseReturnParams: валідні order і status", () => {
    expect(utils.parseReturnParams("?order=RAE_12345678&status=approved")).toEqual({
      orderReference: "RAE_12345678",
      status: "approved",
    });
    expect(utils.parseReturnParams("?status=%20Pending%20&order=RAE_00000001").status).toBe("pending");
  });

  it("parseReturnParams: невалідне або сміття -> порожні рядки", () => {
    const empty = { orderReference: "", status: "" };
    expect(utils.parseReturnParams("")).toEqual(empty);
    expect(utils.parseReturnParams(undefined)).toEqual(empty);
    expect(utils.parseReturnParams("?order=RAE_123&status=approved")).toEqual({ orderReference: "", status: "approved" });
    expect(utils.parseReturnParams("?order=RAE_123456789&status=declined").orderReference).toBe("");
    expect(utils.parseReturnParams("?order=RAE_12345678&status=declined").status).toBe("");
    expect(utils.parseReturnParams("?order=<script>&status=x")).toEqual(empty);
  });

  it("stripReturnParams: прибирає лише order і status", () => {
    expect(utils.stripReturnParams("?order=RAE_12345678&status=approved")).toBe("");
    expect(utils.stripReturnParams("?a=1&order=RAE_12345678&b=%20x&status=approved")).toBe("?a=1&b=%20x");
    expect(utils.stripReturnParams("?a=1")).toBe("?a=1");
    expect(utils.stripReturnParams(undefined)).toBe("");
  });

  it("parseStoredReturn: валідний запис і сміття", () => {
    expect(utils.parseStoredReturn(JSON.stringify({ orderReference: "RAE_12345678", status: "approved", cleared: true }))).toEqual({
      orderReference: "RAE_12345678",
      status: "approved",
      cleared: true,
    });
    expect(utils.parseStoredReturn(JSON.stringify({ orderReference: "RAE_1", status: "approved" }))).toBeNull();
    expect(utils.parseStoredReturn(JSON.stringify({ orderReference: "RAE_12345678", status: "unknown" }))).toBeNull();
    expect(utils.parseStoredReturn("{oops")).toBeNull();
    expect(utils.parseStoredReturn(null)).toBeNull();
    expect(utils.parseStoredReturn("null")).toBeNull();
  });

  const approved = { orderReference: "RAE_12345678", status: "approved" };

  it("resolveReturnView: approved з адреси -> очистити кошик й запам'ятати", () => {
    const view = utils.resolveReturnView(approved, null);
    expect(view.state).toBe("approved");
    expect(view.orderReference).toBe("RAE_12345678");
    expect(view.clearCart).toBe(true);
    expect(view.record).toEqual({ orderReference: "RAE_12345678", status: "approved", cleared: true });
  });

  it("resolveReturnView: pending не чіпає кошик", () => {
    const view = utils.resolveReturnView({ orderReference: "RAE_12345678", status: "pending" }, null);
    expect(view.state).toBe("pending");
    expect(view.clearCart).toBe(false);
    expect(view.record.cleared).toBe(false);
  });

  it("resolveReturnView: перезавантаження (без параметрів) показує запис, кошик не чистить", () => {
    const stored = { orderReference: "RAE_12345678", status: "approved", cleared: true };
    const view = utils.resolveReturnView({ orderReference: "", status: "" }, stored);
    expect(view).toMatchObject({ state: "approved", orderReference: "RAE_12345678", clearCart: false });
  });

  it("resolveReturnView: те саме посилання вдруге не чистить кошик повторно", () => {
    const stored = { orderReference: "RAE_12345678", status: "approved", cleared: true };
    const view = utils.resolveReturnView(approved, stored);
    expect(view.clearCart).toBe(false);
    expect(view.record.cleared).toBe(true);
  });

  it("resolveReturnView: інше замовлення чистить кошик знову", () => {
    const stored = { orderReference: "RAE_00000001", status: "approved", cleared: true };
    expect(utils.resolveReturnView(approved, stored).clearCart).toBe(true);
  });

  it("resolveReturnView: pending -> approved того ж замовлення чистить кошик", () => {
    const stored = { orderReference: "RAE_12345678", status: "pending", cleared: false };
    expect(utils.resolveReturnView(approved, stored).clearCart).toBe(true);
  });

  it("resolveReturnView: прямий захід, status без номера або сміття -> unknown без очищення", () => {
    const unknown = { state: "unknown", orderReference: "", clearCart: false, record: null };
    expect(utils.resolveReturnView({ orderReference: "", status: "" }, null)).toEqual(unknown);
    expect(utils.resolveReturnView({ orderReference: "", status: "approved" }, null)).toEqual(unknown);
    expect(utils.resolveReturnView(undefined, null)).toEqual(unknown);
    expect(utils.resolveReturnView({ orderReference: "RAE_12", status: "approved" }, null).clearCart).toBe(false);
  });
});

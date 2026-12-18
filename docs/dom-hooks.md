# DOM-хуки: контракт із Webflow

`public/app.js` не рендерить розмітку сторінки — він знаходить її за селекторами й
навішує поведінку. Усе, що перелічено нижче, скрипт **очікує знайти** в розмітці
Webflow-сайту Rae.

> **Це контракт.** Перейменування класу або `data-*` атрибута в Webflow ламає скрипт
> **мовчки**: `querySelector` поверне `null`, обробник не навісить, помилки в консолі
> може не бути взагалі. Будь-яка зміна класів у Webflow звіряється з цим файлом.

## Картка товару

| Хук | Призначення |
|---|---|
| `.product` | Корінь картки товару; від нього `addToCart` читає всі `data-*` |
| `data-name` | Назва товару (обов'язково — без неї товар не додається) |
| `data-price` | Ціна (обов'язково). Контракт: звичайне число — `1250` або `1250.50`, без символу валюти й ком. Скрипт лишає цифри й крапку і округлює до центів (тож `$1,250.00` теж стане 1250, але на це не покладатись). Невалідна або нульова ціна → товар не додається, `console.warn` |
| `data-img-src` | Мініатюра для позиції кошика — **лише фолбек**: на сторінці товару береться зображення вибраного варіанта (див. «Зображення варіантів») |
| `data-product-page` | Посилання на сторінку товару з кошика |
| `data-product-height` | Висота, см |
| `data-product-radius` | Радіус/ширина, см |
| `data-product-material` | Матеріал; проставляється скриптом з радіо-інпута. **Запасний варіант**: у момент додавання береться `:checked` |
| `data-product-color` | Колір; проставляється скриптом з радіо-інпута. **Запасний варіант**: у момент додавання береться `:checked` |
| `data-product-color-sample` | URL зразка кольору; проставляється скриптом |

Значення `"undefined"` / `"null"` / порожнє в `height`, `radius`, `material`
нормалізуються до `""`.

## Обгортка товару (сторінка товару)

| Хук | Призначення |
|---|---|
| `[data-item="product-wrapper"]` | Спільний контейнер радіо-інпутів і `.product`; від інпута шукається через `closest()` |

## Вибір конфігурації

| Хук | Призначення |
|---|---|
| `input[name="product-material"]` | Радіо-група матеріалу |
| `data-material` (на інпуті) | Значення, що піде в `data-product-material` |
| `input[name="product-color"]` | Радіо-група кольору |
| `data-color` (на інпуті) | Значення, що піде в `data-product-color` |
| `data-color-sample` (на інпуті) | URL зразка → `data-product-color-sample` |

**Джерело правди в момент `addToCart`** — позначені радіо в межах `[data-item="product-wrapper"]`:
`input[name="product-color"]:checked` і `input[name="product-material"]:checked`. Колір,
матеріал і `colorSample` беруться з них; `data-product-*` на `.product` використовуються лише
якщо радіо немає (картки каталогу). Причина: inline-скрипт Products Template відновлює вибір
(`?color=&material=`, `sessionStorage`) через `input.checked = ...` **без події `change`**,
тож `data-product-*` можуть відставати від того, що позначено на екрані.

Значення двох видів — не плутати (на Products Template):

| Де | Колір | Матеріал |
|---|---|---|
| `value` інпута | `Orange Flame` | `gloss` / `mat` |
| `data-color` / `data-material` інпута | `Orange Flame` | `Глянець` / `Матовий` (читабельна підпис — іде в кошик і лист) |
| `data-color` / `data-material` зображення | `orange-flame` (slug) | `gloss` / `mat` |

Для зіставлення із зображеннями використовується **атрибут `value`** інпута, нормалізований
`normalizeOptionValue` (trim, lowercase, пробіли → `-`); якщо `value` порожній — `data-*`.

Якщо жодне радіо групи не позначене, скрипт програмно вмикає перше (`checked = true` + `change`).
Вже позначене (наприклад, відновлене з URL) не чіпається; для нього лише синхронізуються
запасні `data-product-*`.

## Зображення варіантів (мініатюра кошика)

| Хук | Призначення |
|---|---|
| `.product-images-list` | Контейнер зображень варіантів на сторінці товару (перший слайд Swiper) |
| `.product-images-list [data-color][data-material]` | Зображення варіанта: сам `<img>` або обгортка з `<img>` всередині. Обидва атрибути обов'язкові |
| `.swiper-slide-duplicate` | Клони слайдів Swiper (`loop: true`) — скрипт їх пропускає |

`imgSrc` позиції кошика = `src` **першого** (у порядку DOM, поза клонами Swiper) елемента, у
якого нормалізовані `data-color` і `data-material` збігаються з вибраними. Не залежить від
класу `is-active` (його ставить чужий скрипт, таймінг не гарантований). Немає збігу (інші
сторінки, каталог, «Multicolor» — `div[data-color="multicolor"]` без `data-material`) →
фолбек на `data-img-src` з `.product`.

Позиція кошика = товар + колір + матеріал + height + radius: та сама комбінація → `cnt += 1`,
інша → окрема позиція зі своєю мініатюрою.

## Посилання з кошика на варіант

Клік по `.sum-image-wrap` (єдине посилання на товар у позиції) відкриває сторінку товару з тією
ж комбінацією. `addToCart` зберігає в позиції машинні ключі `colorValue` / `materialValue` —
атрибути `value` позначених радіо (`Orange Flame`, `gloss`). `renderCart` будує href через
`buildProductVariantUrl(productPageLink, colorValue, materialValue)`:
`<productPageLink>?color=orange-flame&material=gloss` (нормалізація `normalizeOptionValue`;
наявні параметри й hash зберігаються, `color`/`material` замінюються).

**Залежність від Webflow:** inline-скрипт Products Template при завантаженні читає саме
`?color=` і `?material=` (пріоритет над `sessionStorage`) і порівнює з нормалізованим `input.value`.
Зміна формату параметрів або `value` радіо в Webflow ламає відновлення вибору.

**Фолбек `data-product-page`:** на staging цей атрибут у `.product` порожній (`""`) на всіх
сторінках `/products/*`. Якщо він порожній/відсутній, а картка — сама сторінка товару (є позначені
радіо варіантів), `addToCart` бере `location.pathname` (без query/hash) через чисту
`resolveProductPageLink`. Каталожна картка без радіо й без атрибута лишається з порожнім посиланням.
`safeHref` також замінює protocol-relative `//host` і `/\host` на `#`.

Старі позиції без `colorValue`/`materialValue` і картки без радіо — посилання без query, як раніше.
Href проходить `safeHref` (лише http/https/відносні, інакше `#`) і `escapeHtml`, бо кошик у
localStorage — недовірені дані.

## Безпека рендера кошика (localStorage — недовірені дані)

Розмітку позиції будує чиста `buildCartItemHtml(item, index)` (`RaeCartUtils`); класи й структура
незмінні. Усі поля екрануються `escapeHtml(toText(...))`: нерядки/нескінченні числа (null, обʼєкти,
масиви) -> порожній текст. `data-index` і `.quantity` — числа (`toCount`). `src` обох `<img>`
(`imgSrc`, `colorSample`) проходить `safeImgSrc` (лише http(s) і відносні шляхи): небезпечне або
невалідне значення -> **атрибут `src` не виводиться** (порожня мініатюра/зразок, без плейсхолдера).
Сума (`cartTotal`) ігнорує нечислові значення й не-обʼєкти (дають 0, не NaN).

Читання кошика (`getCartWithExpiry`) нормалізує позиції через `normalizeCartItems`: лишаються
лише обʼєкти з непорожньою назвою, `price > 0` і `cnt >= 1` (`price`/`cnt` приводяться до чисел,
`cnt` — через `toCount`). Решта **мовчки відкидається** й зникає з localStorage при наступному
записі. Кошик з невалідним `savedAt` (нечисловий, ≤ 0, у майбутньому) або старший за TTL
вважається простроченим і видаляється. Запис кошика — `{items, savedAt, currency}`, `currency` = `WFP_CURRENCY`
(зараз `UAH`); запис з іншою валютою або без поля (старий кошик у попередній валюті) видаляється й читається як
порожній кошик — ціни не переносяться між валютами. Кількість усюди (лічильник, сума, рядок, payload checkout)
рахується однаково — `toCount`.

## Додавання в кошик

| Хук | Призначення |
|---|---|
| `.js-add-to-cart` | Кнопка/посилання "додати"; обробник делегований на `document`. Якщо це `<a>` — `preventDefault()` |

Після **успішного** додавання (`addToCart` повертає `true`) кошик одразу відкривається через
`openCartModal`: якщо на сторінці є `#cart-product-main` — він (перемикач
`#cart-product-toggle-btn`), інакше `#cart-global-main` (`#cart-global-toggle-btn`); немає жодної
модалки — лише додавання. Уже відкриту модалку повторно не відкриваємо (`showModal()` на відкритому
`<dialog>` кидає `InvalidStateError`). Невдале додавання (немає `data-name` / валідної `data-price`,
`.product` не знайдено → `false`) кошик **не** відкриває. Якщо задано `CART_PAGE_URL` — лише
редірект, без модалки.

## Кошик

| Хук | Призначення |
|---|---|
| `#cart-container` | Контейнер, у який рендеряться позиції (`innerHTML`) |
| `.cart-bottom` | Шапка/підвал кошика. Порожній кошик: скрипт додає клас `.is-empty` (і прибирає inline `display`); `public/app.css` на **всіх ширинах** показує смугу «[іконка] КОШИК» (решту й логотип `.checkout-logo-link` ховає, смуга не клікабельна: `pointer-events: none`, без hover). Непорожній: `.is-empty` знято, `display: block` |
| `.checkout-cost` | Сума замовлення (текст) |
| `.summary-product[data-index]` | Позиція кошика; `data-index` — індекс у масиві localStorage |

## Кількість і видалення

| Хук | Призначення |
|---|---|
| `.plus-btn` | +1 до позиції |
| `.minus-btn` | −1; на 1 → видалення позиції |
| `.remove-btn` | Видалити позицію |
| `.quantity` | Число всередині позиції (рендериться скриптом) |

## Лічильник у хедері

| Хук | Призначення |
|---|---|
| `.cart-total-quantity` | Загальна кількість товарів; оновлюється в усіх знайдених елементах |

## Модалки кошика

| Хук | Призначення |
|---|---|
| `#cart-global-el` | Обгортка глобальної кнопки кошика; показується завжди (`display:flex` з `updateGlobalCartQuantity`), також при порожньому кошику. Видалення останньої позиції не закриває відкриту модалку — лишається порожній стан |
| `#cart-global-toggle-btn` | Відкриває глобальну модалку. Розмітка: `.cart-btn-main > div` («(`<span.cart-total-quantity>`)», безкласовий div) + `div` «КОШИК», далі `.cart-btn-icon-wr`. `updateGlobalCartQuantity` ставить клас `is-empty` при 0 товарів — `app.css` тоді ховає весь div «(N)» (`.cart-btn-main > div:has(.cart-total-quantity)`), лишається «КОШИК» + іконка. Не міняти безкласову обгортку «(N)» у Webflow без правки селектора |
| `#cart-global-main` | `<dialog>` глобального кошика (`showModal()` / `close()`) |
| `[data-cart-global-button="close"]` | Кнопка закриття глобальної модалки |
| `#cart-product-toggle-btn` | Відкриває модалку кошика на сторінці товару |
| `#cart-product-main` | `<dialog>` кошика на сторінці товару |
| `[data-cart-product-button="close"]` | Кнопка закриття модалки на сторінці товару |
| `#cart-product-total-el` | Лічильник біля кнопки на сторінці товару (opacity 0/1) |

Обидві модалки — нативні `<dialog>`; відкриваються єдиною `openCartModal(holder, toggleBtn)`
(`showModal()` лише якщо закрита, `aria-expanded="true"`, на `max-width: 767px` — `no-scroll` на
`<html>` і touch-scroll-guard), закриваються подією `close` (`aria-expanded="false"`, зняття блокування).

**Закриття кліком по оверлею** (чиста `shouldCloseCartOnClick`, `RaeCartUtils`):
- Десктоп: клік по backdrop (`e.target === <dialog>`) закриває, клік у панелі — ні.
- Мобайл і планшет (`max-width: 991px`, брейкпойнти main/medium): на 375px `.cart-wrap` (`position: fixed`), `.order-summary` і
  `#cart-container.sum-wrap` розтягнуті на весь екран, тож «оверлей» — це порожні частини цих
  обгорток (а також `.cart-close-btn-wr`). Закриває клік скрізь, **крім** зон вмісту
  (`CART_CONTENT_SELECTOR`): `.summary-product` (і все всередині: `.sum-image-wrap`, `.plus-btn`,
  `.minus-btn`; окремої кнопки видалення в шаблоні немає — позицію прибирає `−` при кількості 1), `.cart-bottom` / `.checkout-button` (підвал із сумою й
  «ОФОРМИТИ ПОКУПКУ»), `.checkout-button-empty` і `.cart-inner-empty-wrap` (увесь блок порожнього кошика, зокрема текст і посилання).
  Перевірка — `target.closest(CART_CONTENT_SELECTOR)`, тож новий вміст у кошику треба додати в
  цей селектор, інакше клік по ньому закриватиме кошик.
- Протягом 400 мс після відкриття закриття по кліку (оверлей і хрестик) ігнорується (подвійний тап по «додати» не закриває кошик).
- Поки є `dialog[open]`, події `touchstart/touchmove/touchend/wheel` з діалогу не доходять до `window` (інлайн-скрипт Webflow на сторінці товару перемикає товар свайпом/колесом).
- Клік, між `pointerdown` і `click` якого вказівник зсунувся понад 10px (кінець свайпу/скролу),
  кошик не закриває.
- Перейменування/видалення цих класів у Webflow ламає і рендер, і це закриття.

> **Обережно з дублюванням ID.** `#cart-container` і кнопки закриття мають бути в
> DOM в однині. Дубльовані ID (та сама розмітка кошика в глобальній модалці й у модалці
> сторінки товару) призводять до того, що рендер потрапляє лише в перший знайдений
> контейнер, а другий лишається порожнім.

## Оформлення

| Хук | Призначення |
|---|---|
| `.checkout-button` | Запускає checkout. Обробник делегований; захист від подвійного кліку — `aria-disabled="true"` |
| `.checkout-button-empty` | Посилання "перейти до каталогу" в порожньому кошику (рендериться скриптом, не з Webflow) |
| `.is-loading` | Клас, який скрипт вішає на `.checkout-button` під час запиту — стилюється в Webflow |

Порожній стан кошика (смуга + текст «Ваш кошик пустий» + посилання) однаковий на всіх ширинах; загальні правила в `public/app.css` поза медіазапитами, текст «КОШИК» — `::after` на `.cart-bottom.is-empty .subtotal-row`. На ≥768px розміри порожнього стану в rem з розрахунком на 1rem = 14.4px (1440px), бо root font-size у Webflow там «плаває» (768–991: ≈1.2vw, 992–1600: ≈1vw, далі 16px) — смуга масштабується разом із сайтом, але не менше 51px заввишки, 14px тексту й 16px іконки (`max(…rem, 51px|14px|16px)`, рішення користувача — інакше на планшеті ~34px/9px); для обнулення відступів `.sum-wrap` використано `:has(.cart-inner-empty-wrap)`. Решта мобільних стилів (смуга відкритого кошика 51px, картки, хрестик) — `@media (max-width: 767px)`, розміри в rem (на ≤767px root завжди 16px, тож 1rem = 16px). Обробник checkout ігнорує клік усередині `.cart-bottom.is-empty`.

Картки кошика на ≤767px (макет Figma `296:1794`: «−» зліва, «+» справа, «(N)» перед назвою)
стилює `app.css` grid'ом **поверх** розмітки `buildCartItemHtml`, без зміни HTML. Сітка залежить
від внутрішніх класів шаблону: `.sum-info`, `.sum-col.is-02 > .flex-wrap`, `.quantity-wrap`
(отримують `display: contents`), `.cart-quantity-text`, `.sum-product-name`,
`.cart-product-info`, `.cart-product-color`. Перейменування чи нова обгортка в шаблоні мовчки
ламає мобільну картку — правити разом з `app.css`.

Стан «Обробка...» міняє лише текст `.checkout-button-text` (розмітка смуги — іконка, `.cart-total-quantity`, `.checkout-cost` — лишається цілою); якщо такого елемента немає — текст усієї кнопки.

`.checkout-button` у Webflow — це зазвичай `<a>` або `<div>`, а не `<button>`, тому
властивість `disabled` на ньому не працює: стан блокування зберігається в
`aria-disabled`.

Після «Назад» зі сторінки оплати WFP браузер відновлює сторінку з bfcache разом зі
станом «Обробка...». Обробник `pageshow` (`event.persisted`) знімає `aria-disabled` /
`.is-loading`, повертає текст кнопки й перемальовує кошик.

Глобальний кошик (`#cart-global-main`) на планшеті 768–991px — панель знизу, як на десктопі.
Webflow на брейкпойнті medium прибирає з `.sum-wrap` блюр, фон і бічні відступи, а блюр
`::backdrop` для глобального кошика діє лише <768, тому `app.css` повертає на 768–991 десктопний
вигляд: `backdrop-filter: blur(18px)`, фон 5% чорного, відступи 1rem (лише з товарами) і картку
в межах відступів. Кошик сторінки товару (`#cart-product-main`) на планшеті — повноекранний з
блюром `::backdrop`, ці правила його не стосуються.

## Глобальна кнопка кошика на головній: згасання над секцією

| Хук | Призначення |
|---|---|
| `.cart-visibility-wr` | Обгортка всього глобального кошика (`#cart-global-el` + `<dialog id="cart-global-main">`). Скрипт ставить на неї класи стану |
| `.philosophy-in-interior` | Секція-тригер (лише головна). Кнопка видима **лише вище** неї |
| `#cart-global-toggle-btn` (`.cart-btn.is-global`) | Лежить усередині обгортки; `transition` кнопки (hover-фон) не змінюється |

Логіка `setupCartBtnHideOverSection` (`app.js`, `IntersectionObserver`, threshold 0). Умова «приховано» —
`boundingClientRect.top` секції < нижнього краю viewport: коли верх секції зайшов у viewport, уся обгортка
(смуга з фоном/блюром і кнопка) згасає 0.5s ease, потім обгортка отримує `display: none`; на самій секції й **усіх блоках нижче** (секцію
проскролили повністю) кнопка НЕ повертається. Показ лише коли секція повністю нижче viewport
(`top >= bottom`): знімається `display:none`, reflow, `opacity` → 1 за 0.5s.

Класи на `.cart-visibility-wr` (ставить скрипт, у Webflow не задавати): `is-cart-faded` (на самій обгортці
`opacity:0; pointer-events:none`) і `is-cart-hidden` (`display:none`, ставиться після `transitionend` по
`opacity` або через 550 мс; специфічність `.cart-visibility-wr.is-cart-hidden` перебиває вбудований
Webflow-стиль `.cart-visibility-wr { display: block }`). Стилі — `public/app.css`: `transition: opacity 0.5s ease` на `.cart-visibility-wr`; `transitionend` слухається
на обгортці.

- Швидка прокрутка туди-назад до завершення згасання `display:none` не ставить (transition розвертається).
- Поки відкрита `#cart-global-main` (вона всередині обгортки, а `pointer-events` успадковується і `display:none`
  сховав би її), обгортку **не згасаємо й не ховаємо**; модалка завжди видима й клікабельна. Після `close`, якщо
  верх секції у viewport або вище, обгортка згасає й ховається. Модалку відкрили посеред згасання — згасання скасовується.
- Фокус на кнопці знімається (`blur`) на початку згасання; під час згасання `pointer-events: none` на обгортці.
- `prefers-reduced-motion: reduce` — `transition: none` на `.cart-visibility-wr`, без анімації (одразу `display:none` / показ).
- Початковий стан (завантаження/перезавантаження посеред чи внизу сторінки, якір) — без анімації протягом
  ~400 мс після `load`.
- Немає `.philosophy-in-interior`, `.cart-visibility-wr` або `#cart-global-toggle-btn` (сторінки товару) — нічого не робить.
- `updateGlobalCartQuantity` ставить `display:flex` на `#cart-global-el` (всередині обгортки) — не конфліктує:
  ховається саме `.cart-visibility-wr`. Перейменування цих класів у Webflow мовчки вимикає поведінку.
- Харнес: `test/cart-hide-preview.html` (без фону на `.cart-global-btn`).

## Доступність (клавіатура, ролі, фокус)

Webflow-елементи нижче — звичайні `div` без ролі, тож **атрибути ставить `app.js`** (у Webflow
їх дублювати не треба). Зміна в Webflow — лише за домовленістю: скрипт перезапише `role`/`tabindex`/`aria-label`.

| Елемент | Що ставить скрипт |
|---|---|
| `#cart-global-toggle-btn`, `#cart-product-toggle-btn` | `role="button"`, `tabindex="0"`, `aria-label` «Відкрити кошик» / «Відкрити кошик, товарів: N» (оновлює `updateGlobalCartQuantity`), `aria-controls`, `aria-expanded` (`setupCartModal`) |
| `[data-cart-global-button="close"]`, `[data-cart-product-button="close"]` | `role="button"`, `tabindex="0"`, `aria-label="Закрити кошик"`. На десктопі (≥992px) хрестик у Webflow `display:none`, там кошик закривається `Esc` (нативний `<dialog>`) або кліком по backdrop |
| `.checkout-button` | `role="button"`, `aria-label="Оформити покупку"`; порожній кошик (`.cart-bottom.is-empty`) — `tabindex="-1"` + `aria-disabled="true"` (не в порядку Tab), непорожній — `tabindex="0"` і без `aria-disabled` (під час запиту `aria-disabled` тримає `setCheckoutButtonLoading`). Синхронізує `syncCheckoutA11y()` у кінці `renderCart` |
| `.checkout-button .checkout-logo-link` | `tabindex="-1"`, `aria-hidden="true"` (вкладений інтерактивний елемент) |
| `.plus-btn`, `.minus-btn` | у шаблоні `buildCartItemHtml`: `role="button"`, `tabindex="0"`, `aria-label` «Збільшити/Зменшити кількість: <назва позиції>» (назва екранується) |
| `.sum-image-wrap` (посилання на товар) | у шаблоні: `aria-label="<назва> — відкрити товар"` (екранується), `alt` зображення порожній |
| `<dialog>` кошика | `aria-label="Кошик"`, `tabindex="-1"` (ставить `openCartModal`) |

- **Клавіатура:** один делегований `keydown` на `document`: Enter/Space на цих елементах (`role="button"`, не нативні
  `<button>`/`<a>`) = `el.click()` (`detail === 0`); Space — `preventDefault`, утримання клавіші (`e.repeat`) дію не дублює.
  Усі обробники кліку, `aria-disabled` і захист 400 мс після відкриття діють однаково для миші й клавіатури.
- **Фокус:** `openCartModal` після `showModal()` фокусує сам `<dialog>` (озвучується «Кошик»; без цього браузер міг
  би взяти невидиме лого), далі Tab: підвал/«Оформити», позиції (`+`/`−`), хрестик. При `close()` браузер повертає фокус
  на перемикач. Після +/− з клавіатури `renderCart` перемальовує список, тож `restoreItemFocus` повертає фокус на ту саму
  кнопку (позицію видалено — на діалог).
- **Видимий фокус:** `:focus-visible` в `public/app.css`: біле кільце + чорна тінь (на смузі checkout — біле кільце всередині смуги). Селектори з префіксом `html body`, щоб перебити Webflow-правило `[tabindex]:focus-visible` (синій outline); товщина `max(0.125rem, 2px)` (на 1280 root 12.8px). Кільце показується **лише коли `<html>` має клас `rae-kbd`** (селектори в `app.css` — `html.rae-kbd body …:focus-visible`): `app.js` додає його на `keydown` навігаційної клавіші (`RaeCartUtils.isKeyboardNavKey`: Tab, Enter, Space, Esc, стрілки, Home/End, PageUp/Down) і знімає на `pointerdown`/`mousedown`/`touchstart`. Так тап/клік не лишає кільця на мобайлі/планшеті (iOS Safari вмикав `:focus-visible` після програмного `focus()` на діалог і повернення фокуса). Клас `rae-kbd` ставить скрипт — у Webflow його не задавати. Нова кнопка → додати селектор у блок `html.rae-kbd body …:focus-visible`.
- **Порожній глобальний кошик** (`#cart-global-main`): посилання `.checkout-button-empty` ховається правилом `app.css` (`display:none`, ми вже в каталозі); у `#cart-product-main` лишається. Фокусованих елементів у ньому нема — закриття Esc.
- Нова кнопка кошика → додати її селектор у `KEYBOARD_BUTTON_SELECTOR` (`app.js`) і `makeButton(...)`, а в `app.css` — у блок `:focus-visible`.

## Аналітика: кукі-банер (згода) і сторінка «Дякуємо» (`public/analytics.js`)

Це хуки **`analytics.js`** і скрипта банера, а не `app.js` (`analytics.js` — у Head Webflow, раніше за
`app.js`). Поки `ANALYTICS_CONFIG.enabled === false`, `analytics.js` нічого з нижченаведеного не чіпає. Опис — [analytics.md](analytics.md).

| Хук | Призначення |
|---|---|
| `#cookie-banner` | Кукі-банер (клас `.cookie`). У Webflow **прихований за замовчуванням** (`display:none`). Показує його скрипт у Webflow Custom code (Footer, блок «Cookie banner»): `display:block`, поки немає чинної згоди. **Не** `analytics.js` |
| `#cookie-btn` | Кнопка «Погодитись» всередині банера (це `div`: скрипт додає `role="button"`, `tabindex="0"`, Enter/Space = клік). Клік ховає банер, пише `localStorage.rae_cookie_consent` (мітка часу, мс) і шле подію `rae:cookie-consent` на `window`. Кнопки закриття/«Відхилити» немає — банер видно, доки людина не погодиться |
| `[data-rae-thank-you]` | Маркер сторінки «Дякуємо» (довільний елемент, напр. секція). Без нього `purchase` не стріляє. Ставиться **лише** на сторінку успішної оплати |

**Контракт банер ↔ `analytics.js`.** `analytics.js` власної логіки банера не має (атрибутів
`data-rae-cookie-banner*` більше немає) і лише читає згоду: `rae_cookie_consent` чинний, якщо
`0 < вік < 365 діб` (`RaeAnalyticsUtils.hasValidConsent`), або слухає подію `rae:cookie-consent`
(шлеться одразу після кліку, навіть якщо localStorage недоступний). Ключ, термін і назва події
дублюються в скрипті банера (Webflow) і в `analytics.js` — міняти лише разом. Старий ключ
`rae_cookie_banner_closed` (клік «Зрозуміло») згодою не є й ігнорується. Копія скрипта банера —
у `test/local-preview.html` і `test/analytics-preview.html`.

Відсутність банера/кнопки — не помилка (аналітика просто не стартує без згоди). Ключі localStorage
аналітики: `rae_cookie_consent`, `rae_pending_purchase`, `rae_analytics_sent_orders`, `rae_analytics_debug`.
Крім `rae_cookie_consent` і `rae_analytics_debug`, вони пишуться лише після згоди.

Хуки `app.js` для аналітики нових класів не додають: `view_item` шукає `.product` + радіо
`input[name="product-color"|"product-material"]` у `[data-item="product-wrapper"]` (або єдиний `.product`
на сторінці); решта подій — з дій кошика, що вже описані вище.

## Сторінка «Дякуємо» (`/thank-you`)

Сторінка Webflow (pageId `6b2514a99296a54884dd1c54`), куди `wfp-return` веде після оплати:
`?order=RAE_12345678&status=approved|pending` (без параметрів — статус невідомий). Логіка —
`initThankYouPage` у `public/app.js` (чисті функції `parseReturnParams`, `stripReturnParams`,
`parseStoredReturn`, `resolveReturnView` — в `RaeCartUtils`). Сторінка працює й без кошика в DOM.

| Хук | Призначення |
|---|---|
| `[data-rae-thank-you]` | Маркер сторінки (секція `.thanks-section`). Читає і `analytics.js` (`purchase`), і `app.js` |
| `[data-rae-return-state="approved\|pending\|unknown"]` | Три блоки тексту стану (`.thanks-state`). Скрипт лише перемикає клас `is-active` (у Webflow базово `display:none`, `.thanks-state.is-active` — `display:block`). `unknown` має `is-active` у розмітці — видно без JS |
| `[data-rae-order-block]` | Блок номера (`.thanks-order`): `is-active` додається, лише коли є валідний номер |
| `[data-rae-order-number]` | Елемент значення; `textContent` = `RAE_########`. Має `data-clarity-mask="true"` (номер не потрапляє у відеозаписи Clarity) — **не прибирати** |

Поведінка: `approved` + валідний номер -> `localStorage.cart` видаляється (один раз на покупку);
`pending`/`unknown`, перезавантаження й повторне відкриття того ж посилання **в тій самій вкладці** кошик не чіпають
(у новій вкладці мітки немає — посилання очистить кошик знову, див. prod-checklist, розділ 6). Запис
`sessionStorage.rae_last_return = {orderReference, status, cleared}` (лише поточна вкладка) повертає стан і
номер після перезавантаження. Запис видаляється, коли покупець починає нову оплату: у `submitOrder`, після успішної відповіді checkout і перед переходом на WayForPay (`forgetLastReturn`); невдалий checkout запис не чіпає. Тож «Дякуємо» без параметрів після нової спроби — `unknown`. Прямий захід у новій вкладці -> `unknown`. Класи `thanks-*`, `is-active`
(комбо до `thanks-state`/`thanks-order`) — Webflow-стилі сторінки; `.button.mod--thanks` — сіра кнопка «На
головну». Харнес — `test/thank-you-preview.html`.

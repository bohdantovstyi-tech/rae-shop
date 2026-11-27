# WayForPay: checkout, підписи, колбек

Документація WFP: https://wiki.wayforpay.com/view/852102. Звіряти з нею перед будь-якою
зміною підписів. Генератор тестового підпису (показує й рядок, з якого рахував):
https://wiki.wayforpay.com/ru/wiki/default/test. Ним зручно перевірити, що наш HMAC збігається.

## Потік

1. **Фронт** (`public/app.js`, кнопка `.checkout-button`) → `POST CHECKOUT_ENDPOINT`
   (`https://rae-shop.netlify.app/.netlify/functions/checkout`) з тілом
   `{ provider: "wayforpay", wfp: {...} }`. `wfp` збирає `buildWfpPayload(cart)`:

   | Поле | Значення в Rae |
   |---|---|
   | `orderDate` | unix-секунди (`unixSeconds()`) |
   | `amount` | `toMoney(cartTotal(cart))`, рядок `"N.NN"` |
   | `currency` | `WFP_CURRENCY = "USD"` (не підтверджено, див. [prod-checklist](prod-checklist.md)) |
   | `productName[]` | `composeProductName(item)`: назва + конфігурація одним рядком |
   | `productPrice[]` / `productCount[]` | `toMoney(item.price)` / `String(item.cnt)` |
   | `language` | `"EN"` |
   | `defaultPaymentSystem` | `"card"` |
   | `paymentSystems` | `"card;googlePay;applePay"` |
   | `deliveryList` | `"nova;nova_pl;other"`: відділення і поштомати НП + «інше» |

   Merchant-полів, підпису, `orderReference`, `apiVersion`, `serviceUrl`/`returnUrl` фронт
   **не шле** (це перевіряє тест `buildWfpPayload › не містить серверних полів`).

2. **`checkout.js`**:
   1. CORS (`utils/cors.js`) + тільки `POST`.
   2. `resolveWfpConfig()` з `utils/wfp-config.js`. У live відсутня будь-яка з
      `WFP_MERCHANT_ACCOUNT` / `WFP_MERCHANT_DOMAIN` / `WFP_SECRET_KEY` / `WFP_SERVICE_URL` →
      `console.error` з назвами змінних і `500 { error: "Checkout failed" }`.
   3. Обов'язкові поля, масиви однакової довжини, `validateWfpPayload` (типи, позитивні значення,
      `amount == Σ price × count` з допуском 0.01, валюта з `ALLOWED_CURRENCIES`). Помилка → 400.
   4. **Генерує `orderReference`** (`RAE_` + 8 цифр) і одразу пише товари в Netlify Blobs
      (`saveOrderWithUniqueReference`, `onlyIfNew`, до 5 спроб). Сховище недоступне → номер
      без перевірки на збіг, оплата йде далі. Деталі — [brevo-and-blobs.md](brevo-and-blobs.md).
   5. Ставить `apiVersion: "2"`, merchant-поля з конфігу, `language` (дефолт `"EN"`),
      рахує `merchantSignature`.
   6. `POST https://secure.wayforpay.com/pay?behavior=offline`. Є `url` у відповіді →
      `{ mode: "offline", payUrl, orderReference }`, фронт робить редірект. Інакше
      `{ mode: "form", wfp: { actionUrl, fields } }`, фронт сабмітить HTML-форму (`postViaForm`).
   7. Будь-який виняток → `console.error` і `500 { error: "Checkout failed" }` без деталей.
3. Покупець платить на сторінці WFP (там же вводить email і доставку).
4. WFP шле `POST` на `serviceUrl` → `wfp-callback.js`. Може надіслати кілька разів.

### Що визначає лише сервер

`merchantAccount`, `merchantDomainName`, секрет, `orderReference`, `apiVersion`, `serviceUrl`,
`returnUrl`. Клієнтські значення цих полів checkout **мовчки ігнорує**, без 400: старий
`app.js` може ще лишатися в кеші браузера й слати їх. `serviceUrl` і `returnUrl` — лише з env
(`WFP_SERVICE_URL`, `WFP_RETURN_URL`), щоб клієнт не міг перенаправити колбек на свій сервер.

Решта опційних полів із клієнта проходить як є (список `passthrough` у `checkout.js`:
`paymentSystems`, `deliveryList`, `client*`, `orderTimeout`, `orderLifetime`,
`alternative*`, `regular*`). Звуження списку — відкритий пункт у чеклісті.

## Конфігурації товару в `productName`

Головна відмінність Rae: товар має колір, матеріал, висоту й радіус (радіо-інпути на сторінці
товару, див. [DOM_HOOKS.md](../DOM_HOOKS.md)). Вони зберігаються в позиції кошика, а перед
відправкою склеюються в назву:

```js
composeProductName({ name: "Table", material: "Oak", color: "Black", height: 75, radius: 60 })
// → "Table, Oak, Black, 75x60 CM"   (розмір лише якщо є і height, і radius; обрізка до 255)
```

Саме цей рядок іде в підпис, на сторінку WFP, у Blobs і в лист. Наслідок: усередині назви
є коми, і в рядку `products` листа позиції розділені теж комою. Свідомий компроміс.
Будь-яка зміна (серверні ціни, інший формат) не має ламати цей ланцюжок.

## Підписи

Усі три в `netlify/functions/utils/wfp-signature.js`: HMAC-MD5, hex, UTF-8, поля через `;`,
ключ = секрет мерчанта.

| Де | Рядок |
|---|---|
| Purchase (`checkout.js`) | `merchantAccount;merchantDomainName;orderReference;orderDate;amount;currency;productName[0..n];productCount[0..n];productPrice[0..n]` |
| Колбек (перевірка у `wfp-callback.js`) | `merchantAccount;orderReference;amount;currency;authCode;cardPan;transactionStatus;reasonCode` |
| ACK (наша відповідь на колбек) | `orderReference;status;time` |

- Масиви товарів ідуть **групами**: спершу всі назви, потім усі **кількості**, потім усі ціни.
  Порядок елементів має збігатися з тим, що пішов у форму (`mapCartToWfpArrays`).
- `amount` і ціни — рядки `"N.NN"`. Те саме значення йде і в підпис, і у форму.
- `serviceUrl` / `returnUrl` у підпис не входять.
- Підпис колбеку буває в `merchantSignature` або `signature`, беремо обидва.
- Порівняння — `safeEqual` (`crypto.timingSafeEqual`, різна довжина → `false`).
- Секрет визначає одна функція `resolveWfpSecret()` у `utils/wfp-config.js`, спільна для
  checkout і колбеку. Якщо вони розійдуться, підпис на checkout і перевірка на колбеку
  не зійдуться. Логіка режиму — [env.md](env.md).

## apiVersion 2

`checkout.js` **завжди** шле `apiVersion: "2"`. За документацією WFP колбек v2 додатково
містить `deliveryName`, `deliveryPhone`, `deliveryAddress`, `clientName`, `products`.

**Звірки на реальному колбеку Rae ще не було** (пункт «перевірити» в
[prod-checklist.md](prod-checklist.md)). Тому код поки читає лише поля, які є і в v1:

| Що | Звідки бере `wfp-callback.js` |
|---|---|
| email | `email`, інакше `clientEmail` |
| ім'я отримувача | `clientFirstName` + `clientLastName` |
| телефон | `phone`, інакше `clientPhone` |
| товари | Blobs, колбек (`productName/Count/Price`, масив або одне значення) лише як fallback |
| сума, валюта | `amount`, `currency` (перевірені підписом) |
| дата | `createdDate` (unix-секунди) |

Адреса доставки в лист зараз не потрапляє. Після звірки вирішити з клієнтом, чи брати
`deliveryName` / `deliveryPhone` / `deliveryAddress` і чи додавати `deliveryAddress` у шаблон.

## wfp-callback.js

```
parseCallbackBody → resolveWfpSecret → перевірка підпису
  ├ підпис невалідний → warn "WFP callback signature mismatch" (expected / got)
  ├ підпис валідний + Approved → handleApprovedPayment (лист, позначка sent)
  ├ підпис валідний + інший статус → logNotApprovedPayment
  └ ACK 200 { orderReference, status: "accept", time, signature }   ← завжди
```

У live без `WFP_SECRET_KEY` → `console.error`, підпис не перевіряється, ACK усе одно
повертається з `signature: "no-secret"`.

### Розбір тіла

WFP шле колбек із різними `content-type`. `utils/parse-callback-body.js` обробляє: JSON,
text/plain з JSON, form-urlencoded (звичайні пари, JSON як тіло, JSON як єдиний ключ), base64
від Netlify, querystring. Не спрощувати: усі ці варіанти траплялися.

### Статуси оплат

| `transactionStatus` | Обробка |
|---|---|
| `Approved` | лист Brevo (один раз), позначка `sent` у Blobs |
| `Declined`, `Expired` | `warn "WFP payment failed"` з `reasonCode` і `reason` |
| `Refunded`, `Voided`, `RefundInProcessing` | `warn "WFP payment refunded/voided"` |
| решта (`InProcessing`, `WaitingAuthComplete`, `Pending`…) | `log "WFP payment intermediate status"`, фінальний прийде окремим колбеком |

Неуспішні оплати лише логуються, лист не шлеться, запис у Blobs не чіпаємо: покупець може
повторити оплату з тим самим `orderReference`, і тоді прийде `Approved`, якому потрібні товари.

### ACK

Відповідь завжди `200` з `{ orderReference, status: "accept", time, signature }`. Без
коректного ACK WFP вважає колбек недоставленим і повторює його. Збої Brevo чи Blobs ловляться
всередині й ACK не блокують.

> Наслідок: якщо Brevo впав, WFP отримає `accept` і колбек не повторить, тож лист загубиться
> (видно в лозі `Brevo order confirmation email failed`). Так зроблено свідомо: альтернатива
> (не відповідати `accept`) ризикує нескінченними повторами.

### DEBUG

`DEBUG_WFP_CALLBACK=1` логує content-type і тіло (до 2000 символів) із замаскованими
`cardPan` / `authCode` / `recToken`. Тільки для локальних тестів, у проді не задавати.

## Фронт: надійність checkout

- **Таймаут і повтори** (`fetchWithRetry`): 10 с на спробу (`AbortController`), 2 повтори з
  паузами 0.8 і 1.6 с, тобто ≤ ~32 с до повідомлення про помилку. 4xx не повторюються,
  5xx, мережеві помилки й таймаути — так.
- **Подвійний клік**: `.checkout-button` у Webflow зазвичай `<a>`/`<div>`, тож блокування —
  через `aria-disabled="true"` + клас `.is-loading`, текст «Обробка...».
- **«Назад» зі сторінки WFP** (bfcache): обробник `pageshow` з `event.persisted` знімає
  блокування кнопки й перемальовує кошик з localStorage.
- **Ціна з DOM**: `parsePrice(data-price)` лишає цифри й крапку, округлює до центів,
  невалідна або ≤ 0 → товар не додається. Контракт `data-price` — у [DOM_HOOKS.md](../DOM_HOOKS.md).

## Безпека checkout

- `checkout` публічний, бо його викликає браузер. Зловмисник нічого не виграє: підпис
  рахується на сервері, `serviceUrl` з env, `orderReference` генерує сервер.
- **Відкрите (блокер до реальних платежів):** `validateWfpPayload` перевіряє лише
  узгодженість `amount == Σ price × count`. Підмінена в localStorage ціна підмінює й суму,
  і перевірка проходить. Потрібен серверний прайс. Див. [prod-checklist.md](prod-checklist.md).
- `wfp-callback` захищений HMAC-підписом: без секрету підробити `Approved` неможливо.
- `cleanup-orders` має розклад і на проді через URL не викликається.

## CORS

`fetch` із Webflow-сайту до `checkout` — cross-origin. `CORS_ALLOWED_ORIGIN` — список доменів
через кому (також `;` або пробіл). У відповідь іде origin запиту, якщо він є у списку; інакше
перший домен зі списку (браузер такий запит заблокує). Порожній список = `*` (тільки локально).
`wfp-callback` викликає сервер WFP, тому там завжди `*`. `<script src=".../app.js">` під CORS
не підпадає.

## Ризик збігу номерів

WFP вимагає, щоб `orderReference` був унікальним назавжди, а Blobs пам'ятає номери 7 днів.
8 цифр дають 90 млн варіантів, тобто ~50% шанс хоча б одного збігу на ~11 000 замовлень за весь
час (WFP відхилить таку оплату). Префікс `RAE_` відділяє номери Rae від інших магазинів на тому
ж мерчанті. Для більших обсягів збільшити `ORDER_REFERENCE_DIGITS` в `utils/order-reference.js`.

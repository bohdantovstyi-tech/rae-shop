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
   | `currency` | `WFP_CURRENCY = "UAH"`: валюта магазину (рішення замовника); сервер приймає лише її. Конвертації немає — `data-price` у гривнях |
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
      `amount == Σ price × count` з допуском 0.01, валюта з `ALLOWED_CURRENCIES` = `["UAH"]`,
      `orderDate` — unix-секунди, `productName` непорожній і **без `;`**). Помилка → 400.
   4. **Генерує `orderReference`** (`RAE_` + 8 цифр) і одразу пише товари в Netlify Blobs
      (`saveOrderWithUniqueReference`, `onlyIfNew`, до 5 спроб). Сховище недоступне → номер
      без перевірки на збіг, оплата йде далі. Деталі — [brevo-and-blobs.md](brevo-and-blobs.md).
   5. Ставить `apiVersion: "2"`, merchant-поля з конфігу, `language` (дефолт `"EN"`),
      рахує `merchantSignature`.
   6. `POST https://secure.wayforpay.com/pay?behavior=offline` (таймаут 8 с). Є `url` у
      відповіді → `{ mode: "offline", payUrl, orderReference }`, фронт робить редірект.
      WFP **недосяжний** (мережева помилка, таймаут) → `{ mode: "form", wfp: { actionUrl, fields } }`,
      фронт сабмітить HTML-форму (`postViaForm`). WFP **відповів, але без `url`** (явна відмова) →
      `console.error "[checkout] WayForPay rejected offline request"` (`reasonCode`, `reason`
      обрізані) і `502 { error: "Checkout failed" }`: форма дала б ту саму відмову, а
      `merchantSignature` у відповіді — зайвий матеріал для підробок. Фронт (`fetchWithRetry`)
      повторює 5xx ще двічі (кожна спроба — новий `RAE_…` у Blobs, прибираються за 7 днів), потім
      показує alert «Не вдалося створити замовлення».
   7. Будь-який виняток → `console.error` і `500 { error: "Checkout failed" }` без деталей.
3. Покупець платить на сторінці WFP (там же вводить email і доставку).
4. WFP шле `POST` на `serviceUrl` → `wfp-callback.js`. Може надіслати кілька разів.

### Що визначає лише сервер

`merchantAccount`, `merchantDomainName`, секрет, `orderReference`, `apiVersion`, `serviceUrl`,
`returnUrl`. Клієнтські значення цих полів checkout **мовчки ігнорує**, без 400: старий
`app.js` може ще лишатися в кеші браузера й слати їх. `serviceUrl` і `returnUrl` — лише з env
(`WFP_SERVICE_URL`, `WFP_RETURN_URL`), щоб клієнт не міг перенаправити колбек на свій сервер.

**Валюта** — виняток із правила «мовчки ігнорувати»: `currency` шле клієнт, і сервер приймає
лише `UAH`, інша → **400** (`currency must be one of: UAH`). Тиха заміна на `UAH` небезпечна:
`amount` і ціни пораховані у валюті запиту, тож підміна валюти змінила б суму оплати в рази.
Старий `app.js` з кешу браузера шле `USD` і теж отримує 400 — навмисно: інакше доларова ціна
оплатилася б як гривнева (у ~40 разів менше). Покупцеві досить оновити сторінку. **Старий кошик**
відкидає сам `app.js`: запис у `localStorage` має поле `currency`, інше значення чи його відсутність →
кошик порожній. Лишається ризик розсинхрону коду й цін у Webflow (див.
[prod-checklist.md](prod-checklist.md), розділ 0).

Решта опційних полів із клієнта проходить як є (список `passthrough` у `checkout.js`:
`paymentSystems`, `deliveryList`, `client*`, `orderTimeout`, `orderLifetime`,
`alternative*`, `regular*`). Звуження списку — відкритий пункт у чеклісті.

## Конфігурації товару в `productName`

Головна відмінність Rae: товар має колір, матеріал, висоту й радіус (радіо-інпути на сторінці
товару, див. [dom-hooks.md](dom-hooks.md)). Вони зберігаються в позиції кошика, а перед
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
| товари | лише Blobs (запис `pending` з checkout); без запису листа немає |
| сума, валюта | `amount`, `currency` (перевірені підписом і звірені із записом у Blobs) |
| дата | `createdDate` (unix-секунди) |

Адреса доставки в лист зараз не потрапляє. Після звірки вирішити з клієнтом, чи брати
`deliveryName` / `deliveryPhone` / `deliveryAddress` і чи додавати `deliveryAddress` у шаблон.

## wfp-callback.js

```
parseCallbackBody → resolveWfpSecret → validateCallbackFields → перевірка підпису
  ├ формат полів невалідний або підпис невалідний
  │     → warn "WFP callback signature mismatch" (orderReference, transactionStatus обрізані
  │       до 64 символів, signaturePresent, invalidFields)
  ├ підпис валідний + Approved → handleApprovedPayment:
  │     запис sent → skip; немає запису pending → skip; amount/currency ≠ запису → skip;
  │     інакше лист → позначка sent
  ├ підпис валідний + інший статус → logNotApprovedPayment
  └ ACK 200 { orderReference, status: "accept", time, signature }   ← завжди;
        signature = справжній HMAC лише для валідного колбеку, інакше "invalid-request"
```

### Захист від «оракула підпису»

Базові рядки всіх трьох підписів (Purchase, колбек, ACK) — поля, склеєні через `;` без
екранування, і всі підписані одним ключем. Тому будь-який рядок, який сервер підписує для
довільного відправника, атакувальник може «перерозрізати» на поля колбеку і отримати валідний
підпис `Approved` без секрету. Два відомі шляхи (аудит security) і як закриті:

1. **ACK як оракул.** Раніше ACK підписувався для будь-якого тіла: `orderReference =
   "x;RAE_00000001;1;UAH;;;Approved;1100"` → підписаний рядок `…;Approved;1100;accept;T`, який
   буквально збігається з рядком колбеку з `reasonCode = "1100;accept;T"`. Тепер ACK
   підписується **лише** для колбеку з валідним форматом полів і валідним підписом.
2. **Fallback-форма checkout.** `merchantSignature` над `productName` клієнта (`["Approved"]`)
   після зсуву полів збігався з підписом колбеку (`orderReference` = домен мерчанта,
   `reasonCode = "1;200.00"`). Тепер `;` у `productName` → 400, форма віддається лише коли WFP
   недосяжний, а колбек відкидає такі поля за форматом.

`utils/wfp-callback-fields.js` (`validateCallbackFields`) **до** HMAC перевіряє формат усіх
полів підпису колбеку: `merchantAccount` = налаштований (`resolveMerchant()`), `orderReference`
= `RAE_` + 8 цифр, `amount` — додатне число до 2 знаків (WFP шле JSON-число, `1547.36`),
`currency = "UAH"`, `transactionStatus` — зі списку статусів WFP (`InProcessing`/`inProcessing`,
`WaitingAuthComplete`, `Approved`, `Pending`, `Expired`, `Refunded`, `Voided`, `Declined`,
`RefundInProcessing`), `reasonCode` — лише цифри; `authCode`/`cardPan` можуть бути порожні,
але без `;` і не довші за 64. Невалідний формат = невалідний підпис. Формати звірено з
https://wiki.wayforpay.com/view/852102 (приклад колбеку) і
https://wiki.wayforpay.com/en/view/852131 (статуси).

Захист у глибину: лист іде лише для запису `pending` у Blobs із тією ж сумою (допуск 0.005) і
валютою. Наслідок: якщо checkout не зміг записати замовлення в Blobs, лист після оплати **не
піде** (раніше йшов із товарами з колбеку); оплату й ACK це не блокує, видно в лозі.

**Що робить WFP на непідписаний ACK.** Очікувано вважає колбек недоставленим і повторює його
(точний графік повторів у документації WFP не перевірено). Справжній WFP невалідних тіл не шле, тож на практиці
це стосується лише підробок (повторювати їх нікому) і помилок конфігурації: неправильний
`WFP_SECRET_KEY` чи `WFP_MERCHANT_ACCOUNT`, або формат поля, якого ми не передбачили. Тоді
в логах буде серія `signature mismatch` з `invalidFields` — сигнал звірити конфіг/формат.

Тести-PoC обох сценаріїв (0 листів) — `netlify/functions/__tests__/wfp-callback.test.js`.

У live без `WFP_SECRET_KEY` → `console.error`, підпис не перевіряється, ACK усе одно
повертається з `signature: "no-secret"`.

**Підписи в лог не пишемо.** При mismatch логуються лише `orderReference`,
`transactionStatus` (обидва обрізані до 64 символів), `signaturePresent` (чи був підпис
узагалі) і `invalidFields` (назви полів без значень). Обчислений підпис —
валідний HMAC для полів, які надіслав атакувальник: з ним будь-хто з доступом до логів
Netlify (команда, log drain) підробив би колбек `Approved`. Отриманий теж не логуємо. Те саме
для `merchantSignature` у checkout (він іде лише у відповідь фронту, не в лог) і для секретів
(`WFP_SECRET_KEY`, `BREVO_API_KEY`: у лог потрапляють лише назви відсутніх змінних). Тест —
`netlify/functions/__tests__/wfp-callback.test.js`.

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
`cardPan` / `authCode` / `recToken` / `merchantSignature` / `signature`
(`maskSensitiveFields`). Персональні дані покупця (email, телефон, ім'я, адреса доставки) там
**не** маскуються, тож тільки для локальних тестів, у проді не задавати.

## Повернення покупця (returnUrl → wfp-return)

Після оплати WFP повертає браузер покупця на `returnUrl` методом **POST** з полями транзакції
(`application/x-www-form-urlencoded`). Статична сторінка Webflow POST не прийме й статусу не знає,
тому `WFP_RETURN_URL` вказує на функцію-перехідник
`https://rae-shop.netlify.app/.netlify/functions/wfp-return` (локально — URL тунелю), а та
відповідає `303 See Other` на «Дякуємо» у Webflow або сама показує «Оплата не пройшла». `checkout.js` не змінювався: він і так бере
`returnUrl` лише з env.

```
POST → parseCallbackBody → resolveWfpSecret → validateCallbackFields + HMAC (як у колбеку)
  ├ підпис валідний + Approved                → 303 <корінь>/thank-you?order=RAE_…&status=approved
  ├ підпис валідний + InProcessing/inProcessing/Pending/WaitingAuthComplete
  │                                           → 303 <корінь>/thank-you?order=RAE_…&status=pending
  ├ підпис валідний + Declined/Expired/Refunded/Voided/RefundInProcessing
  │                                           → 200, сторінка «Оплата не пройшла» від самої функції
  └ підпис невалідний / немає / сміття / live без секрету
                                              → 303 <корінь>/thank-you (без order і status)
GET/інші методи (покупець оновив/відкрив URL) → 303 <корінь>/thank-you (без order і status)
```

**Корінь** (`utils/site-origin.js`, `resolveSiteOrigin`): тестовий мерчант (`WFP_TEST_MODE=true`)
або `netlify dev` / тунель (`NETLIFY_DEV=true`) → `https://rae-otsedesign.webflow.io`, інакше →
`https://www.raebytovstyi.com`. Обидві адреси — константи в коді, окремих env для них немає.

**Fail-soft.** «Оплата не пройшла» показуємо **лише** при валідному підписі і явному фінальному
статусі невдачі. Невалідний чи відсутній підпис — це не доказ відмови: поля returnUrl у доці WFP
не описані й на реальному POST не звірені, а live-секрет може бути хибним. Якби такі повернення
вели на «не пройшла», кожен покупець, що реально заплатив, бачив би відмову й міг заплатити
вдруге. Тому вони отримують нейтральне «Дякуємо» без `status` (подія «покупка» не стріляє), а
розбіжність видно в лозі `[wfp-return]` (`isSignatureValid: false`, `signaturePresent`,
`invalidFields`). Підробка нічого не дає: без валідного підпису ні `order`, ні `status` у URL
не потрапляють.

- **Поля й підпис.** Офіційна дока описує `returnUrl` лише як «URL, на який система
  перенаправляє клієнта з результатом платежу» (https://wiki.wayforpay.com/view/852102), без
  переліку полів. Вважаємо їх такими ж, як у serviceUrl-колбеку, і перевикористовуємо
  `validateCallbackFields` + `buildCallbackBaseString` + `safeEqual`
  (`utils/wfp-return.js` → `verifyReturnSignature`). **Не звірено на реальному POST** — пункт
  у [prod-checklist.md](prod-checklist.md). Статуси — https://wiki.wayforpay.com/en/view/852131.
- **GET → «Дякуємо» без статусу**, а не «не пройшла»: GET — це оновлення сторінки або відкрите
  посилання вже після оплати; лякати покупця відмовою без підстав гірше. Без `status` фронт не
  повинен слати подію «покупка». У кабінеті WFP є перемикач «Выключить отправку POST на
  returnUrl» — його не вмикати, інакше всі повернення стануть «невідомими».
- **`order`** у query — лише `RAE_` + 8 цифр **і** лише з валідним підписом (тобто лише для
  approved / pending). Більше в URL
  нічого (email, телефон, картка, сума — ні). Хост і шлях — константи, з тіла й
  заголовків запиту (`Host`) нічого не береться (немає open redirect).
- **Відмова** — окремої сторінки у Webflow немає, тож функція віддає статичну HTML-сторінку
  (`buildPaymentFailedHtml`): `200`, `no-store`, `noindex`, текст і посилання «Повернутися на сайт»
  на корінь. Даних запиту на ній немає. Це штатний шлях, без `console.error`. Кошик не
  очищається: він лишається в `localStorage` сайту, і покупець може спробувати ще раз.
- **Стан замовлення не змінює і листів не шле** — це лише колбек `serviceUrl`. Перехідник нічого
  не підписує, тож «оракулом» підпису не є. У лог: `method`, `orderReference` і
  `transactionStatus` (обрізані до 64), `isSignatureValid`, `outcome`; при невалідному підписі
  ще `signaturePresent` і `invalidFields`. Підпис і сирі поля не логуються.
- **Обмеження.** Валідне підписане тіло можна переслати повторно (replay) — це лише ще раз
  покаже «Дякуємо». Тому подія «покупка» в аналітиці має дедуплікуватись за `order` на фронті;
  джерело правди про оплату — колбек і лист, не цей редірект.
- **Тіло-сміття не валить функцію.** `normalizeReturnData` зводить тіло до рядків: вкладені
  об'єкти й масиви стають `""` (`{"amount":{"toString":1}}` не кидає TypeError, а
  `orderReference: ["RAE_…"]` не проходить як рядок). Будь-який непередбачений виняток —
  `console.error` лише з `err.name` і нейтральне «Дякуємо» без параметрів, не 500.
- Відповіді з `Cache-Control: no-store`. Тести: `utils/wfp-return.test.js`,
  `__tests__/wfp-return.test.js`.

## Фронт: надійність checkout

- **Таймаут і повтори** (`fetchWithRetry`): 10 с на спробу (`AbortController`), 2 повтори з
  паузами 0.8 і 1.6 с, тобто ≤ ~32 с до повідомлення про помилку. 4xx не повторюються,
  5xx, мережеві помилки й таймаути — так.
- **Подвійний клік**: `.checkout-button` у Webflow зазвичай `<a>`/`<div>`, тож блокування —
  через `aria-disabled="true"` + клас `.is-loading`, текст «Обробка...».
- **«Назад» зі сторінки WFP** (bfcache): обробник `pageshow` з `event.persisted` знімає
  блокування кнопки й перемальовує кошик з localStorage.
- **Ціна з DOM**: `parsePrice(data-price)` лишає цифри й крапку, округлює до центів,
  невалідна або ≤ 0 → товар не додається. Контракт `data-price` — у [dom-hooks.md](dom-hooks.md).

## Безпека checkout

- `checkout` публічний, бо його викликає браузер. Підпис рахується на сервері, `serviceUrl`
  з env, `orderReference` генерує сервер, `;` у `productName` відхиляється, а `merchantSignature`
  віддається клієнту лише у fallback-формі (коли WFP недосяжний).
- **Відкрите (блокер до реальних платежів):** `validateWfpPayload` перевіряє лише
  узгодженість `amount == Σ price × count`. Підмінена в localStorage ціна підмінює й суму,
  і перевірка проходить. Потрібен серверний прайс. Див. [prod-checklist.md](prod-checklist.md).
- `wfp-callback` захищений HMAC-підписом **разом зі строгою перевіркою формату полів**
  (`utils/wfp-callback-fields.js`). Самого HMAC недостатньо: рядки підписів склеєні через `;`
  без екранування, і без перевірки формату ACK чи fallback-форма checkout працювали як «оракул»
  підпису (див. [Захист від «оракула підпису»](#захист-від-оракула-підпису)). Додатково лист
  іде лише для запису `pending` у Blobs з тією ж сумою й валютою.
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

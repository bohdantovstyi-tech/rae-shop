# Міграція Rae на blueprint wfp-brevo-netlify

Еталон: `../wfp-brevo-netlify-blueprint/README.md`. Код `starter/` ще не звірявся:
перед кожним пунктом дивитись відповідний файл starter.
Розділи відповідають майбутнім `docs/wayforpay`, `docs/brevo-and-blobs`, `docs/env`
(у blueprint: 01-wayforpay.md, 02-brevo-and-blobs.md, 03-env-test-and-prod.md).

## docs/wayforpay

Вже відповідає еталону:
- [x] Секрет, merchantAccount, merchantDomain лише на бекенді (`utils/wfp-config.js`)
- [x] Один перемикач режиму для checkout і callback (`resolveWfpConfig` / `resolveWfpSecret`)
- [x] Підписи в `utils/wfp-signature.js` + тести
- [x] Offline-запит з fallback на form POST (`mode: "offline" | "form"`)
- [x] Колбек завжди повертає ACK, навіть при mismatch підпису

Розбіжності:
- [x] **apiVersion**: зараз `wfp.apiVersion || "1"` у `checkout.js`, фронт шле `"1"`
  (`public/app.js:380`). Сервер завжди ставить `"2"`
- [x] **orderReference на сервері**: зараз генерує фронт (`makeOrderReference("RAE")`,
  `public/app.js:364`, використовується лише в payload на `:383`). Генерувати в
  `utils/order-reference.js`. Прибрати з required
  - [x] **Рішення прийнято (переглянуто на етапі 2):** формат `RAE_` + 8 цифр
    (роздільник `_`, як у колишньому `makeOrderReference`). Перевірка на збіг — з Blobs, етап 3
- [x] **Ігнорувати, а не відхиляти** клієнтські `orderReference` / `apiVersion` /
  `serviceUrl` / `returnUrl` / merchant-поля: старий `app.js` може лишатися в кеші браузера
  і слати їх ще якийсь час. Без 400, просто перезаписувати серверними значеннями
- [x] **serviceUrl/returnUrl**: прибрати fallback `|| wfp.serviceUrl` / `|| wfp.returnUrl`,
  брати лише з env
  - [x] Додати `WFP_SERVICE_URL` у live-перевірку (`findMissingWfpVars` у `utils/wfp-config.js`):
    без нього WFP не надішле колбек і лист не піде. У live відсутність → 500 + `console.error`,
    у тест-режимі лише `console.warn`
- [ ] **Серверна перевірка цін** (блокер проду, `PROD_CHECKLIST.md` розділ 5): ціна залежить
  від конфігурації (колір, матеріал, висота, радіус), а `composeProductName` склеює її в рядок.
  Потрібен серверний прайс (товар + конфігурація → ціна); фронт має слати структуровані
  позиції (`rawName` + опції + `cnt`), а `productName`/`productPrice` збирати на бекенді.
  Звідки брати прайс (JSON у репо, Webflow CMS API) — вирішити з клієнтом
- [ ] Звірити `passthrough`-поля (regular*, delivery*) з потребами Rae, звузити
- [x] Фронт (`public/app.js`): перестати слати merchant-поля, orderReference, apiVersion;
  звірити з `starter/src/frontend/utils/wfp.js` (без import, логіку копіювати в IIFE).
  Свідомі відмінності Rae від starter: `language: "EN"`, `WFP_CURRENCY = "USD"`,
  `deliveryList` з `other`, `composeProductName` у назві товару
- [ ] Після переходу на apiVersion 2: sandbox-оплата з `DEBUG_WFP_CALLBACK=1`, зберегти
  тіло колбеку, звірити поля (доставка, ім'я отримувача, email, телефон) з тим, що читає
  `wfp-callback.js` і що потрібно шаблону Brevo

Рефактори без зміни поведінки:
- [ ] Порівняння підпису колбеку: `===` → `crypto.timingSafeEqual`
- [ ] `readBodyFlexible` з `wfp-callback.js` → `utils/parse-callback-body.js` + тести
- [ ] Окремі логи для Declined / Expired / Refunded / проміжних статусів (зараз лише Approved)
- [ ] 500 у checkout: замість `err.message` клієнту загальне `"Checkout failed"`,
  деталі лише в `console.error`
- [ ] Дубльований CORS-код у двох функціях → `utils/cors.js`

Rae-специфіка, зберегти:
- [ ] Конфігурації товару в `productName` (`composeProductName`): не зламати при переносі
  orderReference, Blobs і серверних цін

## docs/brevo-and-blobs

Вже є:
- [x] `utils/brevo.js`: `fetch` без SDK, templateId + params, тести
- [x] Збій Brevo не блокує ACK

Розбіжності:
- [x] **Netlify Blobs відсутні.** Потрібен пакет `@netlify/blobs`
  - [x] **Рішення прийнято:** `@netlify/blobs@^11.1.7` як `dependency` (не dev),
    встановлювати на етапі 3
- [x] `utils/order-store.js`: у checkout записати позиції (з конфігураціями) у store
  `"orders"` зі статусом `pending` за серверним orderReference
- [x] **Лист рівно один раз**: у колбеку `status === "sent"` → пропуск; після відправки
  замінити запис на `{ status: "sent" }`. Зараз ретраї WFP дають повторні листи
- [x] Збій Blobs, як і Brevo, не ламає ACK (і не блокує оплату в checkout)
- [x] `cleanup-orders.js` (scheduled `@daily`): видаляти записи старші за 7 днів
  - [ ] Перевірити, що scheduled functions доступні на плані сайту rae-shop
- [x] Товари для листа брати з Blobs (там повні конфігурації), колбек лише як fallback
- [ ] Адреса доставки та ім'я отримувача: з apiVersion 2 WFP їх повертає. Після звірки полів
  (див. sandbox-колбек вище) переглянути твердження в CLAUDE.md і вирішити з клієнтом,
  чи додавати `deliveryAddress` у шаблон Brevo
- [x] **Make-вебхук прибрати**: зараз не потрібен. Видалити блок `MAKE_WEBHOOK_URL` з
  `wfp-callback.js` і `.env.example`, згадки з CLAUDE.md

## docs/env

Вже є:
- [x] `.env.example` з WFP_*, BREVO_*, CORS_ALLOWED_ORIGIN, DEBUG_WFP_CALLBACK
- [x] `WFP_TEST_MODE` як перемикач режиму
- [x] `scripts/dev.sh` → `netlify dev --live`

Розбіжності:
- [x] **Sandbox-дефолти лише при `WFP_TEST_MODE=true`.** Зараз відсутність змінної
  = пісочниця, якщо немає `WFP_SECRET_KEY`. Має бути так: не `true` → live; у live відсутня
  будь-яка WFP-змінна → 500 `"Checkout failed"` і `console.error` з назвою змінної.
  Оновити `isTestMode` + тести `wfp-config.test.js`, коментарі в `.env.example` і CLAUDE.md.
  Наслідок: на draft-деплоях і локально треба явно ставити `WFP_TEST_MODE=true`
- [x] Перевірити, що Blobs працюють локально під `netlify dev` (потрібен лінк сайту)
- [x] Блокер: акаунт netlify-cli не бачить `rae-shop`, тому `--live` і Blobs локально
  не працюють, поки не перемкнутись на акаунт-власник (`netlify switch`)
- [ ] Звірити `.env.example` зі starter; задокументувати відмінності Rae
  (відсутність `CHECKOUT_ENDPOINT`, sandbox-креденшли в репо)

## Порядок виконання

0. [✅] **Доступ до `rae-shop` у netlify-cli** (блокер для тунелю й Blobs локально)
1. [✅] **Env і тунель**: sandbox-дефолти лише при `WFP_TEST_MODE=true`, у live відсутня
   змінна → 500 + лог. Тунель стабільний без додаткових змінних (CLI зберігає slug у
   `.netlify/state.json`)
2. [ ] **WFP на сервері**: ✅ apiVersion 2, ✅ серверний orderReference (`RAE_` + 8 цифр),
   ✅ ігнорувати клієнтські orderReference/apiVersion/serviceUrl/returnUrl/merchant-поля,
   ✅ `WFP_SERVICE_URL` у live-перевірку, ✅ правки фронту. Лишилось: sandbox-колбек з
   `DEBUG_WFP_CALLBACK=1` і звірка полів (потрібна ручна оплата через тунель)
3. [ ] **Blobs і один лист**: ✅ `@netlify/blobs@^11.1.7` (dependency), ✅ order-store з перевіркою
   збігу номера, ✅ перевірка `sent` + `markEmailSent`, ✅ cleanup-orders `@daily`, ✅ Make-вебхук
   прибрано, ✅ `scripts/replay-callback.js` для перевірки дублів. Лишилось: прогнати скрипт із
   реальними `BREVO_*` (без них лист падає і `sent` не ставиться) і перевірити scheduled functions
   на плані сайту
4. [ ] **Рефактори без зміни поведінки**: ✅ `cors.js` (+ тести; колбек лишається на `*`),
   ✅ `parse-callback-body.js` (+ тести), ✅ `timingSafeEqual` (`safeEqual` у `wfp-signature.js`
   + тести), ✅ логи статусів (Declined/Expired, Refunded/Voided, проміжні), ✅ 500 без
   `err.message`, ✅ `npm test` зелений. Лишилось: одна sandbox-оплата через тунель без
   `signature mismatch`
4a. [✅] **Фронт: паритет з Punkt**: ✅ `pageshow` (bfcache) розблоковує кнопку оплати й
   перемальовує кошик,
   ✅ стійкий парсинг ціни (`parsePrice`) + контракт `data-price` у DOM_HOOKS, ✅ таймаут
   checkout 10 с на спробу (`AbortController`, разом з повторами ≤ ~32 с), ✅ `app.js` в одній
   IIFE, назовні лише `window.RaeCartUtils` + `test/app-utils.test.js`, ✅ `npm test` зелений,
   ✅ харнес (http) → WFP sandbox → «Назад» з bfcache → кнопка активна (headless Chrome через CDP;
   контрольний прогін зі старим `app.js` — кнопка лишалась «Обробка...»)
5. [ ] **Документація**: перенести `docs/` з blueprint і адаптувати, оновити CLAUDE.md,
   злити `PROD_CHECKLIST.md` з `04-prod-checklist.md`

Окремим треком до проду: серверна перевірка цін (залежить від рішення щодо прайсу).

## Перевірка після кожного етапу

- [ ] `npm test` зелений (нові утиліти з тестами)
- [ ] Sandbox-оплата через тунель `netlify dev --live`: `test/local-preview.html` →
  кошик → оплата тестовою карткою WFP → у логах колбеку валідний підпис і ACK
- [ ] Для етапу 3: повторний колбек (ретрай WFP або повторний POST того самого тіла)
  не надсилає другий лист
- [ ] Коміт етапу окремою гілкою (`type: опис`), push лише після підтвердження, не в `main`

# Env-змінні: тест (локально + тунель) і прод (Netlify)

Перелік із коментарями — [`.env.example`](../.env.example). Тут — як вони працюють разом.

## Три середовища

| | Локально (`netlify dev --live`) | Deploy Preview / draft | Прод |
|---|---|---|---|
| Звідки змінні | `.env` у корені (у `.gitignore`) + Netlify UI для того, чого немає в `.env` | Netlify UI, контекст Deploy Previews | Netlify UI, контекст **Production** |
| `WFP_TEST_MODE` | `true` | `true` | не `true` (`false` або не задано) |
| Мерчант WFP | sandbox-дефолти з `wfp-config.js` | sandbox-дефолти | реальний мерчант Rae |
| Публічний URL функцій | тунель `https://<slug>--rae-shop.netlify.live` | draft-URL | `https://rae-shop.netlify.app` |
| Blobs | локальне сховище `.netlify/blobs-serve/` | сховище сайту | сховище сайту |
| Листи Brevo (лише при `ORDER_EMAIL_ENABLED=true`) | **справжні** (той самий акаунт), слати собі | справжні | покупцям |

Netlify **не читає** `.env` при деплої. У проді діють тільки змінні з UI (або
`npx netlify env:set KEY "value" --context production`), і нові значення застосовуються лише
**після наступного деплою**.

## Режим live / test (`utils/wfp-config.js`)

- `WFP_TEST_MODE === "true"` → пісочниця. Мерчант і секрет беруться з env, а якщо їх немає —
  з `WFP_SANDBOX` (`test_merch_n1` / `www.market.ua` / публічний тестовий ключ з доки WFP).
  Ці креденшли **закомічені навмисно**: вони публічні.
- Будь-яке інше значення або відсутність змінної → **live**. Обов'язкові
  `WFP_MERCHANT_ACCOUNT`, `WFP_MERCHANT_DOMAIN`, `WFP_SECRET_KEY`, `WFP_SERVICE_URL`
  (`LIVE_REQUIRED_WFP_VARS`). Бракує хоч однієї → checkout `500 "Checkout failed"`, назва
  змінної в `console.error`.
- Live за замовчуванням навмисно: забута змінна на проді не переведе платежі в пісочницю.
  Наслідок: локально й на Deploy Previews `WFP_TEST_MODE=true` треба ставити явно.
- `WFP_SERVICE_URL` у тест-режимі не обов'язковий: без нього лише `console.warn`, але колбеку
  й листа не буде.

## Перелік змінних

| Змінна | Хто читає | Локально | Прод |
|---|---|---|---|
| `WFP_TEST_MODE` | checkout, callback, wfp-return | `true` | `false` / не задано |
| `WFP_MERCHANT_ACCOUNT` | checkout, callback, wfp-return | порожньо (sandbox-дефолт) | акаунт з кабінету WFP |
| `WFP_MERCHANT_DOMAIN` | checkout | порожньо (sandbox-дефолт `www.market.ua`) | домен з кабінету WFP **без протоколу** |
| `WFP_SECRET_KEY` | checkout, callback, wfp-return | **порожньо** | live-секрет з кабінету WFP |
| `WFP_TEST_SECRET_KEY` | checkout, callback, wfp-return, `replay-callback.js` | порожньо (sandbox-дефолт) | не потрібен |
| `WFP_SERVICE_URL` | checkout | `https://<slug>--rae-shop.netlify.live/.netlify/functions/wfp-callback` | `https://rae-shop.netlify.app/.netlify/functions/wfp-callback` |
| `WFP_RETURN_URL` | checkout | опційно: `https://<slug>--rae-shop.netlify.live/.netlify/functions/wfp-return` | `https://rae-shop.netlify.app/.netlify/functions/wfp-return` (перехідник, **не** сторінка Webflow: WFP повертає покупця POST-ом). Без токена (підписаний номер checkout дописує в шлях сам) і без query: Netlify дописав би його до адреси сайту |
| `ORDER_EMAIL_ENABLED` | callback | порожньо (лист вимкнено); `true` для тесту листа | **зараз не задано = вимкнено**; `true` вмикає лист ([як](brevo-and-blobs.md#вимикач-листа-order_email_enabled)) |
| `BREVO_API_KEY` | brevo | ключ Brevo | ключ Brevo |
| `BREVO_ORDER_CONFIRMATION_TEMPLATE_ID` | brevo | ID шаблону | ID шаблону |
| `BREVO_SENDER_EMAIL` / `_NAME` | brevo | опційно | опційно (відправник має бути верифікований) |
| `CORS_ALLOWED_ORIGIN` | checkout | порожньо (= `*`) | усі домени Webflow-сайту через кому (staging `webflow.io` + прод з `www` і без) |
| `DEBUG_WFP_CALLBACK` | callback | `1` за потреби | **не задавати** |

Обов'язкові для листа: `ORDER_EMAIL_ENABLED=true`, `WFP_SERVICE_URL`, секрет WFP (за режимом), `BREVO_API_KEY`,
`BREVO_ORDER_CONFIRMATION_TEMPLATE_ID`.

**Один мерчант:** акаунт, домен, секрет і `WFP_TEST_MODE` мають належати одному мерчанту.
Тестовий акаунт із live-секретом → WFP відхилить підпис.

### Корінь сайту для повернення після оплати (`utils/site-origin.js`)

Адреса сайту, на яку `wfp-return` веде покупця, — **не env**, а константи в коді (вони публічні):

| Умова | Корінь |
|---|---|
| `WFP_TEST_MODE=true` **або** `NETLIFY_DEV=true` (`netlify dev`, зокрема тунель) | `https://rae-otsedesign.webflow.io` |
| інакше (live-мерчант) | `https://www.raebytovstyi.com` |

`NETLIFY_DEV` ставить сам Netlify CLI, у Netlify UI її **не задавати**. Поки Production працює з
`WFP_TEST_MODE=true`, покупець і з проду повертається на staging. Заголовки запиту (`Host`) на
адресу не впливають. Змінити домен — змінити константу й задеплоїти.

### Чого в Rae немає

- **`CHECKOUT_ENDPOINT` як env-змінної.** Збірки немає, підставити значення в бандл нікому.
  URL бекенду — константа в `public/app.js`; локально її перевизначає
  `window.RAE_CHECKOUT_ENDPOINT`, який виставляє лише `test/local-preview.html`.
- **Make, Meta та інших інтеграцій.** Після оплати — тільки лист Brevo (зараз вимкнений).
- **Env для Blobs.** Працює без змінних.

## Тестовий мерчант WFP

- Дані публічного тестового мерчанта й тестові картки: https://wiki.wayforpay.com/view/852472.
- Тестовий мерчант проводить «оплату» тестовою карткою і **шле справжній колбек** на
  `serviceUrl`. Тому для тестів колбеку потрібен публічний URL, тобто тунель.

## Локальна розробка через тунель Netlify

```bash
npx netlify login
npx netlify link        # один раз; якщо сайт не видно — netlify switch на акаунт-власник rae-shop
npm run dev             # scripts/dev.sh → netlify dev --live
```

`netlify dev --live` віддає статику з `public/` як є, функції з `netlify/functions/` і піднімає
публічний тунель `https://<slug>--rae-shop.netlify.live` (у виводі — `Live Dev Server`).
`[dev]` у `netlify.toml`: `framework = "#static"`, без `command`.

URL тунелю **стабільний**: slug зберігається в `.netlify/state.json` (`liveTunnelSlug`).
Зміниться лише на новій машині, у свіжому клоні або якщо видалити `.netlify/`. Тунель працює,
поки запущено `npm run dev`.

Після першого запуску прописати в `.env` і **перезапустити** `npm run dev` (`.env` читається
на старті):

```
WFP_TEST_MODE=true
WFP_SECRET_KEY=
WFP_SERVICE_URL=https://<slug>--rae-shop.netlify.live/.netlify/functions/wfp-callback
```

### Харнес без Webflow

`test/local-preview.html` — тестові товари, радіо-інпути конфігурацій, кошик, модалки і
заглушка `window.Webflow = { push: fn => fn() }` (справжній Webflow сам виконує чергу).
Підключає `../public/app.js` напряму й ставить
`window.RAE_CHECKOUT_ENDPOINT = "http://localhost:8888/.netlify/functions/checkout"`.
`netlify dev` віддає лише `public/`, тому харнес відкривати окремим статичним сервером із
кореня репо (напр. `python3 -m http.server` → `http://localhost:8000/test/local-preview.html`):
через http, а не `file://`, `pageshow`/bfcache поводяться як на сайті.

Потік: харнес → checkout на localhost → сторінка WFP sandbox → колбек через тунель
(`WFP_SERVICE_URL`) → логи в терміналі `netlify dev`.

### Ручні перевірки checkout

При запущеному `npm run dev` і `WFP_TEST_MODE=true`:

```bash
URL=http://localhost:8888/.netlify/functions/checkout

# валідний payload → 200, mode "offline" і payUrl (або mode "form")
curl -s -X POST $URL -H 'Content-Type: application/json' -d '{"provider":"wayforpay","wfp":{
  "orderDate":1700000000,"amount":"200.00","currency":"UAH",
  "productName":["Table, Oak, Black, 45x60 CM"],"productPrice":["100.00"],"productCount":["2"]}}'

# amount не збігається з сумою → 400 "Invalid payload" з масивом details
curl -s -X POST $URL -H 'Content-Type: application/json' -d '{"provider":"wayforpay","wfp":{
  "orderDate":1700000000,"amount":"999.00","currency":"UAH",
  "productName":["Table"],"productPrice":["100.00"],"productCount":["2"]}}'

# без provider → 400
curl -s -X POST $URL -H 'Content-Type: application/json' -d '{"wfp":{}}'

# GET → 405 (так само для wfp-callback); OPTIONS → 200 з CORS-заголовками
curl -s -o /dev/null -w '%{http_code}\n' $URL
curl -s -i -X OPTIONS $URL | grep -i '^HTTP\|access-control'
```

Колбек і «лист рівно один раз» — `scripts/replay-callback.js`, див.
[brevo-and-blobs.md](brevo-and-blobs.md#ручна-перевірка-лист-рівно-один-раз).

### Юніт-тести

`npm test` (vitest): утиліти бекенду (`netlify/functions/utils/*.test.js`) і чисті функції
фронту (`test/app-utils.test.js`). Фронт тестується так: `app.js` — одна IIFE, назовні лише
заморожений `window.RaeCartUtils`; тест стабить `window` і `localStorage` та імпортує файл як є,
а DOM-колбек лише стає в чергу `window.Webflow` і не виконується. DOM-поведінку перевіряти в
харнесі (вручну або Playwright).

### Підводні камені

- **`.env` перекриває Netlify UI в `netlify dev`**, але змінні, яких немає в `.env`,
  підтягуються з UI прив'язаного сайту. Щоб локально не отримати live-секрет:
  - у `.env` явно тримати `WFP_SECRET_KEY=` (порожнім) і `WFP_TEST_MODE=true`;
  - у Netlify UI для live-значень обирати контекст **Production**, а не «All».
  У виводі `netlify dev` видно, звідки кожна змінна (`Injected .env file env var` /
  `Ignored ... (defined in .env file)`).
- `netlify dev` не завжди перезавантажує змінені модулі функцій. Поведінка не змінилась —
  перезапустити.
- **Draft-деплой** (`netlify deploy --no-build --dir public --functions netlify/functions`)
  дає окремий URL без чіпання проду, але зараз такі деплої закриті Netlify-авторизацією
  (`sso_login_context: non_production`): із Webflow вони не підвантажаться, поки захист не
  вимкнути в Site configuration → Access & security.
- **`command` у `netlify.toml` не видаляти**: в UI сайту лишилась `npm run build`, якого немає
  в `package.json`, і без перевизначення деплой падає.

### Тест на живому Webflow-сайті

`app.js` з тунелю все одно шле checkout на прод (`CHECKOUT_ENDPOINT` — константа). Тому для
тесту на сайті в Webflow → Custom code **тимчасово**: перед скриптом
`window.RAE_CHECKOUT_ENDPOINT = "https://<slug>--rae-shop.netlify.live/.netlify/functions/checkout"`,
а `src` скрипта — `https://<slug>--rae-shop.netlify.live/app.js`. **Замінити** `src` (або
закоментувати прод-тег), а не додавати другий активний тег — інакше обробники кошика
навісяться двічі. Після тесту **повернути** прод-`src`, прибрати перевизначення й
перепублікувати (пункт у [prod-checklist.md](prod-checklist.md), розділ 4).

## Перехід на прод

1. Netlify → Environment variables, контекст **Production**: `WFP_MERCHANT_ACCOUNT`,
   `WFP_MERCHANT_DOMAIN`, `WFP_SECRET_KEY`, `WFP_SERVICE_URL`, `WFP_TEST_MODE` не `true`,
   `ORDER_EMAIL_ENABLED` і `BREVO_*` (лише коли вмикаємо лист), `CORS_ALLOWED_ORIGIN` з усіма доменами, `WFP_RETURN_URL` (без нього
   WFP не поверне покупця на «Дякуємо»).
2. Контекст **Deploy Previews**: `WFP_TEST_MODE=true`, щоб прев'ю не ходили в live.
3. **Не** задавати в проді `DEBUG_WFP_CALLBACK`.
4. Кабінет WFP реального мерчанта:
   - домен збігається з `WFP_MERCHANT_DOMAIN` (в env без протоколу; якщо WFP відхилить
     підпис чи домен, спробувати з протоколом);
   - **email на сторінці оплати обов'язковий**, інакше колбек прийде без email і лист не піде;
   - увімкнена валюта UAH (`WFP_CURRENCY` і `ALLOWED_CURRENCIES` — лише UAH).
5. Деплой: push у `main` → Netlify деплоїть статику й функції. Змінні застосуються з цим деплоєм.
6. Webflow: `src` скрипта = `https://rae-shop.netlify.app/app.js`.
7. Пройти [prod-checklist.md](prod-checklist.md) → «Перевірка після деплою».

# Аналітика: Microsoft Clarity + GA4 + Meta Pixel

У коді **ввімкнено Clarity** (`enabled: true`, ID `ztgmn6spvb`, з 2026-12-18); GA4 і Meta порожні й не
вантажаться. На сайті запрацює після деплою й підключення файлу в Head Webflow (чекліст нижче, з п. 3).
Якщо вимкнути (`enabled: false`) — нуль запитів до сторонніх сервісів, нуль кук,
нуль записів у localStorage, нуль слухачів; `window.RaeAnalytics` існує, але всі методи — no-op.

Навіть при `enabled: true` сервіси стартують **лише після згоди**: людина натискає «Погодитись»
(`#cookie-btn`) у кукі-банері. До цього — нуль запитів до сторонніх сервісів, нуль кук, нуль записів
аналітики в localStorage, події не буферизуються. Деталі — розділ «Згода».

## Як це влаштовано

| Файл | Роль |
|---|---|
| `public/analytics.js` | Одна IIFE (без import/export). Конфіг, ініціалізація трьох тегів **після згоди**, `window.RaeAnalytics` (API), `window.RaeAnalyticsUtils` (чисті функції, зокрема `hasValidConsent`), `purchase` на сторінці «Дякуємо». Банера в ньому немає |
| Webflow Custom code (Footer), блок «Cookie banner» | Банер `#cookie-banner` / кнопка `#cookie-btn`: показує банер, на клік пише `rae_cookie_consent` і шле подію `rae:cookie-consent`. Копія скрипта — у обох харнесах |
| `public/app.js` | Лише викликає `window.RaeAnalytics.track(...)` / `rememberPendingPurchase(...)` через обгортки `trackAnalytics` / `rememberPendingPurchase` (захищені `try/catch`: немає `analytics.js` або він вимкнений — нічого не ламається) |
| `test/analytics-utils.test.js` | Юніт-тести чистих функцій (`npm test`) |
| `test/local-preview.html`, `test/analytics-preview.html` | Харнеси (конфіг із фейковими ID через `window.RAE_ANALYTICS_CONFIG`; банер `#cookie-banner`/`#cookie-btn` + копія скрипта банера, тож повний сценарій «згода → аналітика» перевіряється локально) |

`analytics.js` вантажиться **у Head раніше за `app.js`** (footer). Сервіси ініціалізуються
під час активації (стаби `dataLayer/gtag`, `fbq`, `clarity` з чергами), тож події, що прийшли до
завантаження справжніх тегів, не губляться. Активація — одразу при виконанні скрипта, якщо в
localStorage уже є чинна згода, інакше — на подію `rae:cookie-consent` (без перезавантаження сторінки).

### Конфіг

Блок `ANALYTICS_CONFIG` нагорі `analytics.js`:

```js
const ANALYTICS_CONFIG = {
  enabled: true,
  clarityProjectId: "ztgmn6spvb", // [a-z0-9]{3,32}
  ga4MeasurementId: "",   // ^G-[A-Z0-9]+$
  metaPixelId: "",        // лише цифри, 5-20
};
```

- `enabled` — лише строгий `true`. Порожній ID сервісу -> сервіс не вантажиться (решта вантажаться).
  Невалідний ID -> сервіс пропущено + `console.warn` (значення ID в повідомлення не потрапляє).
  ID потрапляють в URL/код лише після перевірки форматом (ін'єкції немає).
- `window.RAE_ANALYTICS_CONFIG` перевизначає конфіг **лише на тестових хостах**
  (`isOverrideAllowedHost`): `localhost`, `127.0.0.1`, `file:`, тунель Netlify `*.netlify.live` і staging
  Webflow `*.webflow.io`. Суфікс строгий (з крапкою): `evil-webflow.io`, `webflow.io.evil.com`,
  `xnetlify.live` — ні. На будь-якому іншому хості (майбутній кастомний домен = прод) override
  **ігнорується**, діє лише `ANALYTICS_CONFIG` з файлу (у дебаг-режимі в консолі буде запис про це).
- **Тест на staging/тунелі без зміни файлу:** у Webflow Custom code (Head) **перед** тегом `analytics.js`:
  ```html
  <script>
    window.RAE_ANALYTICS_CONFIG = { enabled: true, ga4MeasurementId: "G-XXXXXXXXXX" };
  </script>
  <script src="https://rae-shop.netlify.app/analytics.js"></script>
  ```
  **Ризик:** поки в сайту немає кастомного домену, прод-трафік теж іде на `*.webflow.io`, тож такий
  override у Custom code вплине на реальних відвідувачів. Після тестів його обов'язково прибрати
  (або одразу вписати ID в `ANALYTICS_CONFIG` і не користуватися override).
- Дебаг: `?rae_analytics_debug=1` або `localStorage.rae_analytics_debug = "1"` — події (з повним
  payload) логуються в консоль із префіксом `[RaeAnalytics]`.

### Згода

Рішення бізнесу (2026-12-18): аналітика **не вмикається автоматично** — лише після того, як людина
натисне кнопку «Погодитись» у кукі-банері. Кнопки «Відхилити» і закриття банера немає: банер
показується, доки людина не погодиться. Єдине джерело згоди — банер у Webflow; `analytics.js`
власної логіки банера не має.

**Контракт банер ↔ `analytics.js`:**

| Що | Значення |
|---|---|
| Хуки | `#cookie-banner` (банер), `#cookie-btn` (кнопка, `div`) — скрипт у Webflow Custom code (Footer) |
| Сховище | `localStorage.rae_cookie_consent` = мітка часу (мс) моменту згоди |
| Чинність | `0 < вік < 365 діб`; майбутня мітка, `"0"`, сміття, порожнє — не згода (`hasValidConsent`) |
| Подія | `rae:cookie-consent` на `window` одразу після кліку (працює, навіть якщо localStorage недоступний — тоді після перезавантаження банер покажеться знову) |

**Що робить `analytics.js` при `enabled:true`:**

- чинна згода в сховищі -> сервіси стартують одразу, синхронно;
- інакше слухає подію `rae:cookie-consent` (один раз) і запускає сервіси на цій же сторінці. Активація
  рівно один раз, повторні події ігноруються;
- до згоди `window.RaeAnalytics` існує, `isEnabled()` -> `false`, `track` і `rememberPendingPurchase` —
  no-op без записів. Події до згоди **не буферизуються** і після згоди не відтворюються (відкриття
  сторінки товару до кліку `view_item` не дасть); після згоди той самий об'єкт починає працювати;
- `?order=` і `?status=` з адреси прибираються на старті **незалежно від згоди** (щоб номер не потрапив
  у теги, якщо згоду дадуть на цій сторінці); обробка сторінки «Дякуємо» (`purchase`) — лише після
  активації й готовності DOM;
- старий ключ `rae_cookie_banner_closed` (клік «Зрозуміло» до 2026-12-18) **не є згодою** й ігнорується:
  такі відвідувачі побачать банер ще раз.

**Сигнали згоди** (теги вантажаться лише після кліку, тож завжди `granted`):

- **GA4:** перед `config` викликається `gtag('consent','default', {ad_storage, analytics_storage,
  ad_user_data, ad_personalization: 'granted'})` (Consent Mode v2) — явно, щоб поведінка тега була
  передбачуваною.
- **Clarity:** одразу після тега `clarity('consentv2', {ad_Storage:'granted', analytics_Storage:'granted'})`
  (регістр — як у документації Clarity). З жовтня 2025 Clarity вимагає сигнал згоди для відвідувачів
  ЄЕЗ/UK/CH; без нього сесії з цих регіонів не записуються.
- **Meta Pixel:** окремого сигналу згоди в базовому коді немає (є `fbq('consent','grant'|'revoke')`;
  не використовується, бо піксель взагалі не вантажиться до згоди).

**GDPR / ризики.** Попередня згода (opt-in) до будь-якого трекінгу — це вимога ЄС (GDPR / ePrivacy) і
норма для аудиторії поза Україною; тут вона реалізована. Лишається:

- відкликання згоди зараз немає (немає кнопки «Відхилити»/налаштувань): людина може лише очистити
  localStorage і куки; якщо знадобиться — додати посилання «Змінити налаштування кукі» у футер;
- згода діє 12 місяців, далі банер показується знову;
- якщо localStorage недоступний, згода діє лише до закриття сторінки;
- політика конфіденційності має описувати збір аналітики лише після згоди (пункт 8 чекліста).

### Події

Валюта — завжди `UAH` (`WFP_CURRENCY` в `app.js`; запис `rae_pending_purchase` теж у UAH). `value` = Σ price×quantity з нормалізованих
значень кошика (`toSafeNumber`/`toCount`), без NaN. `item_id`/`id` — slug назви товару
(`slugifyName`; SKU на сайті немає); `item_name` — назва; `item_variant` — `колір / матеріал / ВxР CM`
(порожні частини пропускаються, поле не шлеться, якщо порожнє). Варіант збирається окремо від
`composeProductName` (там у рядку ще й назва, а рядок — контракт для підпису WFP/Blobs/листа; чіпати
його заради аналітики не можна).

| Дія на сайті | Де в `app.js` | GA4 | Meta | Clarity |
|---|---|---|---|---|
| Відкрито сторінку товару (один раз) | ініціалізація | `view_item` | `ViewContent` | — |
| Додано в кошик (кнопка `.js-add-to-cart`) | `addToCart` | `add_to_cart` (quantity 1) | `AddToCart` | `add_to_cart` |
| «+» у кошику | `incrementItem` | `add_to_cart` (quantity 1) | `AddToCart` | `add_to_cart` |
| «−» у кошику (в т.ч. до нуля) | `decrementItem` | `remove_from_cart` (quantity 1) | — | — |
| Видалення позиції (`.remove-btn`) | `removeFromCart` | `remove_from_cart` (вся кількість позиції) | — | — |
| Відкрито непорожній кошик | `openCartModal` (лише при фактичному відкритті) | `view_cart` | — | — |
| Клік «Оформити» (непорожній кошик) | `submitOrder` | `begin_checkout` | `InitiateCheckout` (+`num_items`) | `begin_checkout` |
| Сторінка «Дякуємо», оплата `approved` | `analytics.js` | `purchase` (`transaction_id` = `orderReference`) | `Purchase` | `purchase` |
| Будь-яка сторінка | `analytics.js` | `page_view` (автоматично від `config`) | `PageView` | сесія/перегляди автоматично |

Поля payload:

- GA4: `{currency, value, items:[{item_id, item_name, item_variant?, price, quantity}]}`; для
  `purchase` ще `transaction_id`.
- Meta: `{currency, value, content_type:'product', content_ids:[…унікальні], contents:[{id, quantity}]}`;
  для `InitiateCheckout` ще `num_items` (Σ кількостей).

Рішення щодо «+/−»: кожна зміна кількості — окрема подія з `quantity: 1`, щоб суми в GA4 сходилися з
реальним кошиком; «додати» в картці товару й «+» у кошику — різні кліки, дублювання одного кліка немає.
`view_cart` стріляє й після додавання (кошик відкривається автоматично) — це реальний перегляд кошика.
`view_item`: сторінка товару = `.product` у `[data-item="product-wrapper"]` з радіо кольору/матеріалу
(або єдиний `.product` на сторінці); каталог з багатьма картками без радіо подію не шле.

**Жодних PII:** ні email, ні телефону, ні імені (їх на сайті немає, WFP збирає сам). `orderReference`
іде лише як `transaction_id` покупки: параметри `order` і `status` з адреси сторінки «Дякуємо»
`analytics.js` забирає **на старті, до ініціалізації сервісів** (`stripReturnParams` +
`history.replaceState`; інші query-параметри й hash лишаються), тож у `page_location` GA4, Meta `PageView`
і URL сесії Clarity вони не потрапляють. Значення зберігаються в замиканні, `purchase` бере їх звідти.
Прибирається лише при `enabled:true` (вимкнено — адреса не чіпається). Побічний ефект: reload сторінки
«Дякуємо» вже без `?order=…` — це й є бажаний дедуп (повторного `purchase` немає).

**Межі значень:** позиція з ціною > 1 000 000 грн або кількістю > 1000 відкидається цілком (подія з
вигаданими числами гірша за відсутню); у подію йде не більше 200 позицій (ліміт GA4); сума події
> 10 000 000 грн -> подія не йде (найдорожчий столик — до ~90 000 грн, тож запас достатній). `Infinity`/`NaN` дають 0 і відкидаються. Для `purchase` `value` із запису
очікуваної покупки використовується, лише якщо збігається із сумою позицій (±0.01); інакше береться сума
позицій (подію не скасовуємо — покупка справжня, а суму визначають самі позиції).

### Покупка (`purchase`)

1. `submitOrder`, перед редіректом на WFP (гілка `offline` — `orderReference` з відповіді; гілка
   `form` — `data.wfp.fields.orderReference`), викликає `RaeAnalytics.rememberPendingPurchase(...)`.
   У `localStorage.rae_pending_purchase` лягає список (до 5) записів
   `{orderReference, value, currency, items, savedAt}` з TTL 1 доба. Пишеться **лише коли
   аналітику ввімкнено** — при `enabled:false` у localStorage не з'являється нічого нового.
2. Бекенд (`wfp-return`) перенаправляє покупця на сторінку Webflow «Дякуємо»:
   `?order=RAE_12345678&status=approved` (або `status=pending`); при відмові `wfp-return` сам показує
   сторінку «Оплата не пройшла» (на домені Netlify, без аналітики й без редіректу).
3. На сторінці з маркером `[data-rae-thank-you]` `analytics.js` стріляє `purchase`, лише якщо
   одночасно: маркер є, `status=approved`, `order` ∈ `^RAE_\d{8}$`, збігається з `orderReference`
   непротермінованої очікуваної покупки й ще не відправлявся (чисте рішення — `decidePurchase`).
4. Дедуп: спершу `orderReference` дописується в `rae_analytics_sent_orders` (останні 20), очікувана
   покупка видаляється, потім шлеться подія — перезавантаження не дає дубля.

Наслідки: покупка в **іншому браузері/вікні** (напр. відкрили лінк оплати на телефоні) не потрапить у
аналітику — очікуваної покупки там немає. Це свідомо: інакше `?order=…&status=approved` можна було б
підробити в URL. Сторінка «Дякуємо» й сайт із кошиком мають бути на **одному origin** (localStorage).
Кошик очищає `app.js` на сторінці «Дякуємо» (див. нижче) і від `purchase` не залежить: подія бере
позиції з `rae_pending_purchase`, а не з кошика.

**`window.RaeReturnParams`.** `analytics.js` прибирає `order`/`status` з адреси раніше, ніж стартує
`app.js` (він у Footer). Тож перед прибиранням `analytics.js` віддає перевірені значення в
`window.RaeReturnParams = Object.freeze({orderReference, status})`: `orderReference` лише `^RAE_\d{8}$`,
`status` лише `approved|pending`, інакше `""`. Виставляється лише при `enabled:true`; `app.js` на сторінці
`[data-rae-thank-you]` бере його, а якщо його немає — сам розбирає `location.search` (та сама перевірка) і
прибирає ці два параметри через `replaceState`. Стан сторінки й номер переживають перезавантаження
(`sessionStorage.rae_last_return`), кошик повторно не очищається. Хуки сторінки — `dom-hooks.md`.

## Які ключі де зберігати

- **Публічні ID** — GA4 Measurement ID (`G-…`), Meta Pixel ID, Clarity Project ID — лежать
  у `ANALYTICS_CONFIG` у `public/analytics.js` і комітяться в git. Це **не секрети**: браузер кожного
  відвідувача мусить їх отримати, тож на будь-якому сайті їх видно в коді сторінки. Змінні Netlify
  їх не сховають (значення все одно дійде до браузера), а збірки, яка підставила б змінну в
  `analytics.js`, немає — окремий запит за конфігом лише затримав би старт аналітики.
- **Секретні ключі** — GA4 Measurement Protocol **API secret**, Meta Conversions API **access
  token** (знадобляться для серверного `purchase`, див. «Ризики й наступні кроки»), а також
  API-токени Clarity для експорту даних — **лише** в env Netlify (UI, контекст Production), як
  ключі WFP і Brevo. Ніколи в коді, git, `public/` чи Custom code Webflow: вони дають право слати
  дані від імені акаунта клієнта.

## Чекліст активації

1. **Отримати ID**
   - Clarity: clarity.microsoft.com -> проєкт -> Settings -> Overview -> **Project ID**.
   - GA4: analytics.google.com -> Admin -> Data streams -> веб-потік -> **Measurement ID** (`G-…`).
   - Meta: Events Manager -> Data sources -> Pixel -> **Pixel ID** (цифри).
2. **Вписати** їх у `ANALYTICS_CONFIG` у `public/analytics.js`, змінити `enabled: false` -> `true`.
   **Можна поетапно** (рішення 2026-12-18: спершу лише Clarity). Сервіс із порожнім ID не вантажиться
   взагалі (жодного запиту чи куки), а події кошика й покупки йдуть лише в завантажені сервіси:
   - **Етап 1 — лише Clarity:** `enabled: true`, `clarityProjectId: "<ID>"`, `ga4MeasurementId` і
     `metaPixelId` лишити `""`.
   - **Пізніше — GA4 і/або Meta:** вписати `ga4MeasurementId` і/або `metaPixelId`, задеплоїти. Код подій,
     покупки й перевірки ID для них уже готовий; у Webflow нічого не змінюється (тег той самий).
     Перевірити — розділ «Перевірка після запуску».
3. **Деплой:** `analytics.js` деплоїться разом з `app.js` (`public/` на Netlify `rae-shop`, push у `main`
   через PR; збірки немає). Перевірити, що `https://rae-shop.netlify.app/analytics.js` віддається.
4. **Webflow (потрібне підтвердження користувача, це прод):** Site settings -> Custom code -> **Head code**:
   `<script src="https://rae-shop.netlify.app/analytics.js"></script>` — **раніше** за app.js (він у footer).
   `analytics.js` — **перший** скрипт у Head, і **без** вбудованих аналітичних інтеграцій Webflow (GA / Pixel у
   Site settings, Webflow Analyze): він прибирає `?order=` з адреси лише для тегів, що вантажаться після нього.
5. **Сторінки Webflow:**
   - «Дякуємо»: додати елемент з атрибутом `data-rae-thank-you`.
   - Кукі-банер: `#cookie-banner` / `#cookie-btn`, скрипт у Webflow Custom code (Footer). **Нова версія
     скрипта** (ключ `rae_cookie_consent` + подія `rae:cookie-consent`) має бути вставлена **до або разом із**
     вмиканням `enabled: true`; старий скрипт (`rae_cookie_banner_closed`) згоди не дає, і аналітика
     просто не стартуватиме. Атрибутів `data-rae-cookie-banner*` більше немає. Деталі — [dom-hooks.md](dom-hooks.md).
6. **Env бекенду** (описує [env.md](env.md)): `WFP_RETURN_URL`. Адреса сайту для «Дякуємо» — константа
   в `utils/site-origin.js`, не env.
7. **Форма «Консультація»** (навбар, усі сторінки; поля `name`, `Phone-Email`, `Message`). Для Clarity
   нічого обов'язкового: текст у полях він маскує завжди; для запасу — `data-clarity-mask="true"` на форму.
   **До вмикання Meta Pixel:** вимкнути Automatic Advanced Matching у Meta Events Manager і додати
   `fbq('set','autoConfig',false,<pixelId>)` перед `init`, інакше піксель може забрати телефон/email з форми.
8. **Політика конфіденційності** (Webflow `/privacy-policy`) описує **лише Clarity** і має містити пункт:
   аналітика вмикається лише після натискання «Погодитись» у кукі-банері. Перед вмиканням GA4,
   Meta Pixel або Brevo — дописати їх туди (розділи 2–5, 7, 8) і оновити дату.
9. **Publish** сайту Webflow — після явного підтвердження.

## Ризики й наступні кроки

- **Підроблена покупка з консолі.** Покупку з довільною сумою може підробити будь-хто з консолі —
  це властивість будь-якого клієнтського пікселя (перевірки на клієнті лише ускладнюють, не захищають).
  Перед запуском реклами з оптимізацією на Purchase — слати `purchase` із **сервера** після підтвердження
  оплати (GA4 Measurement Protocol + Meta Conversions API з `transaction_id`/`event_id` = `orderReference`
  для дедупу з клієнтською подією).
- **Override на `*.webflow.io`.** Коли з'явиться кастомний домен, звузити дозвіл override у
  `isOverrideAllowedHost` до `rae-otsedesign.webflow.io` (або прибрати `*.webflow.io`).
- **Форма «Консультація»** збирає ім'я й телефон/email — обмеження для Meta Pixel див. у пункті 7 чекліста.
- **Відкликання згоди** — зараз немає, див. розділ «Згода».

## Перевірка після запуску

- **GA4:** Admin -> DebugView (потрібне розширення Tag Assistant / `debug_mode`) і Reports -> Realtime:
  `page_view`, `view_item`, `add_to_cart`, `begin_checkout`, `purchase`.
- **Meta:** розширення Meta Pixel Helper (зелена іконка, події) і Events Manager -> Test events.
- **Clarity:** Dashboard -> Live (сесії з'являються за кілька хвилин); у Recordings — події
  `add_to_cart`, `begin_checkout`, `purchase`.
- **Консоль:** `?rae_analytics_debug=1` — кожна подія з payload; `console.warn [RaeAnalytics] … невалідний ID` означає помилку формату ID.
- **Мережа:** Network -> запити на `googletagmanager.com`, `connect.facebook.net`, `clarity.ms`; куки `_ga`, `_fbp`, `_clck`.

## Тест без справжніх мереж

Харнеси підключають `analytics.js` із фейковими валідними ID й містять банер `#cookie-banner`/`#cookie-btn`
із копією скрипта банера: аналітика стартує лише після кліку «Погодитись». Щоб почати «з нуля» —
очистити `localStorage.rae_cookie_consent`. Теги вантажать реальні домени, тож у
Playwright їх блокують (`page.route('**/*', …abort)` для не-локальних URL): стаби лишаються, а черги
можна читати — `window.dataLayer` (GA4), `window.fbq.queue` (Meta), `window.clarity.q` (Clarity).
`?analytics=off` у `local-preview.html` вимикає аналітику; `test/analytics-preview.html` — сторінка «Дякуємо»
(кнопка «Зберегти RAE_12345678» — працює лише після згоди, посилання approved/pending/чужий order, `?no_marker=1`).

Сценарій перевірки згоди (Playwright, сторонні домени блокуються через `page.route`, запити логуються):
до кліку — нуль запитів до `clarity.ms`/`googletagmanager`/`facebook`, немає `window.clarity` і ключів `rae_*`;
клік — рівно один запит `clarity.ms`, у `clarity.q` є `consentv2`; reload — Clarity стартує одразу, банера немає;
протермінована згода або лише старий `rae_cookie_banner_closed` — нічого не вантажиться; localStorage
недоступний — після кліку все працює на цій сторінці.

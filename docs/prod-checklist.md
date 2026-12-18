# Чекліст перед продом (Rae — WayForPay checkout)

Актуально з моменту, коли з'являються реальні клієнтські токени WFP і проєкт іде на прод.
До того бекенд працює на публічному sandbox-мерчанті WFP (`WFP_TEST_MODE=true`), див.
[env.md](env.md).

---

## План за аудитом security (2026-12-10)

Рішення користувача щодо знахідок security по кошику. Деталі пунктів — у розділах нижче.

**Зараз**
- [ ] Прибрати тег тунелю `*.netlify.live` з Webflow Custom code, повернути прод-`app.js`/`app.css`,
      перепублікувати (розділ 4). Чекає рішення: після перемикання staging працює на коді з
      `main`, поки зміни гілки не задеплоєні.
- [x] Не логувати підпис колбеку WFP (`expected`/`got`), маскувати підписи в DEBUG-лозі.

**Разом із серверною перевіркою цін (розділ 0)**
- [ ] Обмежити вміст і довжину `productName`, кількість позицій (розділ 5, п. 3).
- [ ] Сувора валідація чисел і розміру payload (розділ 5, п. 4).
- [x] Валюта фіксується на сервері: лише UAH (розділ 0).

**Повторний аудит security (2026-12-11) — чекає рішення**
- [ ] [середньо] Тестові середовища — відкритий ретранслятор листів Rae: у тестовому режимі
      колбек підписується публічним sandbox-ключем, тож будь-хто з URL тунелю/Deploy Preview
      створює замовлення і шле `Approved` з email жертви → справжній лист Brevo без оплати.
      Preview ще й пише в спільне з продом сховище `orders`. Виправлення: окреме сховище для
      тестового режиму (`orders-test`), у тестовому режимі лист лише на allow-list
      (`BREVO_TEST_RECIPIENTS`), `BREVO_*` лише в контексті Production, тунель гасити після тесту.
- [ ] [низько] Колбек на тіло з об'єктом без `toString` кидає виняток → 500 замість ACK:
      `try/catch` у handler з ACK `invalid-request`, `s()` для об'єктів → `""`.
- [ ] [низько] Порожні масиви товарів з `amount: "0.01"` проходять checkout — вимагати ≥ 1 товар
      (разом із 5.4).
- [ ] [гігієна] `;` у назві/опції з Webflow CMS тепер дає 400 — замінювати `;` у
      `composeProductName` або не допускати в CMS.

**Окремо**
- [ ] Валідувати адресу оплати на фронті, override endpoint лише рядком (розділ 4).
- [ ] Сторонні скрипти з CDN — фіксована версія + SRI (розділ 4).
- [x] Посилання порожнього кошика веде на `/` — головна поточного домену (staging або прод).

## 0. Блокери

- [ ] **Листи Brevo на паузі (рішення замовника, 2026-12-11).** Бізнес поки не використовує
  розсилку Brevo. Перед продом поставити на паузу ту частину колбеку, що обробляє оплачене
  замовлення й шле лист (`handleApprovedPayment` у `wfp-callback.js`): явний вимикач (напр. env
  `ORDER_EMAIL_ENABLED`, за замовчуванням вимкнено) замість покладатися на порожні `BREVO_*`.
  Колбек і далі **завжди** повертає ACK WFP і перевіряє підпис; оплата не залежить від листа.
  Поки пауза — пункти про Brevo нижче (доступи, «рівно один раз», розділ 3 Brevo, перевірки
  після деплою про лист) і знахідка про ретранслятор листів у тестових середовищах неактуальні
  для запуску; повернутись до них, коли розсилку увімкнуть.

- [ ] **Серверна перевірка цін — блокер проду з реальними платежами.** Ціна приходить з браузера
  (localStorage, з `data-price`), а `validate-wfp.js` звіряє лише внутрішню узгодженість
  `amount == Σ productPrice × productCount`. Покупець може відредагувати `price` у localStorage:
  `amount` і `productPrice` перерахуються з підробленого значення, і перевірка пройде.
  - Ціна в Rae залежить від конфігурації (колір, матеріал, висота, радіус), а
    `composeProductName` склеює конфігурацію в рядок назви.
  - Потрібен серверний прайс (товар + конфігурація → ціна). Фронт має слати структуровані
    позиції (назва + опції + `cnt`), а `productName` / `productPrice` / `amount` збирати й
    перевіряти в `checkout.js` до підпису, в окремому модулі `utils/`.
  - Звідки брати прайс (JSON у репо чи Webflow CMS API з токеном) — вирішити з клієнтом.
  - Не зламати ланцюжок `composeProductName` → підпис → Blobs → лист (див.
    [wayforpay.md](wayforpay.md#конфігурації-товару-в-productname)).

- [ ] **Доступи до Brevo-акаунту клієнта Rae** (`BREVO_API_KEY`,
  `BREVO_ORDER_CONFIRMATION_TEMPLATE_ID`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`). Код готовий
  і без них: лист не надсилається, помилка логується, ACK для WFP повертається.

- [x] **Валюта: UAH** (рішення замовника, 2026-12-18; до того був USD). `WFP_CURRENCY = "UAH"` у
  `public/app.js`, `ANALYTICS_CURRENCY` у `public/analytics.js`, `ALLOWED_CURRENCIES = ["UAH"]` у
  `validate-wfp.js`; інша валюта → 400. Конвертації й курсів у коді немає.
  - [ ] **Код з UAH деплоїти лише разом із гривневими цінами у Webflow** — і `data-price`, і видима
    ціна на сторінках, і знак `$` у розмітці кошика та карток → `₴`/`грн`. Інакше столик за
    1950 USD оплатиться як 1950 грн. `data-price` — лише цифри: `81900` або `81900.50`
    (`81900,50` скрипт прочитає як `8190050`, `81.900` — як `81.9`). У кошику знак уже змінено на `UAH`
    (компонент Cart inner, 2026-12-18); у картках на головній ще `$`.
  - [x] **Старі кошики з доларовими цінами.** Запис кошика має поле `currency`; `getCartWithExpiry` відкидає
    запис з іншою валютою або без поля.
  - [ ] **Live-мерчанта вмикати не раніше ніж через 3 дні** після одночасного виходу гривневих цін і коду
    (security 2026-12-18, середньо). Якщо код випередить ціни (або у покупця відкрита стара вкладка), у кошик
    піде `1950` з позначкою UAH, і він проживе до 3 днів (TTL). Порядок: `WFP_TEST_MODE=true` → publish цін →
    одразу деплой коду → 3 дні → live. Альтернатива: змінити `CART_STORAGE_KEY` перед live.
    Остаточно закриває серверна перевірка цін.
  - [ ] Кабінет **live**-мерчанта WFP приймає UAH (sandbox приймає все, тож перевірити можна
    лише там) — пункт у розділі 3.

## 1. Перевірити (незакриті пункти міграції)

- [ ] **Sandbox-оплата через тунель без `signature mismatch`.** `npm run dev`,
  `test/local-preview.html` → кошик → оплата тестовою карткою WFP → у логах колбеку валідний
  підпис і ACK. Підтверджує apiVersion 2, серверний `orderReference` і рефактори
  (`timingSafeEqual`, `parse-callback-body.js`, `cors.js`) на живому колбеку.
- [ ] **Звірка полів колбеку apiVersion 2.** Та сама оплата з `DEBUG_WFP_CALLBACK=1`: зберегти
  тіло колбеку, звірити `deliveryName`, `deliveryPhone`, `deliveryAddress`, `clientName`,
  `email`, `phone` з тим, що читає `wfp-callback.js` (зараз `clientFirstName/LastName`,
  `email || clientEmail`, `phone || clientPhone`). За результатом:
  - оновити розділ «apiVersion 2» у [wayforpay.md](wayforpay.md#apiversion-2);
  - вирішити з клієнтом, чи додавати `deliveryAddress` у шаблон Brevo і чи брати
    ім'я/телефон отримувача з `delivery*`.
- [ ] **Лист рівно один раз з реальним Brevo.** Коли будуть `BREVO_*`: `scripts/replay-callback.js`
  дає `Brevo order confirmation email sent`, потім `order already processed, skipping email`,
  лист один. Див. [brevo-and-blobs.md](brevo-and-blobs.md#ручна-перевірка-лист-рівно-один-раз).
- [ ] **Scheduled functions на плані сайту `rae-shop`.** Після деплою в Netlify → Functions у
  `cleanup-orders` є позначка **Scheduled** (див. розділ 7).
- [ ] **Звузити `passthrough` у `checkout.js`.** Зараз з клієнта проходять `regular*`
  (регулярні платежі), `alternative*`, `client*`, `orderTimeout`/`orderLifetime`. Rae
  використовує лише `paymentSystems`, `deliveryList`. Вирішити, що лишити.

## 2. Netlify → Environment variables (сайт `rae-shop`)

Контекст **Production**:
- [ ] `WFP_MERCHANT_ACCOUNT` — реальний merchantAccount Rae
- [ ] `WFP_MERCHANT_DOMAIN` — домен, зареєстрований у WFP (без протоколу)
- [ ] `WFP_SECRET_KEY` — live-секрет
- [ ] `WFP_SERVICE_URL` = `https://rae-shop.netlify.app/.netlify/functions/wfp-callback`
      (без нього live-checkout повертає 500)
- [ ] `WFP_TEST_MODE` **не** `true` (`false` або не задано)
- [ ] `CORS_ALLOWED_ORIGIN` — усі домени Webflow-сайту через кому (staging `webflow.io` + прод
      з `www` і без: `https://www.raebytovstyi.com`, `https://raebytovstyi.com`)
- [x] `WFP_RETURN_URL` = `https://rae-shop.netlify.app/.netlify/functions/wfp-return` (розділ 6)
- [ ] `BREVO_API_KEY`, `BREVO_ORDER_CONFIRMATION_TEMPLATE_ID`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`
- [ ] `DEBUG_WFP_CALLBACK` **не** задано
- [ ] `WFP_TEST_SECRET_KEY` у Production не потрібен

Контекст **Deploy Previews**:
- [ ] `WFP_TEST_MODE=true` — інакше прев'ю працюють у live (або падають з 500)

## 3. Кабінет WFP і Brevo

- [ ] WFP: домен мерчанта збігається з `WFP_MERCHANT_DOMAIN`
- [ ] WFP: email покупця на сторінці оплати — обов'язковий (без нього лист не піде)
- [ ] WFP: live-мерчант приймає UAH (`WFP_CURRENCY`, розділ 0)
- [ ] Brevo: домен відправника автентифіковано (DKIM/DMARC), відправник верифікований
- [ ] Brevo: блокування невідомих IP вимкнено (інакше `401` з Netlify Functions)
- [ ] Brevo: шаблон «Order confirmation» активний, містить `orderNumber`, `orderDate`,
      `recipientName`, `phone`, `products`, `total`; `deliveryAddress` — за результатом звірки
      (розділ 1). `products` — один текстовий блок, не цикл
- [ ] Brevo: тестовий лист із шаблону доходить

## 4. Код у репозиторії

- [ ] `CHECKOUT_ENDPOINT` у `public/app.js` =
      `https://rae-shop.netlify.app/.netlify/functions/checkout` — фінальний URL сайту
- [ ] `window.RAE_CHECKOUT_ENDPOINT` не встановлюється ніде, крім `test/local-preview.html`
      (і не лишився в Webflow Custom code після тестів)
- [ ] `CART_PAGE_URL` у `public/app.js` — `""`, редірект після додавання свідомо вимкнений
      (кошик у модалках). Заповнити, лише якщо редірект вирішать увімкнути
- [ ] Селектори з [dom-hooks.md](dom-hooks.md) звірені з розміткою Webflow-сайту Rae —
      зокрема `.checkout-button`, формат `data-price` і відсутність дублікатів `#cart-container`
- [ ] `netlify.toml`: `cleanup-orders` має `schedule = "@daily"`, `command` не видалено
- [ ] `npm test` зелений
- [ ] **Webflow Custom code (site, head/footer): рівно один `app.js` і один `app.css` з
      `https://rae-shop.netlify.app`, без `*.netlify.live`.** Під час тестування staging
      тимчасово перемикають на тунель (закоментований прод-тег + тег тунелю, див.
      [env.md](env.md#тест-на-живому-webflow-сайті)); поки тунель активний, відвідувачі
      виконують код з машини розробника. Повернути прод-теги й перепублікувати.
- [ ] **Сторонні скрипти з CDN — фіксована версія + SRI.** `swiper@8` (сторінка товару, головна)
      і `@finsweet/attributes@2` (головна) підключені з jsdelivr з плаваючою версією, без
      `integrity`. Закріпити точні версії, додати `integrity` і `crossorigin="anonymous"`
      (security, 2026-12-10, низько)
- [ ] **Валідувати адресу оплати на фронті.** `window.location.href = data.payUrl` і
      `form.action = data.wfp.actionUrl` — без перевірки; `window.RAE_CHECKOUT_ENDPOINT`
      можна підмінити DOM clobbering (`id="RAE_CHECKOUT_ENDPOINT"`). Переходити лише на
      `https://secure.wayforpay.com`, override приймати лише як рядок (security, 2026-12-10,
      низько; frontend)

## 5. Захист checkout (після блокера з цінами)

1. [ ] **Rate limiting** для `checkout` (напр. ≤10 запитів/хв з IP) проти масового створення
   рахунків WFP і записів у Blobs. Так само для `wfp-return`: один валідний `?r=…` дає необмежені
   запити CHECK_STATUS до WFP (security, 2026-12-18, низько). Перевірити, чи доступний вбудований rate limiting Netlify
   для Lambda-формату функцій на поточному тарифі.
2. [ ] *(Опційно)* Turnstile / reCAPTCHA на кнопці оформлення, лише якщо в логах з'явиться спам.
3. [ ] **Обмежити вміст `productName` на сервері** (довжина ≤ 255, білий список символів, без
   `<>`, `:/`, переводів рядків; кількість позицій ≤ 20). Зараз прямим POST на `checkout`
   можна вписати довільний текст (напр. фішингове посилання), оплатити копійки й ввести email
   жертви — Brevo надішле справжній лист Rae з цим текстом. Повністю закривається серверною
   перевіркою цін (розділ 0), якщо `productName` збирає сервер. Окремо перевірити, що шаблон
   Brevo виводить `products` з екрануванням (security, 2026-12-10, середньо; backend)
4. [ ] **Сувора валідація чисел і розміру payload на сервері.** `Number()` у `validate-wfp.js`
   приймає `"0x10"`, `"1e2"`, `true`, масиви; кількість позицій і `orderDate` не обмежені,
   а запис у Blobs створюється до звернення до WFP. Регулярки для count/price/amount,
   канонічний запис після валідації, ліміт позицій, вікно для `orderDate` (security,
   2026-12-10, низько; backend)

## 6. UX

- [ ] `returnUrl` — сторінка «дякуємо» після оплати. Перехідник `wfp-return` зроблено
      (2026-12-15, [wayforpay.md](wayforpay.md#повернення-покупця-returnurl--wfp-return)). Лишилось:
      - [x] сторінка «Дякуємо» створена у Webflow (`/thank-you`, pageId `6b2514a99296a54884dd1c54`, noindex, поза sitemap; опублікована на `webflow.io` 2026-12-18)
      - [ ] **прод-домен:** `www.raebytovstyi.com` опублікований, на ньому відкривається `/thank-you`, а
            `raebytovstyi.com` без www переадресовує на www. Кошик і «Дякуємо» мають бути на одному
            origin, інакше кошик не очиститься і `purchase` не спрацює. Станом на 2026-12-18
            `www.raebytovstyi.com` віддає 404, тож live-мерчанта до публікації не вмикати
      - [x] корінь адреси повернення — за режимом (`utils/site-origin.js`): live → `www.raebytovstyi.com`,
            тестовий мерчант / тунель → staging
      - [x] **реальний POST від WFP звірено** (sandbox, 2026-12-18, `RAE_88056651`): придатних полів транзакції
            в тілі немає, покупець бачив «Дякуємо» без номера. Тепер номер підписано в `returnUrl` (`?r=…`), а
            статус `wfp-return` бере через CHECK_STATUS
            ([wayforpay.md](wayforpay.md#повернення-покупця-returnurl--wfp-return))
      - [ ] **після деплою — одна sandbox-оплата**, у лозі `[wfp-return]` перевірити:
            `tokenState: valid` (якщо `missing`/`malformed` — WFP не зберігає query в `returnUrl`, і номер треба
            перенести в шлях), `statusSource: check-status` і `outcome: approved`; кошик очищено.
            За `request` (`contentType`, `bodyShape`, `bodyKeys`) встановити формат POST, після цього
            діагностику (`utils/wfp-return-diagnostics.js`) прибрати або звузити. Увага: sandbox сам робить
            рефанд — повторне відкриття посилання після нього веде на головну, це не помилка
      - [ ] у sandbox перевірити невдалу оплату (→ головна)
      - [ ] **Netlify дописує `?r=…` до адреси редіректу, якщо в ній немає власного query** (перевірено наживо 2026-12-18):
            токен видно в URL головної (відмова) та «Дякуємо» без статусу. Approved/pending не зачеплено. Наслідок
            низький: токен дає лише статус одного замовлення. Виправити після тестової оплати, коли буде ясно, чи зберігає
            WFP query: перенести номер у шлях `/wfp-return/<r>` або прибирати `r` на фронті
      - [ ] після переходу на live — чи дозволено мерчанту CHECK_STATUS (інакше `checkStatus.error: wfp-error`
            або `invalid-signature`, і покупці бачать «Дякуємо» без номера)
      - [ ] у кабінеті WFP «Выключить отправку POST на returnUrl» можна не чіпати: GET тепер теж дає статус
- [x] Очищення кошика після успішної оплати (на сторінці «Дякуємо», `initThankYouPage` в `public/app.js`):
      лише `status=approved` + валідний `RAE_########`, один раз на покупку (мітка в `sessionStorage.rae_last_return`);
      pending/unknown і перезавантаження кошик не чіпають
- [ ] **Підроблене посилання на «Дякуємо»** (security 2026-12-18, низько). Чуже
      `/thank-you?order=RAE_12345678&status=approved` очищає кошик того, хто його відкрив, і показує
      «Оплату отримано»; гроші, замовлення й `purchase` не зачеплені. Виправлення: у `submitOrder` перед переходом
      писати номер у `localStorage.rae_checkout_orders` (останні ~5, TTL 3 дні) і чистити кошик лише за збігу.
      Не звіряти з `rae_pending_purchase`: без згоди на cookie його немає. Екран «Дякуємо» — не доказ оплати
- [x] **Відмова в оплаті:** на неї поки не реагуємо (рішення користувача, 2026-12-18): `wfp-return` веде
      на головну без повідомлень, кошик не очищається
- [x] «Назад» зі сторінки WFP розблоковує кнопку оформлення (`pageshow`, bfcache)
- [ ] **Кнопка видалення позиції в кошику.** Шаблон позиції в `renderCart` (`public/app.js`) не
      виводить `.remove-btn`, хоча обробник (`closest(".remove-btn")`) і контракт у
      [dom-hooks.md](dom-hooks.md) її чекають. У харнесі `test/local-preview.html` позицію не
      видалити: «−» зупиняється на 1. Спершу звірити з розміткою Webflow — можливо, кнопка там
      є в іншому місці; далі додати в шаблон або оновити контракт
- [x] **`renderCart` падає на пошкодженому кошику.** Закрито: `normalizeCartItems` у `getCartWithExpiry` (2026-12-10). Позиція `null` у `localStorage` дає
      `TypeError` на `item.price` (`public/app.js`, цикл `cart.forEach` у `renderCart`).
      Відфільтровувати невалідні позиції при читанні кошика (`getCartWithExpiry`) з тестом

- [ ] **Подвійний тап по перемикачу кошика запускає оплату.** На ≤991px у відкритому кошику
      `.checkout-button` («ОФОРМИТИ ПОКУПКУ») опиняється рівно під перемикачем у хедері; другий
      тап (~150 мс) відправляє checkout і веде на WFP. Було й до змін 2026-12-11. Варіант:
      поширити захист 400 мс (`isCartJustOpened`) на `.checkout-button` або змінити розкладку
      Також: тап за ~4px під смугою (верхній лівий кут першої картки) Chrome через
      touch-adjustment віддає `.checkout-button` і запускає checkout (tester, 2026-12-11)
- [ ] **Довгий список кошика не прокручується (≤991px).** `.cart-wrap` — `position: fixed`,
      `.cart-wrap`/`.order-summary` з `overflow: visible`; при ~6+ позиціях нижні недосяжні.
      Правка стилів у Webflow: напр. `.cart-wrap { overflow-y: auto; max-height: 100dvh }` і
      обмежити `.order-summary` її висотою

- [ ] **Дубль id хрестика на сторінці товару.** На `/products/*` хрестик має
      `id="cart-global-btn-close"` (той самий компонент, що й у глобальному кошику) — невалідний
      дубль id / плутанина для скрінрідерів і `getElementById`. Перейменувати id у Webflow
      (tester, 2026-12-11)
- [ ] `submitOrder` пише в консоль відповідь сервера й `payUrl` — прибрати перед продом
      (security, 2026-12-11; персональних даних там немає)

## 7. Перевірка після деплою

0. [ ] `public/app.js` і `public/app.css` деплояться **одним деплоєм**: новий `app.js` ставить
   `.cart-bottom.is-empty`, який ховає/перетворює шапку лише в новому `app.css` (зі старим CSS
   порожній кошик показує смугу «(0) $0 ОФОРМИТИ ПОКУПКУ»). Після деплою — перевірити без кешу

1. [ ] Netlify → Functions → `cleanup-orders` має позначку **Scheduled** (розклад `@daily`
   підхопився і доступний на плані сайту).
2. [ ] Netlify Production: `WFP_SERVICE_URL`, `CORS_ALLOWED_ORIGIN` з усіма доменами, три
   WFP-змінні (`WFP_MERCHANT_ACCOUNT`, `WFP_MERCHANT_DOMAIN`, `WFP_SECRET_KEY`), `WFP_TEST_MODE`
   не `true`. У логах checkout немає `sandbox defaults in use` і `Missing WFP env vars`.
3. [ ] Deploy Previews: `WFP_TEST_MODE=true`.
4. [ ] Реальна оплата на мінімальну суму з живого сайту, на власний email.
5. [ ] Netlify → Functions → `wfp-callback`: є `Brevo order confirmation email sent`, немає
   `signature mismatch`.
6. [ ] Лист прийшов: номер `RAE_…`, товари з конфігураціями, сума й валюта, отримувач коректні.
   Brevo → Transactional → Logs: `Delivered`. Сторінка WFP показувала назви з матеріалом,
   кольором і розміром.
7. [ ] Повторний колбек (кабінет WFP → повторити сповіщення, якщо є) дає
   `order already processed`, другого листа немає.
8. [ ] Неуспішна оплата (відхилена картка) дає `WFP payment failed`, листа немає.
9. [ ] CORS: оплата ініціюється з кожного домену з `CORS_ALLOWED_ORIGIN`.
10. [ ] Наступного дня в логах `cleanup-orders` є `deleted N expired order records`.

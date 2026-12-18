# Brevo і Netlify Blobs

## Вимикач листа: `ORDER_EMAIL_ENABLED`

**Зараз лист вимкнено** (рішення користувача, 2026-12-18): Brevo якийсь час не використовуємо. Код,
шаблон параметрів і захист від дублів готові. Поки вимикач не `true`, колбек перевіряє підпис, пише в
лог `WFP payment approved, order email is disabled` і відповідає WFP; Brevo і Blobs не чіпає.
Значення `BREVO_*` самі по собі нічого не вмикають.

**Увімкнути** (Netlify → сайт `rae-shop` → Environment variables, **лише контекст Production**, не All
contexts і не Deploy Previews):
0. Переконатися, що прод уже на живому мерчанті: `WFP_TEST_MODE` не `true`, live-змінні WFP задано.
   Секрет sandbox публічний, тож із ним підроблений колбек надіслав би справжній лист Rae на чужу адресу
   ([prod-checklist.md](prod-checklist.md), «Повторний аудит security»). Код цього не перевіряє.
1. Один раз підготувати акаунт Brevo ([нижче](#налаштування-акаунту-brevo)) і задати `BREVO_API_KEY`,
   `BREVO_ORDER_CONFIRMATION_TEMPLATE_ID`, за потреби `BREVO_SENDER_EMAIL` / `BREVO_SENDER_NAME`.
2. `ORDER_EMAIL_ENABLED` = `true`.
3. Deploys → Trigger deploy: нові значення діють лише після деплою.

**Вимкнути:** `ORDER_EMAIL_ENABLED` = `false` (або видалити) і новий деплой. Ключі можна лишити.

Ще про ввімкнення:
- спершу дописати Brevo в політику конфіденційності ([analytics.md](analytics.md));
- за оплаченими раніше замовленнями листи автоматично не підуть. Виняток: якщо WFP повторить колбек, поки
  запис `pending` ще в сховищі (близько 7 днів), піде один лист.

## Лист-підтвердження (Brevo)

Реалізація: `netlify/functions/utils/brevo.js`. Звичайний `fetch`, без SDK. Акаунт Brevo —
окремий, клієнта Rae.

- `POST https://api.brevo.com/v3/smtp/email`, заголовок `api-key: $BREVO_API_KEY`
- Тіло: `{ to: [{ email, name }], templateId: Number(BREVO_ORDER_CONFIRMATION_TEMPLATE_ID), params, sender? }`
- `sender` береться з `BREVO_SENDER_EMAIL` / `BREVO_SENDER_NAME`. Якщо email не задано, Brevo
  використовує відправника з шаблону.
- Немає `BREVO_API_KEY` / template ID / email отримувача або не-2xx відповідь → `throw`.
  `wfp-callback.js` ловить помилку, пише `Brevo order confirmation email failed` і все одно
  повертає ACK. Усе це — лише при `ORDER_EMAIL_ENABLED=true`.

### Параметри шаблону

У шаблоні Brevo звертатися як `{{ params.orderNumber }}` тощо. Імена мають точно збігатися.

| Param | Джерело | Приклад |
|---|---|---|
| `orderNumber` | `orderReference` | `RAE_48213977` |
| `orderDate` | `createdDate` з колбеку (unix-секунди) → `uk-UA` | `27.11.2026` |
| `recipientName` | `clientFirstName` + `clientLastName` з колбеку | `Іван Петренко` |
| `phone` | `phone`, інакше `clientPhone` | `380671234567` |
| `products` | товари з Blobs → рядок `назва ×к-сть — ціна` через `, ` | `Table, Oak, Black, 75x60 CM ×1 — 450.00` |
| `total` | `amount` + `currency` з колбеку (перевірені підписом) | `450.00 UAH` |

- `products` і `total` — готові рядки, шаблону не треба вміти робити цикли.
- Назви вже містять конфігурацію (`composeProductName`), тож коми є і всередині позиції.
- `deliveryAddress` зараз **не передається**. Чи додавати його (і чи брати ім'я/телефон з
  `deliveryName` / `deliveryPhone`), вирішується після звірки полів колбеку apiVersion 2 —
  див. [wayforpay.md](wayforpay.md#apiversion-2) і [prod-checklist.md](prod-checklist.md).
- Блоків наявності / передзамовлення в шаблоні немає: статус наявності ніде не відстежується.

### Налаштування акаунту Brevo

1. **Відправник і домен**: Senders & IP → додати відправника, автентифікувати домен (DKIM/DMARC),
   інакше листи йдуть у спам.
2. **Шаблон «Order confirmation»**: Campaigns → Templates (transactional) → створити, вставити
   `{{ params.* }}` з таблиці вище, активувати, записати числовий ID у
   `BREVO_ORDER_CONFIRMATION_TEMPLATE_ID`.
   - Якщо шаблон зроблено в Drag & Drop редакторі, **правити тільки там**. Оновлення
     `htmlContent` через API відбирає доступ до D&D-редактора.
3. **API-ключ**: Account → SMTP & API → API Keys → новий ключ → `BREVO_API_KEY`.
4. **Вимкнути блокування невідомих IP** (Security → Authorised IPs). Netlify Functions працюють
   з динамічних IP, і з увімкненим блокуванням Brevo відповідає `401`.
5. Перевірити: тестовий лист із шаблону доходить.

> Локальні тести з реальним email у колбеку шлють **справжні** листи. Вказувати свою адресу.

## Netlify Blobs: сховище замовлень

Реалізація: `netlify/functions/utils/order-store.js`. Пакет `@netlify/blobs` (dependency),
store `orders`, ключ = `orderReference`.

Навіщо:
1. **Товари для листа.** Беремо їх із запису checkout, а не з колбеку: так це рівно ті назви
   (з конфігураціями), що пішли в підпис.
2. **Ідемпотентність.** WFP може повторити колбек. Без позначки покупець отримав би кілька
   однакових листів.

### Життєвий цикл запису

```
checkout.js          saveOrderWithUniqueReference (onlyIfNew, до 5 номерів)
                     → { status: "pending", productName[], productCount[], productPrice[],
                         amount, currency, createdAt }   metadata: { createdAt }
wfp-callback.js      лист вимкнено → запис не читається, лишається pending до прибирання
                     лист увімкнено → getOrder (+1 повтор через 2 с)
  Approved, pending, amount/currency = запису
                    → лист Brevo → markEmailSent → { status: "sent", sentAt }   (товари стираються)
  Approved, sent    → "order already processed, skipping email"
  Approved, запису pending немає / сума чи валюта інші → лист не шлеться (warn)
  інші статуси      → запис не змінюється
cleanup-orders.js    @daily (netlify.toml): видалити все, де metadata.createdAt старше 7 днів
                     або відсутнє
```

- `markEmailSent` ставиться **після** успішного листа. Якщо Brevo впав, запис лишається
  `pending`, і ретрай WFP (якщо буде) спробує ще раз.
- Немає email у колбеку → лист не шлеться, позначка не ставиться.
- Записи `sent` теж видаляються через 7 днів. Повторний колбек WFP пізніше малоймовірний.
- `metadata.createdAt` дозволяє `cleanup-orders` не читати весь запис (`getMetadata`).

### Обмеження та підводні камені

- **Lambda-формат функцій** (`export async function handler(event)`): контекст Blobs береться з
  `connectLambda(event)` перед `getStore`. Без цього `getStore` у проді падає.
- **Тільки eventual consistency.** `connectLambda` не передає `uncachedEdgeURL`, тому
  `consistency: "strong"` падає з `BlobsConsistencyError`. Звідси повтор `getOrder` через 2 с.
- **Гонка двох одночасних колбеків.** Якщо WFP надішле два колбеки майже одночасно, обидва можуть
  прочитати `pending` і надіслати два листи. На практиці повтори WFP рознесені в часі. Строгий
  захист: перед листом атомарно створити ключ `email-lock/<orderReference>` з `onlyIfNew: true`
  і слати лист, лише якщо `modified === true`.
- **Без env-змінних.** На Netlify Blobs працює автоматично. `netlify dev` використовує локальне
  сховище (`.netlify/blobs-serve/`), окреме від продового.
- Збій сховища ніде не блокує ні оплату, ні ACK. Але **лист без запису `pending` не йде**
  (захист від підроблених колбеків, див. [wayforpay.md](wayforpay.md#захист-від-оракула-підпису)):
  якщо checkout не записав замовлення або колбек не зміг його прочитати — листа не буде, лише warn.

### Ручна перевірка «лист рівно один раз»

`scripts/replay-callback.js` бере замовлення з локального сховища `netlify dev`, збирає
Approved-колбек із валідним sandbox-підписом і шле його на
`http://localhost:8888/.netlify/functions/wfp-callback` двічі з паузою.

```bash
# запущено npm run dev, у .env WFP_TEST_MODE=true, ORDER_EMAIL_ENABLED=true і робочі BREVO_*, перед цим був checkout
node scripts/replay-callback.js --email you@example.com [--order RAE_12345678] [--pause 60]
```

Очікування: перший колбек — `Brevo order confirmation email sent`, другий —
`order already processed, skipping email`. Без робочих `BREVO_*` лист падає, `sent` не ставиться,
і другий колбек знову пробує відправити — це не баг.

## Логи (Netlify → Functions)

| Ситуація | Лог |
|---|---|
| Live без WFP-змінних | checkout: error `Missing WFP env vars (live mode): ...` |
| Тест-режим на sandbox-дефолтах | checkout: warn `WayForPay sandbox defaults in use` |
| Немає `WFP_SERVICE_URL` (тест-режим) | checkout: warn `WFP_SERVICE_URL is not set` |
| Збіг номера замовлення | warn `Order reference collision, generating a new one` |
| Сховище недоступне в checkout | error `Order store write failed (checkout), continuing without it` |
| Невалідний підпис або формат полів | warn `WFP callback signature mismatch` (`orderReference`, `transactionStatus` обрізані до 64, `signaturePresent`, `invalidFields`; підписів у лозі немає) |
| Оплачено, лист вимкнено | `WFP payment approved, order email is disabled` |
| Лист надіслано | `Brevo order confirmation email sent` + `messageId` |
| Повторний колбек | `order already processed, skipping email` |
| Немає email у колбеку | warn `no customer email in payload, skipping Brevo confirmation` |
| Запису `pending` у Blobs немає | warn `no pending order in store, skipping email` |
| Сума/валюта колбеку ≠ запису | warn `amount/currency differ from stored order, skipping email` |
| WFP відмовив у checkout | error `[checkout] WayForPay rejected offline request` → 502 |
| Неуспішна оплата | warn `WFP payment failed` (+ `reasonCode`, `reason`) |
| Повернення | warn `WFP payment refunded/voided` |
| Помилка Brevo / сховища в колбеку | error `Brevo order confirmation email failed` / `Order store read failed` / `Order store write failed (email sent marker)` |
| Щоденне прибирання | `cleanup-orders: deleted N expired order records` |

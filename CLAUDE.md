# Rae Shop — Cart & Checkout

## Опис проєкту

Кастомний JS-код кошика та checkout-логіки для сайту **Rae** (столики) на **Webflow**.
Скрипт підключається у Webflow через custom code (`<script src="https://rae-shop.netlify.app/app.js">`)
і не є SPA/React — це незалежний проєкт від глобального JS-стеку.

Функціонал:
- Кошик у `localStorage` (TTL 3 дні): додавання, +/-, видалення, рендер, дві модалки
- Оплата через **WayForPay** (Purchase, offline-режим, підпис лише на бекенді)
- Лист-підтвердження через **Brevo Transactional Email API** рівно один раз
  (Netlify Blobs як сховище замовлень)

**Ключова відмінність Rae:** товар має конфігурації — колір, матеріал, висота, радіус.
Вони вибираються радіо-інпутами, зберігаються в позиції кошика і **вшиваються одним рядком у
`productName`** (`composeProductName` у `public/app.js`) — цей рядок іде в підпис, Blobs і лист.

## Документація — читати перед…

| Перед тим як… | Читати |
|---|---|
| міняти checkout, підписи, колбек, CORS, фронтовий checkout | [docs/wayforpay.md](docs/wayforpay.md) |
| міняти лист, шаблон Brevo, сховище замовлень, cleanup | [docs/brevo-and-blobs.md](docs/brevo-and-blobs.md) |
| додавати/міняти env-змінні, локальний тунель, деплой | [docs/env.md](docs/env.md) |
| іти на прод, закривати відкриті пункти | [docs/prod-checklist.md](docs/prod-checklist.md) |
| міняти DOM-логіку в `app.js` або розмітку в Webflow | [docs/dom-hooks.md](docs/dom-hooks.md) |
| верстати макет з Figma у Webflow, міняти фронтову логіку | агент `frontend` (Sonnet) — [.claude/agents/frontend.md](.claude/agents/frontend.md) |
| серверні функції, платіжки, CRM та інші інтеграції | агент `backend` (Opus) — [.claude/agents/backend.md](.claude/agents/backend.md) |
| перевіряти роботу frontend | агент `tester` (Opus) — [.claude/agents/tester.md](.claude/agents/tester.md) |
| перевіряти безпеку: платежі, колбек, замовлення, дані покупців, CORS, секрети | агент `security` (Opus) — [.claude/agents/security.md](.claude/agents/security.md) |
| планувати й координувати роботу агентів, продовжувати з минулої сесії | команда `/tech-lead [задача]` — [.claude/skills/tech-lead/SKILL.md](.claude/skills/tech-lead/SKILL.md), статус — [docs/status.md](docs/status.md) |

### Цикл frontend → tester

Після кожної задачі агента `frontend` головний агент **обов'язково** запускає `tester`
(новим запуском; звіт frontend — лише як перелік заявленого, не як доказ).
Вердикт — останній рядок звіту `TESTER_VERDICT: PASS|FAIL`.

- `FAIL` → розділ «На виправлення» дослівно передати тому самому `frontend` (SendMessage),
  після його звіту знову запустити `tester` з попереднім списком пунктів.
- Не більше 3 кіл; далі — звіт користувачу з невиправленими пунктами.
- Користувачу — фінальний результат лише після `PASS`.

Цикл примусово тримають хуки з [.claude/settings.json](.claude/settings.json)
([.claude/hooks/tester-loop.mjs](.claude/hooks/tester-loop.mjs)): `SubagentStop` записує вердикт
тестера в `.claude/state/` (у `.gitignore`), `Stop` не дає завершити хід, поки FAIL не передано.

## Стек

- **Webflow-сайт**: **Rae**, site ID `6a7d7b5c91f46469dc41621b`, staging
  `https://rae-otsedesign.webflow.io` (власного домену поки немає). Доступний через Webflow MCP —
  `site_id` брати звідси, без `list_sites`
- **Макет у Figma**: https://www.figma.com/design/01asojn1ABL8Fm1w1ij8YJ/Rae?node-id=82-3
  (fileKey `01asojn1ABL8Fm1w1ij8YJ`, nodeId `82:3`)
- **Хостинг/деплой**: GitHub (`bohdantovstyi-tech/rae-shop`) → Netlify, сайт **rae-shop**
  (`https://rae-shop.netlify.app`); авто-деплой при push у `main`
- **Бекенд**: Netlify Functions (Node.js, Lambda-формат `export async function handler(event)`)
- **Платежі**: WayForPay; **Email**: Brevo (окремий акаунт клієнта Rae, `fetch` без SDK)
- **Сховище замовлень**: `@netlify/blobs` (dependency), без env-змінних
- **Мова**: vanilla JavaScript, без фреймворків і TypeScript
- **Dev**: `netlify-cli` (`npm run dev` → `netlify dev --live`), `vitest` (`npm test`)

> **Збірки немає.** `public/` публікується Netlify **як є** (`publish = "public"`), тож
> `public/app.js` — той самий файл, що завантажує браузер. У ньому **не можна** `import`/`export`
> і `process.env`. Глобальні правила користувача (React, Radix тощо) тут не діють.

## Структура репозиторію

```
rae-shop-codebase/
├── CLAUDE.md
├── docs/                     # wayforpay, brevo-and-blobs, env, prod-checklist, dom-hooks, status
├── .env.example              # перелік env-змінних (без значень)
├── netlify.toml              # publish/functions, schedule cleanup-orders, command (не видаляти)
├── scripts/
│   ├── dev.sh                # netlify dev --live
│   └── replay-callback.js    # ручна перевірка: двічі шле Approved-колбек на localhost
├── public/                   # публікується як є
│   ├── app.js                # одна IIFE: кошик + checkout; назовні лише window.RaeCartUtils
│   ├── app.css
│   └── index.html
├── test/
│   ├── app-utils.test.js     # юніт-тести чистих функцій фронту (через window.RaeCartUtils)
│   └── local-preview.html    # харнес без Webflow
└── netlify/functions/
    ├── checkout.js           # Purchase: orderReference, підпис, offline з fallback на form POST
    ├── wfp-callback.js       # колбек: перевірка підпису, ACK, лист Brevo рівно один раз
    ├── cleanup-orders.js     # scheduled @daily: видаляє записи Blobs старші за 7 днів
    └── utils/                # кожен модуль має *.test.js
        ├── wfp-config.js         # режим live/test, мерчант, секрет, sandbox-дефолти
        ├── wfp-signature.js      # базові рядки WFP, HMAC-MD5, safeEqual
        ├── validate-wfp.js       # валідація payload перед підписом
        ├── order-reference.js    # RAE_<8 цифр>
        ├── order-store.js        # Netlify Blobs: pending/sent, cleanup
        ├── parse-callback-body.js# розбір тіла колбеку всіх content-type
        ├── cors.js               # allow-list з CORS_ALLOWED_ORIGIN
        └── brevo.js              # Brevo Transactional Email API
```

## Ключові інваріанти

Деталі й обґрунтування — у `docs/`. Коротко те, що не можна зламати:

- **Фронт** (`public/app.js`): уся логіка в одній IIFE; чисті функції й константи — у
  заморожений `window.RaeCartUtils` (їх тестує `test/app-utils.test.js`), DOM-логіка — у
  `window.Webflow.push(...)`. `CHECKOUT_ENDPOINT` — константа, локально перевизначається
  `window.RAE_CHECKOUT_ENDPOINT` (лише в `test/local-preview.html`). Селектори — контракт
  з [docs/dom-hooks.md](docs/dom-hooks.md): зміна класу в Webflow ламає скрипт мовчки
- **Лише сервер** визначає merchant-поля, секрет, `orderReference` (`RAE_` + 8 цифр),
  `apiVersion: "2"`, `serviceUrl`/`returnUrl` (з env). Клієнтські значення мовчки ігноруються,
  без 400 (старий `app.js` у кеші)
- **Режим WFP** — лише через `utils/wfp-config.js`, спільний для checkout і callback.
  Sandbox-креденшли закомічені навмисно й діють **лише при `WFP_TEST_MODE=true`**; інакше live,
  де `WFP_MERCHANT_ACCOUNT`, `WFP_MERCHANT_DOMAIN`, `WFP_SECRET_KEY`, `WFP_SERVICE_URL`
  обов'язкові (бракує → 500 `"Checkout failed"` + назва в `console.error`)
- **Колбек завжди повертає ACK.** Збої Brevo і Blobs логуються, але не блокують ні ACK, ні оплату
- **Лист рівно один раз**: запис `sent` у Blobs → пропуск; позначка ставиться після листа
- **CORS**: checkout — allow-list з `CORS_ALLOWED_ORIGIN` (порожньо = `*`), колбек — `*`
- Реальні токени (WFP live, Brevo) — **тільки** в Netlify UI; `.env` не комітити

## Розробка, тести, деплой

- `npm run dev` — статика `public/`, функції і стабільний тунель `https://<slug>--rae-shop.netlify.live`
  (потрібен для `WFP_SERVICE_URL`). Деталі й підводні камені — [docs/env.md](docs/env.md)
- `npm test` — vitest: утиліти бекенду + чисті функції фронту. DOM — у харнесі
  `test/local-preview.html` (вручну або Playwright)
- Деплой: push у `main` → Netlify (статика + функції). **Не видаляти `command` з `netlify.toml`**
- Перед продом — [docs/prod-checklist.md](docs/prod-checklist.md)

## Конвенції коду/гіту

- Commit-повідомлення: `type: короткий опис` (`feat:`, `fix:`, `refactor:`, `chore:`)
- При коміті — сам аналізувати зміни й пропонувати повідомлення
- Завжди питати підтвердження перед `git push`; ніколи не пушити напряму в `main`
- Питати перед додаванням нових npm-пакетів
- Коментарі в коді — українською, назви змінних — англійські
- Мова спілкування — **завжди українська**: звіти, пояснення, питання, інструкції.
  Коментарі в коді й повідомлення комітів (`type: опис`) — теж українською

## Відкриті питання

Повний список — [docs/prod-checklist.md](docs/prod-checklist.md). Головне:

- [ ] **Серверна перевірка цін** — блокер проду з реальними платежами
- [ ] Звірка полів колбеку apiVersion 2 (адреса доставки в листі — після неї)
- [ ] Brevo-доступи й шаблон «Order confirmation»
- [ ] Валюта (`USD` не підтверджено) і фінальний домен Webflow для `WFP_MERCHANT_DOMAIN` /
  `CORS_ALLOWED_ORIGIN` (зараз у коді `https://rae-otsedesign.webflow.io`)

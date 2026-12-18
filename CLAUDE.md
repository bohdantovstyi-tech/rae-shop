# Rae Shop — Cart & Checkout

Custom cart + checkout JS for the **Rae** (tables) **Webflow** site, loaded via
`<script src="https://rae-shop.netlify.app/app.js">`. Not React/SPA — the user's global stack
rules (React, Radix, CSS modules, etc.) do **not** apply here.

- Cart in `localStorage` (TTL 3 days); payment via **WayForPay** (Purchase, offline mode,
  signed server-side only); confirmation email via **Brevo** exactly once (orders in Netlify Blobs),
  **off** unless `ORDER_EMAIL_ENABLED=true`.
- Products have configs (color, material, height, radius) baked into one `productName` string by
  `composeProductName` (`public/app.js`); that string goes into the signature, Blobs and email.

## Language

Always communicate with the user in **Ukrainian** (reports, questions, explanations). Code
comments and commit messages in Ukrainian too; identifiers in English.

## Read before…

| Before… | Read / use |
|---|---|
| checkout, signatures, callback, CORS | [docs/wayforpay.md](docs/wayforpay.md) |
| email, Brevo template, order storage, cleanup | [docs/brevo-and-blobs.md](docs/brevo-and-blobs.md) |
| env vars, local tunnel, deploy | [docs/env.md](docs/env.md) |
| going to prod, open items (incl. **price-check blocker**) | [docs/prod-checklist.md](docs/prod-checklist.md) |
| DOM logic in `app.js` or Webflow markup | [docs/dom-hooks.md](docs/dom-hooks.md) — selector contract |
| analytics (Clarity, GA4, Meta Pixel), cookie banner, activation | [docs/analytics.md](docs/analytics.md) |
| Figma → Webflow, frontend logic | agent `frontend` |
| functions, payments, integrations | agent `backend` |
| verifying frontend work | agent `tester` |
| security review (payments, orders, PII, CORS, secrets) | agent `security` |
| planning / coordinating agents, resuming work | `/tech-lead`, state in [docs/status.md](docs/status.md) |

**frontend → tester loop (mandatory):** after every `frontend` task, start a fresh `tester`
(frontend's report is a claim, not proof). Verdict = last line `TESTER_VERDICT: PASS|FAIL`.
FAIL → pass the «На виправлення» section verbatim to the same `frontend` via SendMessage, then
re-run `tester` with the previous item list. Max 3 rounds, then report open items to the user.
Show the user the final result only after PASS. Enforced by hooks in `.claude/settings.json`
(`.claude/hooks/tester-loop.mjs`, state in gitignored `.claude/state/`).

**Tester depth (set in the brief):** `tester` runs on Sonnet. **Light** — CSS/markup-only
changes (`app.css`, layout from Figma, no logic): screenshots vs design on 2–3 widths
(375 + one desktop/tablet vs HEAD) and a short regression of the touched elements. **Full** —
any change to logic in `app.js`, checkout, cart data/localStorage, escaping: all widths, edge
cases, full regression. Mixed task → full. To save tokens: pass known Figma node ids (no
`get_metadata` over the page), point to reusable Playwright scripts in the scratchpad, say
when Webflow MCP is not needed; batch small related frontend tasks into one frontend → tester
cycle.

## Stack

- Webflow site **Rae**: `site_id` `6a7d7b5c91f46469dc41621b`, staging
  `https://rae-otsedesign.webflow.io` — use this id, don't call `list_sites`.
- Figma: fileKey `01asojn1ABL8Fm1w1ij8YJ`, nodeId `82:3`.
- GitHub `bohdantovstyi-tech/rae-shop` → Netlify site `rae-shop`; auto-deploy on push to `main`.
- Netlify Functions (Node ESM, `export async function handler(event)`), `@netlify/blobs`,
  Brevo via plain `fetch` (no SDK). Vanilla JS, no TypeScript.
- **No build step**: `public/` is published as-is, so `public/app.js` is what the browser
  loads — no `import`/`export`, no `process.env`.

Key files: `public/app.js` (single IIFE), `public/analytics.js` (separate IIFE, off by default),
`test/{app,analytics}-utils.test.js`, `test/local-preview.html`, `test/analytics-preview.html`
(harnesses without Webflow), `netlify/functions/{checkout,wfp-callback,wfp-return,cleanup-orders}.js`,
`netlify/functions/utils/*` (each module has a `*.test.js`), `scripts/replay-callback.js`.

## Invariants

- **Frontend**: all logic in one IIFE; pure functions/constants in frozen
  `window.RaeCartUtils` (tested); DOM code in `window.Webflow.push(...)`.
  `CHECKOUT_ENDPOINT` is a constant, overridden by `window.RAE_CHECKOUT_ENDPOINT` only in
  `test/local-preview.html`. Renaming a Webflow class silently breaks the script — keep
  `docs/dom-hooks.md` in sync.
- **Server-only fields**: merchant fields, secret, `orderReference` (`RAE_` + 8 digits),
  `apiVersion: "2"`, `serviceUrl`/`returnUrl` (from env). Client values are silently ignored,
  never 400 (cached old `app.js`).
- **WFP mode** only via `utils/wfp-config.js` (shared by checkout and callback). Committed
  sandbox creds apply **only** with `WFP_TEST_MODE=true`; otherwise live, where
  `WFP_MERCHANT_ACCOUNT`, `WFP_MERCHANT_DOMAIN`, `WFP_SECRET_KEY`, `WFP_SERVICE_URL` are required
  (missing → 500 `"Checkout failed"` + name in `console.error`).
- **Callback always ACKs**; Brevo/Blobs failures are logged, never block ACK or payment.
- **Email exactly once**: `sent` record in Blobs → skip; mark only after the email is sent.
- **CORS**: checkout allow-list from `CORS_ALLOWED_ORIGIN` (empty = `*`); callback `*`.
- Real tokens (WFP live, Brevo) **only** in Netlify UI; never commit `.env`.
- Never remove `command` from `netlify.toml`.

## Dev

- `npm run dev` — `netlify dev --live`: static, functions, stable tunnel
  `https://<slug>--rae-shop.netlify.live` (needed for `WFP_SERVICE_URL`); see `docs/env.md`.
- `npm test` — vitest (backend utils + frontend pure functions). DOM — via the harness
  (manually or Playwright).

## Git

- Commits: `type: опис` (`feat:`/`fix:`/`refactor:`/`chore:`), in Ukrainian; analyze changes and
  propose the message yourself.
- Always ask before `git push`; never push to `main`. Ask before adding npm packages.

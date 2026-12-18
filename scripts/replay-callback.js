#!/usr/bin/env node
// scripts/replay-callback.js
// Ручна перевірка "лист рівно один раз". Не входить у бандл: Netlify публікує лише public/,
// а функції бере з netlify/functions/.
//
// Що робить:
// 1) бере реальне замовлення з локального сховища Blobs, яке веде `netlify dev`
//    (.netlify/blobs-serve/entries/<siteID>/site:orders/<orderReference>);
// 2) збирає тіло колбеку WFP зі статусом Approved і валідним підписом на WFP_TEST_SECRET_KEY;
// 3) шле його на http://localhost:8888/.netlify/functions/wfp-callback двічі з паузою 60 с.
//
// Очікування: перший колбек — "Brevo order confirmation email sent", другий —
// "order already processed, skipping email". Лист приходить один.
//
// Передумови: запущено `npm run dev`, у .env WFP_TEST_MODE=true, ORDER_EMAIL_ENABLED=true (без нього
// листа немає взагалі) і робочі BREVO_* (без них
// лист падає, позначка sent не ставиться, і другий колбек знову спробує надіслати лист),
// перед цим зроблено хоча б один checkout (щоб у сховищі був запис).
//
// Запуск:
//   node scripts/replay-callback.js --email you@example.com [--order RAE_12345678] [--pause 60]
// Без --order береться найсвіжіший запис зі статусом pending.
// Лист іде на справжню адресу — вказувати свою.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCallbackBaseString, hmacMd5Hex } from "../netlify/functions/utils/wfp-signature.js";
import { WFP_SANDBOX } from "../netlify/functions/utils/wfp-config.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CALLBACK_URL = "http://localhost:8888/.netlify/functions/wfp-callback";
const STORE_DIR_NAME = "site:orders";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];
  }
  return args;
}

function loadEnv() {
  const envPath = path.join(projectRoot, ".env");
  if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
}

// Каталоги store "orders" для всіх siteID у локальному сховищі netlify dev
function findOrderStoreDirs() {
  const entriesDir = path.join(projectRoot, ".netlify", "blobs-serve", "entries");
  if (!fs.existsSync(entriesDir)) return [];
  return fs
    .readdirSync(entriesDir)
    .map((siteId) => path.join(entriesDir, siteId, STORE_DIR_NAME))
    .filter((dir) => fs.existsSync(dir));
}

function readOrder(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

// --order задано → саме цей запис; інакше найсвіжіший pending
function pickOrder(orderReference) {
  const candidates = findOrderStoreDirs().flatMap((dir) =>
    fs.readdirSync(dir).filter((name) => !name.startsWith(".")).map((name) => ({
      orderReference: name,
      filePath: path.join(dir, name),
    }))
  );

  if (orderReference) {
    const match = candidates.find((c) => c.orderReference === orderReference);
    return match ? { ...match, record: readOrder(match.filePath) } : null;
  }

  return candidates
    .map((c) => ({ ...c, record: readOrder(c.filePath) }))
    .filter((c) => c.record?.status === "pending")
    .sort((a, b) => (b.record.createdAt || 0) - (a.record.createdAt || 0))[0] || null;
}

function buildApprovedCallback({ orderReference, record, email, secret }) {
  const now = Math.floor(Date.now() / 1000);
  const data = {
    merchantAccount: process.env.WFP_MERCHANT_ACCOUNT || WFP_SANDBOX.merchantAccount,
    orderReference,
    amount: record.amount,
    currency: record.currency,
    authCode: "123456",
    email,
    phone: "380000000000",
    createdDate: now,
    processingDate: now,
    cardPan: "41****1111",
    cardType: "Visa",
    issuerBankCountry: "Ukraine",
    issuerBankName: "Test Bank",
    transactionStatus: "Approved",
    reason: "Ok",
    reasonCode: 1100,
    fee: 0,
    paymentSystem: "card",
    // Як у WFP: товари є й у колбеку — у листі їх має перебити запис із Blobs
    productName: record.productName,
    productCount: record.productCount,
    productPrice: record.productPrice,
  };
  data.merchantSignature = hmacMd5Hex(buildCallbackBaseString(data), secret);
  return data;
}

async function sendCallback(body, attempt) {
  const response = await fetch(CALLBACK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  console.log(`[${attempt}] HTTP ${response.status}: ${text}`);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const email = args.email || process.env.REPLAY_EMAIL;
  const pauseSeconds = Number(args.pause ?? 60);

  if (!email) {
    console.error("Вкажіть адресу для листа: --email you@example.com");
    process.exit(1);
  }
  if (process.env.WFP_TEST_MODE !== "true") {
    console.warn("Увага: у .env WFP_TEST_MODE не \"true\" — колбек перевірятиме live-секретом, підпис не зійдеться");
  }

  const secret = process.env.WFP_TEST_SECRET_KEY || WFP_SANDBOX.secretKey;
  if (!process.env.WFP_TEST_SECRET_KEY) {
    console.warn("WFP_TEST_SECRET_KEY порожній — підписую sandbox-ключем із wfp-config.js (як і колбек)");
  }

  const order = pickOrder(args.order);
  if (!order || !order.record) {
    console.error(
      args.order
        ? `Замовлення ${args.order} не знайдено в .netlify/blobs-serve`
        : "У локальному сховищі немає pending-замовлень. Спершу зробіть checkout через npm run dev"
    );
    process.exit(1);
  }
  console.log(`Замовлення ${order.orderReference}, статус у сховищі: ${order.record.status}`);

  const body = buildApprovedCallback({ ...order, email, secret });

  await sendCallback(body, 1);
  console.log(`Пауза ${pauseSeconds} с перед повторним колбеком...`);
  await wait(pauseSeconds * 1000);
  await sendCallback(body, 2);

  const after = readOrder(order.filePath);
  console.log(`Статус у сховищі після двох колбеків: ${after?.status ?? "<немає запису>"}`);
  console.log('Перевірте лог netlify dev: один "email sent" і "order already processed, skipping email"');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

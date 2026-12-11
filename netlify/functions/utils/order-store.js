// netlify/functions/utils/order-store.js
// Netlify Blobs, store "orders", ключ = orderReference.
// checkout.js — зберігає товари (status "pending"); wfp-callback.js — читає їх для листа
// і ставить позначку "sent" (захист від повторних листів при повторних колбеках WFP);
// cleanup-orders.js — видаляє записи, старші за 7 днів (вбудованого TTL у Blobs немає).
//
// Rae: productName уже містить конфігурацію товару (колір, матеріал, висота, радіус),
// її склеює composeProductName у public/app.js. Тож у сховищі — рівно ті назви,
// що пішли в підпис WFP, разом із конфігураціями.

import { connectLambda, getStore } from "@netlify/blobs";

const STORE_NAME = "orders";
export const ORDER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ORDER_READ_RETRY_DELAY_MS = 2000;
const ORDER_REFERENCE_ATTEMPTS = 5;

// Функції в Lambda-форматі (export handler(event)) — контекст Blobs береться з event.
// Лише eventual consistency: connectLambda не передає uncachedEdgeURL, тож
// consistency: "strong" падає з BlobsConsistencyError
function openStore(event) {
  connectLambda(event);
  return getStore(STORE_NAME);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function buildOrderRecord(wfp, now = Date.now()) {
  return {
    status: "pending",
    productName: wfp.productName.map(String),
    productCount: wfp.productCount.map(String),
    productPrice: wfp.productPrice.map(String),
    amount: String(wfp.amount),
    currency: String(wfp.currency),
    createdAt: now,
  };
}

// record -> [{ name, count, price }] для brevo.js
export function getOrderItems(record) {
  if (!record || !Array.isArray(record.productName)) return [];
  return record.productName.map((name, i) => ({
    name,
    count: record.productCount?.[i],
    price: record.productPrice?.[i],
  }));
}

export function isExpired(createdAt, now = Date.now(), ttlMs = ORDER_TTL_MS) {
  const timestamp = Number(createdAt);
  if (!timestamp) return true; // запис без дати не має лишитись назавжди
  return now - timestamp > ttlMs;
}

// onlyIfNew — існуюче замовлення з тим самим номером не перезаписується. true = створено
export async function saveOrder(event, wfp) {
  const store = openStore(event);
  const record = buildOrderRecord(wfp);
  const { modified } = await store.setJSON(String(wfp.orderReference), record, {
    onlyIfNew: true,
    metadata: { createdAt: record.createdAt },
  });
  return modified;
}

// Генерує номер і зберігає товари; номер, що вже є в сховищі (останні 7 днів) → новий номер
export async function saveOrderWithUniqueReference(event, wfp, generateReference) {
  for (let attempt = 1; attempt <= ORDER_REFERENCE_ATTEMPTS; attempt++) {
    const orderReference = generateReference();
    if (await saveOrder(event, { ...wfp, orderReference })) return orderReference;
    console.warn("Order reference collision, generating a new one", { orderReference });
  }
  throw new Error(`Could not generate a unique orderReference in ${ORDER_REFERENCE_ATTEMPTS} attempts`);
}

// Свіжий запис із checkout.js може ще не поширитись (eventual consistency) — одна повторна спроба
export async function getOrder(event, orderReference, retryDelayMs = ORDER_READ_RETRY_DELAY_MS) {
  const store = openStore(event);
  const key = String(orderReference);
  const order = await store.get(key, { type: "json" });
  if (order || !retryDelayMs) return order;

  await wait(retryDelayMs);
  return store.get(key, { type: "json" });
}

// Замінюємо запис короткою позначкою — повторний колбек не надішле лист вдруге
export async function markEmailSent(event, orderReference) {
  const store = openStore(event);
  const now = Date.now();
  await store.setJSON(String(orderReference), { status: "sent", sentAt: now }, {
    metadata: { createdAt: now },
  });
}

export async function deleteExpiredOrders(event, now = Date.now()) {
  const store = openStore(event);
  const { blobs } = await store.list();
  let deletedCount = 0;

  for (const { key } of blobs) {
    const entry = await store.getMetadata(key);
    if (entry && !isExpired(entry.metadata?.createdAt, now)) continue;
    await store.delete(key);
    deletedCount++;
  }

  return deletedCount;
}

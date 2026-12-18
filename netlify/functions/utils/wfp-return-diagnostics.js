// netlify/functions/utils/wfp-return-diagnostics.js
// Опис запиту returnUrl для логу: досить, щоб зрозуміти формат POST від WFP, але без жодного
// значення полів (персональні дані, картка, підпис, токен).

import { parseCallbackBody } from "./parse-callback-body.js";

const MAX_KEYS = 40;
const MAX_CONTENT_TYPE_LENGTH = 100;

// Назвою ключа може виявитися сам вміст: увесь JSON (form-urlencoded з JSON як ключем),
// телефон, номер картки чи хеш. Друкуємо лише те, що схоже на назву поля
const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_[\].-]{0,39}$/;
const VALUE_LIKE_PATTERN = /\d{5,}|^[0-9a-f]{32}$/i;

export function describeKeys(object) {
  const keys = object && typeof object === "object" ? Object.keys(object) : [];
  const described = keys
    .slice(0, MAX_KEYS)
    .map((key) =>
      KEY_PATTERN.test(key) && !VALUE_LIKE_PATTERN.test(key) ? key : `<non-standard key, ${key.length} chars>`
    );
  if (keys.length > MAX_KEYS) described.push(`<+${keys.length - MAX_KEYS} more>`);
  return described;
}

// Вид тіла за першими символами — на випадок, коли content-type немає або він хибний
export function describeBodyShape(event) {
  const raw = typeof event?.body === "string" ? event.body : "";
  const text = (event?.isBase64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw).trim();
  if (!text) return "empty";
  if (text.startsWith("{") || text.startsWith("[")) return "json-like";
  if (text.startsWith("--")) return "multipart-like";
  if (/^[^=&\s]+=/.test(text)) return "form-like";
  return "other";
}

export function describeReturnRequest(event) {
  const headers = event?.headers || {};
  const contentType = String(headers["content-type"] || headers["Content-Type"] || "");
  const body = typeof event?.body === "string" ? event.body : "";
  return {
    contentType: contentType.slice(0, MAX_CONTENT_TYPE_LENGTH),
    bodyLength: body.length,
    isBase64Encoded: Boolean(event?.isBase64Encoded),
    bodyShape: describeBodyShape(event),
    // Без query: парсер підставляє його замість нерозпізнаного тіла, і лог вводив би в оману
    bodyKeys: body ? describeKeys(parseCallbackBody({ ...event, queryStringParameters: {} })) : [],
    queryKeys: describeKeys(event?.queryStringParameters),
  };
}

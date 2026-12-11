// netlify/functions/utils/parse-callback-body.js
// WFP шле колбек з різними content-type: JSON, text/plain з JSON, form-urlencoded,
// інколи form-urlencoded, де весь JSON — це ключ єдиної пари. Плюс base64 від Netlify.

function tryParseObject(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

export function parseCallbackBody(event, { debug = false } = {}) {
  let raw = event.body || "";
  if (event.isBase64Encoded) {
    try {
      raw = Buffer.from(raw, "base64").toString("utf8");
    } catch (_) {}
  }

  const headers = event.headers || {};
  const contentType = (headers["content-type"] || headers["Content-Type"] || "").toLowerCase();
  const trimmed = raw.trim();

  if (debug) {
    console.log("WFP content-type:", contentType || "<none>");
  }

  // 1) JSON або text/plain з JSON
  if (contentType.includes("application/json") || contentType.includes("text/plain")) {
    const parsed = tryParseObject(trimmed);
    if (parsed) return parsed;
  }

  // 2) form-urlencoded
  if (contentType.includes("application/x-www-form-urlencoded")) {
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      const parsed = tryParseObject(trimmed);
      if (parsed) return parsed;
    }

    const params = new URLSearchParams(raw);
    const entries = [...params.entries()];

    // одна пара, ключ — це JSON
    if (entries.length === 1 && entries[0][0].trim().startsWith("{")) {
      const [jsonKey] = entries[0];
      let parsed = null;
      try {
        parsed = tryParseObject(decodeURIComponent(jsonKey));
      } catch (_) {}
      if (parsed) return parsed;
      parsed = tryParseObject(jsonKey);
      if (parsed) return parsed;
    }

    return Object.fromEntries(entries);
  }

  // 3) фолбек: JSON без content-type
  const parsed = tryParseObject(trimmed);
  if (parsed) return parsed;

  // 4) querystring
  const query = event.queryStringParameters || {};
  return Object.keys(query).length > 0 ? query : {};
}

// Для DEBUG-логів: без даних картки й без підписів (merchantSignature/signature —
// валідний HMAC для цього тіла; у логах він не потрібен для дебагу і небезпечний)
export function maskSensitiveFields(data) {
  const safe = { ...data };
  if (safe.cardPan) safe.cardPan = "<masked>";
  if (safe.authCode) safe.authCode = "<hidden>";
  if (safe.recToken) safe.recToken = "<hidden>";
  if (safe.merchantSignature) safe.merchantSignature = "<hidden>";
  if (safe.signature) safe.signature = "<hidden>";
  return safe;
}

const CACHE_TTL_MS = 24 * 60 * 60_000;
const MAX_CACHE = 512;
const cache = new Map();
const inFlight = new Map();

function senderAllowed(sender) {
  const url = String(sender?.url ?? sender?.tab?.url ?? "");
  return /^https:\/\/axiom\.trade\//.test(url);
}

function clip(value, max) {
  const text = String(value ?? "").trim();
  return text.length > max ? text.slice(0, max) : text;
}

function cacheKey(main, quoted) {
  return `${main}\u0000${quoted}`;
}

function pruneCache() {
  const now = Date.now();
  for (const [key, row] of cache) {
    if (!row || row.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}
async function googleTranslateOne(text) {
  const source = String(text ?? "").trim();
  if (!source) return "";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_500);
  try {
    const body = new URLSearchParams({ q: source });
    const response = await fetch(
      "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: body.toString(),
        signal: controller.signal
      }
    );
    if (!response.ok) throw new Error(`GOOGLE_TRANSLATE_HTTP_${response.status}`);
    const payload = await response.json();
    const translated = (Array.isArray(payload?.[0]) ? payload[0] : [])
      .map((segment) => Array.isArray(segment) ? String(segment[0] ?? "") : "")
      .join("")
      .trim();
    if (!translated) throw new Error("GOOGLE_TRANSLATE_EMPTY");
    return translated;
  } finally {
    clearTimeout(timer);
  }
}
async function translatePair(main, quoted) {
  const key = cacheKey(main, quoted);
  pruneCache();
  const cached = cache.get(key);
  if (cached?.expiresAt > Date.now()) {
    return { ok: true, cached: true, provider: "google-translate", result: cached.value };
  }
  if (inFlight.has(key)) return inFlight.get(key);

  const promise = (async () => {
    const [mainRu, quotedRu] = await Promise.all([
      googleTranslateOne(main),
      googleTranslateOne(quoted)
    ]);
    const value = { main_ru: mainRu, quoted_ru: quotedRu };
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    pruneCache();
    return { ok: true, cached: false, provider: "google-translate", result: value };
  })().catch((error) => ({
    ok: false,
    error: error?.name === "AbortError"
      ? "GOOGLE_TRANSLATE_TIMEOUT"
      : String(error?.message ?? error ?? "GOOGLE_TRANSLATE_FAILED")
  })).finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, promise);
  return promise;
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "PULSE_INLINE_TRANSLATE_TEXT") return false;

  (async () => {
    if (!senderAllowed(sender)) return { ok: false, error: "SENDER_DENIED" };

    const main = clip(message.mainText, 5_000);
    const quoted = clip(message.quotedText, 3_500);
    if (!main && !quoted) return { ok: false, error: "TEXT_REQUIRED" };

    return translatePair(main, quoted);
  })()
    .then(reply)
    .catch((error) => reply({
      ok: false,
      error: String(error?.message ?? error ?? "TRANSLATE_FAILED")
    }));

  return true;
});

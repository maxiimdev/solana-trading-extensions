(() => {
  const REQUEST = "IPV2_WALLET_QUALITY_REQUEST_V1";
  const RESULT = "IPV2_WALLET_QUALITY_RESULT_V1";
  const STATUS = "IPV2_WALLET_QUALITY_STATUS_V1";
  const CACHE_KEY = "ipv2.walletQuality.v2";
  const CACHE_VERSION = 2;
  const CACHE_TTL_MS = 2 * 60_000;
  const STALE_SHOW_TTL_MS = 24 * 60 * 60_000;
  const ERROR_TTL_MS = 15_000;
  const MAX_CACHE = 2_500;
  const MAX_CONCURRENT = 3;
  const MIN_REQUEST_GAP_MS = 250;
  const FETCH_TIMEOUT_MS = 8_000;
  const MAX_FETCH_ATTEMPTS = 3;
  const RATE_LIMIT_BACKOFF_MS = [1_000, 2_000, 4_000];
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const core = globalThis.IPV2WalletQualityCore;
  if (!core) return;

  const cache = new Map();
  const jobs = new Map();
  const failures = new Map();
  const queue = [];
  let active = 0;
  let nextRequestAt = 0;
  let rateLimitUntil = 0;
  let requestGapMs = MIN_REQUEST_GAP_MS;
  let successStreak = 0;
  let persistTimer = null;
  let statusTimer = null;

  const stats = {
    requested: 0,
    cacheFresh: 0,
    cacheStale: 0,
    cacheMiss: 0,
    coalesced: 0,
    apiRequests: 0,
    apiErrors: 0,
    retries: 0,
    rateLimits: 0,
    exact: 0,
    dropped: 0,
    maxQueue: 0,
    maxActive: 0,
    lastApiMs: null,
    lastWalletMs: null,
    lastRowsFetched: null,
    lastErrorStatus: null,
  };

  function emit(message) {
    window.postMessage(message, location.origin);
  }

  function resolveApiBase() {
    try {
      const urls = performance.getEntriesByType("resource").map((entry) => String(entry.name ?? ""));
      const hit = urls.find((url) =>
        /^https:\/\/api\d+\.axiom\.trade\/(?:portfolio-transactions-v2|portfolio|wallet-metrics)/.test(url));
      if (hit) return new URL(hit).origin;
    } catch {}
    return "https://api6.axiom.trade";
  }

  function snapshot() {
    return {
      ...stats,
      active,
      queue: queue.length,
      jobs: jobs.size,
      cache: cache.size,
      requestGapMs,
      apiBase: resolveApiBase(),
    };
  }

  function scheduleStatus() {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      emit({ type: STATUS, stats: snapshot(), atMs: Date.now() });
    }, 100);
  }

  function touchCache(wallet, value) {
    cache.delete(wallet);
    cache.set(wallet, value);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  }

  function loadCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (!raw || raw.version !== CACHE_VERSION || !Array.isArray(raw.rows)) return;
      for (const row of raw.rows) {
        const wallet = String(row?.wallet ?? "");
        if (!BASE58.test(wallet) || row?.exact !== true || !Number.isFinite(row?.atMs)) continue;
        if (Date.now() - row.atMs > STALE_SHOW_TTL_MS) continue;
        touchCache(wallet, row);
      }
    } catch {}
  }

  function persistCache() {
    persistTimer = null;
    try {
      const rows = [...cache.values()]
        .filter((row) => row?.exact === true && Date.now() - row.atMs <= STALE_SHOW_TTL_MS)
        .slice(-MAX_CACHE);
      localStorage.setItem(CACHE_KEY, JSON.stringify({ version: CACHE_VERSION, rows }));
    } catch {}
  }

  function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(persistCache, 1_000);
  }

  function emitResult(wallet, row, extra = {}) {
    emit({
      type: RESULT,
      wallet,
      score: row?.score ?? null,
      n: row?.n ?? 0,
      wins: row?.wins ?? 0,
      exact: row?.exact === true,
      atMs: row?.atMs ?? Date.now(),
      ...extra,
    });
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitForRequestSlot() {
    while (true) {
      const now = Date.now();
      const slotAt = Math.max(now, nextRequestAt, rateLimitUntil);
      nextRequestAt = slotAt + requestGapMs;
      const waitMs = Math.max(0, slotAt - now);
      if (waitMs) await sleep(waitMs);
      if (Date.now() >= rateLimitUntil) return;
    }
  }

  async function rateLimitedFetch(wallet) {
    let lastError = null;
    for (let attempt = 0; attempt < MAX_FETCH_ATTEMPTS; attempt += 1) {
      await waitForRequestSlot();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const started = performance.now();
      stats.apiRequests += 1;
      try {
        const response = await fetch(resolveApiBase() + "/portfolio-transactions-v2", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ walletAddresses: [wallet], isOtherWallet: true }),
          signal: controller.signal,
        });
        const text = await response.text();
        stats.lastApiMs = Math.round((performance.now() - started) * 10) / 10;
        if (response.ok) {
          stats.lastErrorStatus = null;
          successStreak += 1;
          if (successStreak >= 20 && requestGapMs > MIN_REQUEST_GAP_MS) {
            requestGapMs = Math.max(MIN_REQUEST_GAP_MS, requestGapMs - 25);
            successStreak = 0;
          }
          const data = JSON.parse(text);
          if (!Array.isArray(data)) throw new Error("AXIOM_TRANSACTION_SHAPE");
          return data;
        }

        stats.lastErrorStatus = response.status;
        lastError = new Error(`HTTP_${response.status}:${text.slice(0, 160)}`);
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || attempt + 1 >= MAX_FETCH_ATTEMPTS) throw lastError;

        stats.retries += 1;
        if (response.status === 429) {
          stats.rateLimits += 1;
          successStreak = 0;
          requestGapMs = Math.min(1_000, Math.max(MIN_REQUEST_GAP_MS, Math.ceil(requestGapMs * 1.5)));
          const backoff = RATE_LIMIT_BACKOFF_MS[Math.min(attempt, RATE_LIMIT_BACKOFF_MS.length - 1)];
          rateLimitUntil = Math.max(rateLimitUntil, Date.now() + backoff);
          nextRequestAt = Math.max(nextRequestAt, rateLimitUntil);
        } else {
          nextRequestAt = Math.max(nextRequestAt, Date.now() + 500 * (attempt + 1));
        }
      } catch (error) {
        lastError = error;
        if (error?.name === "AbortError" && attempt + 1 < MAX_FETCH_ATTEMPTS) {
          stats.retries += 1;
          nextRequestAt = Math.max(nextRequestAt, Date.now() + 500 * (attempt + 1));
          continue;
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new Error("AXIOM_REQUEST_FAILED");
  }

  function complete(job, score, rowsFetched) {
    const row = {
      wallet: job.wallet,
      score: score.score,
      n: score.n,
      wins: score.wins,
      exact: true,
      atMs: Date.now(),
      rowsFetched,
      elapsedMs: Math.round((performance.now() - job.startedPerf) * 10) / 10,
    };
    jobs.delete(job.wallet);
    failures.delete(job.wallet);
    stats.exact += 1;
    stats.lastWalletMs = row.elapsedMs;
    stats.lastRowsFetched = rowsFetched;
    touchCache(job.wallet, row);
    schedulePersist();
    emitResult(job.wallet, row, { cached: false, stale: false });
    scheduleStatus();
  }

  function fail(job, error) {
    jobs.delete(job.wallet);
    failures.set(job.wallet, Date.now() + ERROR_TTL_MS);
    stats.apiErrors += 1;
    emit({
      type: RESULT,
      wallet: job.wallet,
      score: null,
      n: 0,
      wins: 0,
      exact: false,
      error: String(error?.message ?? error).slice(0, 200),
      atMs: Date.now(),
    });
    scheduleStatus();
  }

  async function runJob(job) {
    active += 1;
    stats.maxActive = Math.max(stats.maxActive, active);
    scheduleStatus();
    try {
      if (!jobs.has(job.wallet)) return;
      const rows = await rateLimitedFetch(job.wallet);
      const score = core.scoreTransactionRows(rows);
      complete(job, score, rows.length);
    } catch (error) {
      if (jobs.has(job.wallet)) fail(job, error);
    } finally {
      active -= 1;
      scheduleStatus();
      pump();
    }
  }

  function pump() {
    while (active < MAX_CONCURRENT && queue.length) {
      const job = queue.shift();
      if (!jobs.has(job.wallet)) continue;
      void runJob(job);
    }
  }

  function requestWallet(rawWallet) {
    const wallet = String(rawWallet ?? "").trim();
    if (!BASE58.test(wallet)) {
      stats.dropped += 1;
      return;
    }
    stats.requested += 1;

    const now = Date.now();
    const cached = cache.get(wallet);
    if (cached?.exact === true && now - cached.atMs <= CACHE_TTL_MS) {
      stats.cacheFresh += 1;
      touchCache(wallet, cached);
      emitResult(wallet, cached, { cached: true, stale: false });
      scheduleStatus();
      return;
    }

    if (cached?.exact === true && now - cached.atMs <= STALE_SHOW_TTL_MS) {
      stats.cacheStale += 1;
      emitResult(wallet, cached, { cached: true, stale: true });
    } else {
      stats.cacheMiss += 1;
    }

    if ((failures.get(wallet) ?? 0) > now) return;
    if (jobs.has(wallet)) {
      stats.coalesced += 1;
      scheduleStatus();
      return;
    }

    const job = { wallet, startedPerf: performance.now() };
    jobs.set(wallet, job);
    queue.push(job);
    stats.maxQueue = Math.max(stats.maxQueue, queue.length);
    scheduleStatus();
    pump();
  }

  function requestMany(wallets) {
    const seen = new Set();
    for (const raw of wallets ?? []) {
      const wallet = String(raw ?? "").trim();
      if (!BASE58.test(wallet) || seen.has(wallet)) continue;
      seen.add(wallet);
      requestWallet(wallet);
      if (seen.size >= 100) break;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type !== REQUEST) return;
    requestMany(event.data.wallets);
  });

  loadCache();
  globalThis.__IPV2_WALLET_QUALITY__ = {
    request: requestWallet,
    requestMany,
    snapshot,
    clearCache() {
      cache.clear();
      failures.clear();
      try { localStorage.removeItem(CACHE_KEY); } catch {}
      scheduleStatus();
    },
  };
  scheduleStatus();
})();

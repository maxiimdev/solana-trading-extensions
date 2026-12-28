(() => {
  const REQUEST = "IPV2_INDIVIDUALITY_LOOKUP_V1";
  const RESPONSE = "IPV2_INDIVIDUALITY_RESULT_V1";
  const DEV_REQUEST = "IPV2_AXIOM_DEV_LOOKUP_V1";
  const DEV_RESPONSE = "IPV2_AXIOM_DEV_RESULT_V1";
  const PULSE_PAIR_MAP = "IPV2_AXIOM_PULSE_PAIR_MAP_V1";
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const seen = new Map();
  const MAX_SEEN = 3000;
  const currentTokens = new Map();
  const MAX_CURRENT_TOKENS = 3000;
  const devHistories = new Map();
  const MAX_DEV_HISTORIES = 1500;
  const DEV_HISTORY_TTL_MS = 60_000;
  const AXIOM_RATE_LIMIT_BACKOFF_MS = [
    Number(globalThis.__IPV2_AXIOM_BACKOFF_1_MS_FOR_TEST__ ?? 1500),
    Number(globalThis.__IPV2_AXIOM_BACKOFF_2_MS_FOR_TEST__ ?? 3000),
  ];
  const AXIOM_LAUNCH_INTERVAL_MS = Number(
    globalThis.__IPV2_AXIOM_LAUNCH_INTERVAL_MS_FOR_TEST__ ?? 0
  );
  let clientPromise = null;
  let rateLimitUntilMs = 0;
  let nextLaunchAtMs = 0;
  let launchTail = Promise.resolve();
  const debugStats = globalThis.__ipv2AxiomStats = {
    searchAttempts: 0,
    searchOk: 0,
    search429: 0,
    searchErrors: 0,
    devAttempts: 0,
    devOk: 0,
    dev429: 0,
    devErrors: 0,
  };
  const publishDebugStats = () => {
    document.documentElement.dataset.ipv2AxiomStats = JSON.stringify(debugStats);
  };
  publishDebugStats();

  const pulsePairMapPending = new Map();
  let pulsePairMapFlushTimer = null;
  const pulsePairMapStats = {
    installAttempts: 0,
    workerType: null,
    installed: false,
    matchedWorkers: 0,
    outputBatches: 0,
    tableReplace: 0,
    tableOperations: 0,
    mappings: 0,
    flushes: 0,
    errors: 0,
    replaceSample: null,
    operationSample: null,
  };
  const publishPulsePairMapStats = () => {
    try {
      if (document.documentElement) {
        document.documentElement.dataset.ipv2PairMapStats = JSON.stringify(pulsePairMapStats);
      }
    } catch {}
  };
  publishPulsePairMapStats();

  function flushPulsePairMap() {
    pulsePairMapFlushTimer = null;
    if (!pulsePairMapPending.size) return;
    const mappings = [...pulsePairMapPending.values()];
    pulsePairMapPending.clear();
    pulsePairMapStats.flushes += 1;
    publishPulsePairMapStats();
    window.postMessage({ type: PULSE_PAIR_MAP, mappings }, location.origin);
  }

  function queuePulsePairMap(pairAddress, tokenAddress, table = "") {
    const pair = String(pairAddress ?? "");
    const mint = String(tokenAddress ?? "");
    if (!BASE58.test(pair) || !BASE58.test(mint)) return;
    pulsePairMapPending.set(pair, { pairAddress: pair, tokenAddress: mint, table: String(table ?? "") });
    pulsePairMapStats.mappings += 1;
    publishPulsePairMapStats();
    if (!pulsePairMapFlushTimer) pulsePairMapFlushTimer = setTimeout(flushPulsePairMap, 0);
  }

  function inspectPulseOutput(raw) {
    const isBatch = raw?.type === "OUTPUT_BATCH" && Array.isArray(raw.messages);
    if (isBatch) pulsePairMapStats.outputBatches += 1;
    const messages = isBatch ? raw.messages : [raw];
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const table = String(message.table ?? "");
      if (message.type === "TABLE_REPLACE" && Array.isArray(message.items)) {
        pulsePairMapStats.tableReplace += 1;
        if (!pulsePairMapStats.replaceSample && message.items.length) {
          const item = message.items[0];
          const row = item?.row ?? item;
          pulsePairMapStats.replaceSample = {
            itemKeys: item && typeof item === "object" ? Object.keys(item).slice(0, 40) : [],
            rowKeys: row && typeof row === "object" ? Object.keys(row).slice(0, 60) : [],
            chain: String(item?.chain ?? row?.chain ?? ""),
            pairAddress: String(item?.pairAddress ?? row?.pairAddress ?? ""),
            tokenAddress: String(item?.tokenAddress ?? row?.tokenAddress ?? ""),
          };
          publishPulsePairMapStats();
        }
        for (const item of message.items) {
          const row = item?.row ?? item;
          const chain = String(item?.chain ?? row?.chain ?? "");
          if (chain && chain !== "sol") continue;
          queuePulsePairMap(row?.pairAddress, row?.tokenAddress, table);
        }
        continue;
      }
      if (message.type !== "TABLE_OPERATIONS" || !Array.isArray(message.operations)) continue;
      pulsePairMapStats.tableOperations += 1;
      if (!pulsePairMapStats.operationSample && message.operations.length) {
        const operation = message.operations[0];
        pulsePairMapStats.operationSample = {
          keys: operation && typeof operation === "object" ? Object.keys(operation).slice(0, 40) : [],
          type: String(operation?.type ?? ""),
          chain: String(operation?.chain ?? ""),
          pairAddress: String(operation?.pairAddress ?? operation?.item?.pairAddress ?? ""),
          itemKeys: operation?.item && typeof operation.item === "object"
            ? Object.keys(operation.item).slice(0, 60) : [],
          setKeys: operation?.set && typeof operation.set === "object"
            ? Object.keys(operation.set).slice(0, 60) : [],
        };
        publishPulsePairMapStats();
      }
      for (const operation of message.operations) {
        if (String(operation?.chain ?? "") !== "sol") continue;
        if (operation.type === "insert") {
          queuePulsePairMap(operation.item?.pairAddress, operation.item?.tokenAddress, table);
        } else if (operation.type === "patch" || operation.type === "patch-and-move") {
          if (operation.set?.tokenAddress) {
            queuePulsePairMap(operation.pairAddress, operation.set.tokenAddress, table);
          }
        }
      }
    }
  }

  function installPulseWorkerObserver() {
    pulsePairMapStats.installAttempts += 1;
    const NativeWorker = globalThis.Worker;
    pulsePairMapStats.workerType = typeof NativeWorker;
    publishPulsePairMapStats();
    if (globalThis.__ipv2PulseWorkerObserverInstalled) return true;
    if (typeof NativeWorker !== "function") return false;
    try {
      function ObservedWorker(...args) {
        const worker = new NativeWorker(...args);
        const source = String(args[0]?.href ?? args[0] ?? "");
        if (/PulseWorker/i.test(source)) {
          pulsePairMapStats.matchedWorkers += 1;
          publishPulsePairMapStats();
          worker.addEventListener("message", (event) => {
            try {
              inspectPulseOutput(event.data);
              publishPulsePairMapStats();
            } catch {
              pulsePairMapStats.errors += 1;
              publishPulsePairMapStats();
            }
          });
        }
        return worker;
      }
      ObservedWorker.prototype = NativeWorker.prototype;
      try { Object.setPrototypeOf(ObservedWorker, NativeWorker); } catch {}
      try { Object.defineProperty(ObservedWorker, "name", { value: "Worker" }); } catch {}
      globalThis.Worker = ObservedWorker;
      globalThis.__ipv2PulseWorkerObserverInstalled = true;
      pulsePairMapStats.installed = true;
      publishPulsePairMapStats();
      return true;
    } catch {
      pulsePairMapStats.errors += 1;
      publishPulsePairMapStats();
      return false;
    }
  }

  if (!installPulseWorkerObserver()) {
    queueMicrotask(installPulseWorkerObserver);
    setTimeout(installPulseWorkerObserver, 0);
    setTimeout(installPulseWorkerObserver, 25);
    setTimeout(installPulseWorkerObserver, 100);
  }

  const normalizeName = (value) => String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const tokenAddress = (row) => String(row?.tokenAddress ?? row?.mint ?? row?.address ?? "");
  const tokenImage = (row) => String(row?.tokenImage ?? row?.image ?? "");

  function imageKey(raw) {
    try {
      const url = new URL(raw, location.href);
      const nested = url.searchParams.get("url");
      return nested ? imageKey(nested) : `${url.hostname}${decodeURIComponent(url.pathname)}`;
    } catch {
      return String(raw ?? "").trim();
    }
  }

  function remember(key, promise) {
    seen.delete(key);
    seen.set(key, promise);
    while (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
    return promise;
  }

  function resolveAxiomModule(mod) {
    const values = Object.values(mod ?? {});
    const api = [mod?.I4, mod?.$4, ...values].find((value) =>
      value && typeof value === "object" && typeof value.post === "function");
    const arrays = values.filter(Array.isArray);
    const protocols = Array.isArray(mod?.Vy)
      ? [...mod.Vy]
      : Array.isArray(mod?.Ry)
        ? [...mod.Ry]
        : [...(arrays.find((value) => value.includes("pump") &&
            (value.includes("stonkfun") || value.includes("raydium") || value.length >= 3)) ?? [])];
    const quoteTokens = Array.isArray(mod?.Hy)
      ? [...mod.Hy]
      : Array.isArray(mod?.zy)
        ? [...mod.zy]
        : [...(arrays.find((value) => value.includes("SOL") && value.includes("USDC")) ?? [])];
    const normalizeDev = [
      mod?.To,
      mod?.vo,
      ...values.filter((value) => typeof value === "function" && value.name === "decodeDevTokensCompact"),
    ].find((value) => typeof value === "function") ?? null;
    if (!api?.post || protocols.length === 0 || quoteTokens.length === 0) {
      throw new Error("AXIOM_SEARCH_CLIENT_UNAVAILABLE");
    }
    return {
      post: api.post.bind(api),
      get: typeof api.get === "function" ? api.get.bind(api) : null,
      protocols,
      quoteTokens,
      normalizeDev,
    };
  }

  async function axiomClient() {
    if (globalThis.__IPV2_AXIOM_API_FOR_TEST__?.post) return globalThis.__IPV2_AXIOM_API_FOR_TEST__;
    if (!clientPromise) {
      clientPromise = (async () => {
        if (globalThis.__IPV2_AXIOM_MODULE_FOR_TEST__) {
          return resolveAxiomModule(globalThis.__IPV2_AXIOM_MODULE_FOR_TEST__);
        }
        const boot = [...document.scripts].map((script) => script.src)
          .find((src) => src.includes("/assets/boot-app-") && src.includes(".js"));
        if (!boot) throw new Error("AXIOM_BOOT_APP_NOT_FOUND");
        return resolveAxiomModule(await import(boot));
      })().catch((error) => {
        clientPromise = null;
        throw error;
      });
    }
    return clientPromise;
  }

  function waitMs(ms, signal) {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("AXIOM_REQUEST_ABORTED"));
        return;
      }
      const timer = setTimeout(done, ms);
      function done() {
        signal?.removeEventListener?.("abort", aborted);
        resolve();
      }
      function aborted() {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", aborted);
        reject(new Error("AXIOM_REQUEST_ABORTED"));
      }
      signal?.addEventListener?.("abort", aborted, { once: true });
    });
  }

  function isRateLimited(error) {
    const status = Number(error?.response?.status ?? error?.status);
    const text = String(error?.message ?? error ?? "");
    return status === 429 || /(?:\b429\b|rate\s*limit|too\s*many\s*requests)/i.test(text);
  }

  async function waitForLaunchSlot(signal) {
    const previous = launchTail.catch(() => {});
    let release;
    launchTail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      const target = Math.max(nextLaunchAtMs, rateLimitUntilMs);
      const wait = Math.max(0, target - Date.now());
      if (wait) await waitMs(wait, signal);
      nextLaunchAtMs = Date.now() + Math.max(0, AXIOM_LAUNCH_INTERVAL_MS);
    } finally {
      release();
    }
  }

  async function axiomRequest(run, signal) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await waitForLaunchSlot(signal);
        return await run();
      } catch (error) {
        lastError = error;
        if (!isRateLimited(error) || attempt === 2 || signal?.aborted) throw error;
        const backoff = Math.max(0, AXIOM_RATE_LIMIT_BACKOFF_MS[Math.min(attempt, 1)] ?? 1500);
        rateLimitUntilMs = Math.max(rateLimitUntilMs, Date.now() + backoff);
      }
    }
    throw lastError ?? new Error("AXIOM_REQUEST_FAILED");
  }

  function rememberCurrentToken(mint, current) {
    currentTokens.delete(mint);
    currentTokens.set(mint, { current, expiresAtMs: Date.now() + 60_000 });
    while (currentTokens.size > MAX_CURRENT_TOKENS) {
      currentTokens.delete(currentTokens.keys().next().value);
    }
  }

  function cachedCurrentToken(mint) {
    const row = currentTokens.get(mint);
    if (!row) return null;
    if (row.expiresAtMs <= Date.now()) {
      currentTokens.delete(mint);
      return null;
    }
    return row.current;
  }

  function rememberDevHistory(devAddress, value) {
    devHistories.delete(devAddress);
    devHistories.set(devAddress, { value, expiresAtMs: Date.now() + DEV_HISTORY_TTL_MS });
    while (devHistories.size > MAX_DEV_HISTORIES) {
      devHistories.delete(devHistories.keys().next().value);
    }
  }

  function cachedDevHistory(devAddress) {
    const row = devHistories.get(devAddress);
    if (!row) return null;
    if (row.expiresAtMs <= Date.now()) {
      devHistories.delete(devAddress);
      return null;
    }
    return row.value;
  }

  async function search(query, maxResults, signal) {
    const client = await axiomClient();
    const body = {
      query,
      includedProtocols: client.protocols ?? [...globalThis.__IPV2_AXIOM_PROTOCOLS_FOR_TEST__ ?? []],
      sort: "trending",
      isOg: false,
      includedQuoteTokens: client.quoteTokens ?? [...globalThis.__IPV2_AXIOM_QUOTES_FOR_TEST__ ?? []],
      onlyBonded: false,
      onlyDexPaid: false,
      maxResults,
    };
    return axiomRequest(async () => {
      debugStats.searchAttempts += 1;
      publishDebugStats();
      try {
        const result = await client.post("/search-v5", body, { signal });
        debugStats.searchOk += 1;
        publishDebugStats();
        return result;
      } catch (error) {
        if (isRateLimited(error)) debugStats.search429 += 1;
        else debugStats.searchErrors += 1;
        publishDebugStats();
        throw error;
      }
    }, signal);
  }

  async function currentTokenForMint(mint, signal) {
    const cached = cachedCurrentToken(mint);
    if (cached) return cached;
    const byMint = await search(mint, 20, signal);
    const current = Array.isArray(byMint)
      ? byMint.find((row) => tokenAddress(row) === mint) ?? byMint[0]
      : null;
    if (current) rememberCurrentToken(mint, current);
    return current;
  }

  function finite(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function createdMs(row) {
    const raw = row?.createdAt ?? row?.created_at ?? row?.pairCreatedAt ?? row?.tokenCreatedAt;
    if (raw == null || raw === "") return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      return raw > 1e12 ? Math.round(raw) : raw > 1e9 ? Math.round(raw * 1000) : null;
    }
    const parsed = Date.parse(String(raw));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function devAddressOf(row) {
    const candidates = [
      row?.extra?.pumpDeployerAddress,
      row?.deployerAddress,
      row?.tokenDeployerAddress,
      row?.devAddress,
      row?.developerAddress,
      row?.creator,
      row?.creatorAddress,
    ];
    for (const raw of candidates) {
      const value = String(raw ?? "");
      if (BASE58.test(value)) return value;
    }
    return "";
  }

  function normalizeDevToken(row) {
    const ms = createdMs(row);
    const peak = finite(row?.athMarketCapUsd ?? row?.athMarketCap ?? row?.marketCapUsd);
    return {
      mint: tokenAddress(row),
      name: String(row?.tokenName ?? row?.name ?? "").trim(),
      ticker: String(row?.tokenTicker ?? row?.ticker ?? "").trim(),
      birthNs: Number.isFinite(ms) ? String(BigInt(Math.trunc(ms)) * 1_000_000n) : "0",
      createdAtMs: ms,
      peakCapUsd: peak,
      capQuoteMode: "USD_FIXED",
      migrated: row?.migrated === true,
    };
  }

  async function lookupDev(mint, suppliedName) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      let current = cachedCurrentToken(mint);
      const name = String(suppliedName ?? "").trim();
      if (!current && name) {
        const rows = await search(name, 100, controller.signal);
        current = Array.isArray(rows)
          ? rows.find((row) => tokenAddress(row) === mint) ?? null
          : null;
        if (current) rememberCurrentToken(mint, current);
      }
      if (!current && !name) {
        current = await currentTokenForMint(mint, controller.signal);
      }
      if (!current) throw new Error("CURRENT_TOKEN_NOT_FOUND");
      const currentCreatedMs = createdMs(current);
      if (!Number.isFinite(currentCreatedMs)) throw new Error("CURRENT_CREATED_AT_MISSING");
      const devAddress = devAddressOf(current);
      if (!devAddress) throw new Error("DEV_ADDRESS_MISSING");
      const client = await axiomClient();
      if (typeof client.get !== "function") throw new Error("AXIOM_DEV_CLIENT_UNAVAILABLE");
      let parsed = cachedDevHistory(devAddress);
      if (!parsed) {
        const raw = await axiomRequest(async () => {
          debugStats.devAttempts += 1;
          publishDebugStats();
          try {
            const result = await client.get("/dev-tokens-v5", { devAddress }, { signal: controller.signal });
            debugStats.devOk += 1;
            publishDebugStats();
            return result;
          } catch (error) {
            if (isRateLimited(error)) debugStats.dev429 += 1;
            else debugStats.devErrors += 1;
            publishDebugStats();
            throw error;
          }
        }, controller.signal);
        parsed = typeof client.normalizeDev === "function" ? client.normalizeDev(raw) : raw;
        rememberDevHistory(devAddress, parsed);
      }
      const tokens = Array.isArray(parsed?.tokens) ? parsed.tokens : [];
      const retained = tokens.map(normalizeDevToken)
        .filter((row) => BASE58.test(row.mint) && row.mint !== mint &&
          Number.isFinite(row.createdAtMs) && row.createdAtMs < currentCreatedMs)
        .sort((a, b) => b.createdAtMs - a.createdAtMs || a.mint.localeCompare(b.mint))
        .slice(0, 12)
        .map(({ createdAtMs, ...row }) => row);
      const totalCount = finite(parsed?.counts?.totalCount);
      const migratedCount = finite(parsed?.counts?.migratedCount);
      return {
        status: "SNAPSHOT",
        coverage: "AXIOM_DEV_TOKENS_V5",
        devAddress,
        retained,
        counts: {
          totalCount: totalCount == null ? tokens.length : totalCount,
          migratedCount: migratedCount == null
            ? tokens.filter((row) => row?.migrated === true).length
            : migratedCount,
        },
        lastPriorKnown: retained.length > 0,
        lastPriorMigrated: retained[0]?.migrated === true,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function lookup(mint, suppliedName) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      let name = String(suppliedName ?? "").trim();
      let rows = [];
      let current = null;

      if (name) {
        const byName = await search(name, 100, controller.signal);
        rows = Array.isArray(byName) ? byName : [];
        current = rows.find((row) => tokenAddress(row) === mint) ?? null;
        if (current) rememberCurrentToken(mint, current);
      }

      if (!current) {
        current = await currentTokenForMint(mint, controller.signal);
      }
      if (!current) throw new Error("CURRENT_TOKEN_NOT_FOUND");

      if (!name) {
        name = String(current?.tokenName ?? "").trim();
        if (name) {
          const byName = await search(name, 100, controller.signal);
          rows = Array.isArray(byName) ? byName : [];
        }
      }

      const rawReuse = Number(current.imgReuseCount);
      const imageCount = Number.isFinite(rawReuse) && rawReuse >= 0 ? rawReuse : 0;
      const normalized = normalizeName(name);
      const currentImage = imageKey(tokenImage(current));
      const exactNameRows = rows.filter((row) => normalizeName(row?.tokenName) === normalized);
      const sameImageRows = currentImage
        ? exactNameRows.filter((row) => imageKey(tokenImage(row)) === currentImage)
        : [];
      return {
        image: { ok: true, data: { count: imageCount, trending: sameImageRows, og: [], otherChains: [] } },
        similar: { ok: true, data: { byName: { trending: exactNameRows, og: [] }, byTicker: { trending: [], og: [] } } },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || !/\/pulse(?:\/|$)/i.test(location.pathname)) return;
    const mint = String(message.mint ?? "");
    const requestId = String(message.requestId ?? "");
    if (!BASE58.test(mint) || !/^[a-z0-9:_-]{1,96}$/i.test(requestId)) return;

    if (message.type === DEV_REQUEST) {
      const name = String(message.name ?? "").slice(0, 160);
      const key = `dev:${mint}`;
      let promise = seen.get(key);
      if (!promise) {
        promise = remember(key, lookupDev(mint, name));
        const cleanup = () => {
          if (seen.get(key) === promise) seen.delete(key);
        };
        promise.then(cleanup, cleanup);
      }
      promise.then((dev) => {
        window.postMessage({ type: DEV_RESPONSE, requestId, mint, ok: true, dev }, location.origin);
      }).catch((error) => {
        window.postMessage({ type: DEV_RESPONSE, requestId, mint, ok: false,
          error: String(error?.message ?? error ?? "DEV_LOOKUP_FAILED") }, location.origin);
      });
      return;
    }

    if (message.type !== REQUEST) return;
    const name = String(message.name ?? "").slice(0, 160);
    const key = `${mint}\n${normalizeName(name)}`;
    let promise = seen.get(key);
    if (!promise) {
      promise = remember(key, lookup(mint, name));
      const cleanup = () => {
        if (seen.get(key) === promise) seen.delete(key);
      };
      promise.then(cleanup, cleanup);
    }
    promise.then((result) => {
      window.postMessage({ type: RESPONSE, requestId, mint, ok: true, result }, location.origin);
    }).catch((error) => {
      window.postMessage({ type: RESPONSE, requestId, mint, ok: false,
        error: String(error?.message ?? error ?? "LOOKUP_FAILED") }, location.origin);
    });
  });
})();
document.documentElement.dataset.ipv2Boot = "start";
addEventListener("error", (event) => {
  document.documentElement.dataset.ipv2Boot = "error";
  document.documentElement.dataset.ipv2BootError = String(event?.error?.stack ?? event?.message ?? "unknown").slice(0, 1200);
});
addEventListener("unhandledrejection", (event) => {
  document.documentElement.dataset.ipv2Boot = "rejection";
  document.documentElement.dataset.ipv2BootError = String(event?.reason?.stack ?? event?.reason ?? "unknown").slice(0, 1200);
});

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ATTRS = ["data-mint", "data-token-address", "data-address", "data-ca", "data-token"];
let states = {};
let health = { holdBaselineExact: false };
let filterEntriesOnly = false;
let pulseEnabled = false;
let devEnabled = false;
let individualityEnabled = false;
let directFeedEnabled = false;
let directFeedWallets = [];
let directFeedConfigSignature = "";
let convergenceWindowMs = 5000;
let convergencePeople = 2;
let queued = false;
let popover = null;
let popoverCard = null;
let filterButton = null;
const hoverWired = new WeakSet();
let trackedLabels = new Set();
const visibleCardsByMint = new Map();
const cardAgeSent = new Set();
const cardRoutes = new Map();
const cardImages = new Map();
const observedTradeRows = new WeakMap();
const recentBuysByMint = new Map();
const BUY_ACTIVITY_WINDOW_MS = 10_000;
let tradeFeedReady = false;
let needsAxiomBaseline = false;
let visibleMintSignature = "";
let lastSolUsd = null;
let solQuoteInFlight = false;
let lastQuoteAttemptMs = 0;

const INDIVIDUALITY_REQUEST = "IPV2_INDIVIDUALITY_LOOKUP_V1";
const INDIVIDUALITY_RESPONSE = "IPV2_INDIVIDUALITY_RESULT_V1";
const AXIOM_DEV_REQUEST = "IPV2_AXIOM_DEV_LOOKUP_V1";
const AXIOM_DEV_RESPONSE = "IPV2_AXIOM_DEV_RESULT_V1";
const AXIOM_PULSE_PAIR_MAP = "IPV2_AXIOM_PULSE_PAIR_MAP_V1";
const DIRECT_FEED_CONFIG = "IPV2_AXIOM_DIRECT_CONFIG_V1";
const DIRECT_FEED_BUY = "IPV2_AXIOM_DIRECT_BUY_V1";
const DIRECT_FEED_STATUS = "IPV2_AXIOM_DIRECT_STATUS_V1";
const AXIOM_DEV_MAX_CONCURRENT = 4;
const AXIOM_DEV_MAX_CACHE = 2500;
const AXIOM_DEV_SNAPSHOT_TTL_MS = 60_000;
const AXIOM_DEV_UNKNOWN_TTL_MS = 15_000;
const axiomDevPendingBridge = new Map();
const axiomDevInFlight = new Map();
const axiomDevQueue = [];
const axiomDevCache = new Map();
const axiomDevPerfSamples = [];
let axiomDevActive = 0;
let axiomDevRequestSeq = 0;
const INDIVIDUALITY_MAX_CACHE = 2500;
const INDIVIDUALITY_MAX_CONCURRENT = 3;
const individualityCache = new Map();
const individualityInFlight = new Map();
const individualityPendingBridge = new Map();
const individualityQueue = [];
let individualityActive = 0;
let individualityRequestSeq = 0;
let individualityTaskSeq = 0;
let individualityPopover = null;
let individualityPopoverMarker = null;
const individualityHoverWired = new WeakSet();

function syncDirectFeedConfig(settings = {}, directFeed = null, force = false) {
  directFeedEnabled = settings?.directFeedEnabled === true;
  if (Array.isArray(directFeed?.wallets)) {
    directFeedWallets = directFeed.wallets.slice(0, 250).map((row) => ({
      trackedWalletAddress: String(row?.trackedWalletAddress ?? ""),
      name: String(row?.name ?? ""),
    })).filter((row) => row.trackedWalletAddress && row.name);
  } else if (!directFeedEnabled) {
    directFeedWallets = [];
  }

  const enabled = pulseEnabled && directFeedEnabled &&
    location.pathname === "/pulse" && directFeedWallets.length > 0;
  const signature = JSON.stringify([
    enabled,
    ...directFeedWallets.map((row) => [row.trackedWalletAddress, row.name]),
  ]);
  if (!force && signature === directFeedConfigSignature) return;
  directFeedConfigSignature = signature;
  window.postMessage({
    type: DIRECT_FEED_CONFIG,
    enabled,
    wallets: enabled ? directFeedWallets : [],
  }, location.origin);
}

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  if (event.data?.type === DIRECT_FEED_BUY) {
    try {
      chrome.runtime.sendMessage({
        type: "PULSE_AXIOM_DIRECT_BUY",
        event: event.data.event,
      }).catch(() => {});
    } catch {}
    return;
  }
  if (event.data?.type === DIRECT_FEED_STATUS) {
    try {
      chrome.runtime.sendMessage({
        type: "PULSE_AXIOM_DIRECT_STATUS",
        state: event.data.state,
        reason: event.data.reason ?? null,
        trackedWallets: event.data.trackedWallets ?? 0,
      }).catch(() => {});
    } catch {}
  }
});

function ensurePopover() {
  if (popover?.isConnected) return popover;
  popover = document.createElement("div");
  popover.className = "ipv2-popover";
  popover.setAttribute("role", "tooltip");
  document.body.appendChild(popover);
  return popover;
}

function hidePopover() {
  popoverCard = null;
  if (!popover) return;
  popover.classList.remove("show");
  popover.textContent = "";
}

function axiomDevBridgeLookup(mint, name) {
  const requestId = `dev:${Date.now().toString(36)}:${(++axiomDevRequestSeq).toString(36)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      axiomDevPendingBridge.delete(requestId);
      resolve({ ok: false, error: "DEV_BRIDGE_TIMEOUT" });
    }, 16_000);
    timer.unref?.();
    axiomDevPendingBridge.set(requestId, { mint, resolve, timer });
    window.postMessage({ type: AXIOM_DEV_REQUEST, requestId, mint, name: String(name ?? "").slice(0, 160) }, location.origin);
  });
}

function rememberAxiomDev(mint, dev) {
  axiomDevCache.delete(mint);
  axiomDevCache.set(mint, {
    dev,
    expiresAtMs: Date.now() + (dev?.status === "SNAPSHOT"
      ? AXIOM_DEV_SNAPSHOT_TTL_MS : AXIOM_DEV_UNKNOWN_TTL_MS),
  });
  while (axiomDevCache.size > AXIOM_DEV_MAX_CACHE) {
    axiomDevCache.delete(axiomDevCache.keys().next().value);
  }
}

function cachedAxiomDev(mint) {
  const value = axiomDevCache.get(mint);
  if (!value) return null;
  if (value.expiresAtMs <= Date.now()) {
    axiomDevCache.delete(mint);
    return null;
  }
  return value.dev;
}

function recordAxiomDevPerf(mint, queuedAtMs, dev) {
  const latencyMs = Math.max(0, Date.now() - Number(queuedAtMs || Date.now()));
  axiomDevPerfSamples.push({ mint, latencyMs, status: dev?.status ?? "UNKNOWN" });
  while (axiomDevPerfSamples.length > 200) axiomDevPerfSamples.shift();
  const latencies = axiomDevPerfSamples.map((row) => row.latencyMs).sort((a, b) => a - b);
  const q = (p) => latencies.length
    ? latencies[Math.min(latencies.length - 1, Math.round((latencies.length - 1) * p))]
    : null;
  const snapshot = axiomDevPerfSamples.filter((row) => row.status === "SNAPSHOT").length;
  document.documentElement.dataset.ipv2DevPerf = JSON.stringify({
    count: latencies.length,
    snapshot,
    unknown: latencies.length - snapshot,
    min: latencies[0] ?? null,
    p50: q(0.5),
    p90: q(0.9),
    max: latencies.at(-1) ?? null,
  });
}

async function fetchAxiomDev(mint, name) {
  const response = await axiomDevBridgeLookup(mint, name);
  if (response?.ok === true && response.dev && typeof response.dev === "object") return response.dev;
  return { status: "UNKNOWN", retained: [],
    reason: String(response?.error ?? "AXIOM_DEV_LOOKUP_FAILED") };
}

function drainAxiomDevQueue() {
  while (axiomDevActive < AXIOM_DEV_MAX_CONCURRENT && axiomDevQueue.length) {
    const task = axiomDevQueue.shift();
    axiomDevActive += 1;
    fetchAxiomDev(task.mint, task.name).then((dev) => {
      recordAxiomDevPerf(task.mint, task.queuedAtMs, dev);
      rememberAxiomDev(task.mint, dev);
      try {
        chrome.runtime.sendMessage({ type: "PULSE_AXIOM_DEV_STATE", mint: task.mint, dev }).catch(() => {});
      } catch {}
      task.resolve(dev);
    }).catch((error) => {
      const dev = { status: "UNKNOWN", retained: [],
        reason: String(error?.message ?? error ?? "AXIOM_DEV_LOOKUP_FAILED") };
      recordAxiomDevPerf(task.mint, task.queuedAtMs, dev);
      rememberAxiomDev(task.mint, dev);
      try {
        chrome.runtime.sendMessage({ type: "PULSE_AXIOM_DEV_STATE", mint: task.mint, dev }).catch(() => {});
      } catch {}
      task.resolve(dev);
    }).finally(() => {
      axiomDevActive -= 1;
      if (axiomDevInFlight.get(task.mint) === task.promise) axiomDevInFlight.delete(task.mint);
      drainAxiomDevQueue();
    });
  }
}

function scheduleAxiomDevLookup(mint, name = "") {
  if (!devEnabled || !BASE58.test(mint)) return Promise.resolve(null);
  if (individualityEnabled) {
    const individuality = cachedIndividuality(mint);
    if (!individuality || individuality.status === "UNKNOWN") return Promise.resolve(null);
  }
  const cached = cachedAxiomDev(mint);
  if (cached) return Promise.resolve(cached);
  const running = axiomDevInFlight.get(mint);
  if (running) return running;
  let resolveTask;
  const promise = new Promise((resolve) => { resolveTask = resolve; });
  const task = { mint, name: String(name ?? "").slice(0, 160), resolve: resolveTask, promise, queuedAtMs: Date.now() };
  axiomDevInFlight.set(mint, promise);
  axiomDevQueue.push(task);
  drainAxiomDevQueue();
  return promise;
}

function individualityBridgeLookup(mint, name) {
  const requestId = `ind:${Date.now().toString(36)}:${(++individualityRequestSeq).toString(36)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      individualityPendingBridge.delete(requestId);
      resolve({ ok: false, error: "BRIDGE_TIMEOUT" });
    }, 16_000);
    timer.unref?.();
    individualityPendingBridge.set(requestId, { mint, resolve, timer });
    window.postMessage({ type: INDIVIDUALITY_REQUEST, requestId, mint, name }, location.origin);
  });
}

addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const message = event.data;
  if (!message) return;

  if (message.type === AXIOM_PULSE_PAIR_MAP) {
    const mappings = (Array.isArray(message.mappings) ? message.mappings : []).filter((row) =>
      BASE58.test(String(row?.pairAddress ?? "")) && BASE58.test(String(row?.tokenAddress ?? ""))).slice(0, 256);
    if (!mappings.length) return;
    for (const row of mappings) {
      const pair = String(row.pairAddress);
      const mint = String(row.tokenAddress);
      cardRoutes.delete(pair);
      cardRoutes.set(pair, mint);
      while (cardRoutes.size > 4000) cardRoutes.delete(cardRoutes.keys().next().value);
    }
    try {
      chrome.runtime.sendMessage({ type: "PULSE_AXIOM_PAIR_MAP_BATCH", mappings }).catch(() => {});
    } catch {}
    return;
  }

  if (message.type === AXIOM_DEV_RESPONSE) {
    const pending = axiomDevPendingBridge.get(String(message.requestId ?? ""));
    if (!pending || pending.mint !== String(message.mint ?? "")) return;
    axiomDevPendingBridge.delete(message.requestId);
    clearTimeout(pending.timer);
    pending.resolve(message);
    return;
  }

  if (message.type !== INDIVIDUALITY_RESPONSE) return;
  const pending = individualityPendingBridge.get(String(message.requestId ?? ""));
  if (!pending || pending.mint !== String(message.mint ?? "")) return;
  individualityPendingBridge.delete(message.requestId);
  clearTimeout(pending.timer);
  pending.resolve(message);
});

function rememberIndividuality(mint, value) {
  individualityCache.delete(mint);
  individualityCache.set(mint, {
    ...value,
    expiresAtMs: value.status === "UNKNOWN" ? Date.now() + 15_000 : Number.POSITIVE_INFINITY,
  });
  while (individualityCache.size > INDIVIDUALITY_MAX_CACHE) {
    individualityCache.delete(individualityCache.keys().next().value);
  }
}

function cachedIndividuality(mint) {
  const value = individualityCache.get(mint);
  if (!value) return null;
  if (value.expiresAtMs <= Date.now()) {
    individualityCache.delete(mint);
    return null;
  }
  return value;
}

function setIndividualityEnabled(enabled) {
  const next = enabled === true;
  if (individualityEnabled === next) return;
  individualityEnabled = next;
  if (next) {
    queue();
    return;
  }
  hideIndividualityPopover();
  for (const task of individualityQueue.splice(0)) {
    if (individualityInFlight.get(task.mint) === task.promise) individualityInFlight.delete(task.mint);
    task.resolve(null);
  }
  for (const marker of document.querySelectorAll(".ipv2-individuality-marker")) marker.remove();
}

function mergeIndividualityWire(first, second) {
  const a = first?.ok === true ? first.result : null;
  const b = second?.ok === true ? second.result : null;
  const fallback = (error) => ({ ok: false, error: String(error ?? "LOOKUP_FAILED") });
  return {
    image: a?.image?.ok ? a.image : b?.image?.ok ? b.image : a?.image ?? b?.image ?? fallback(first?.error ?? second?.error),
    similar: a?.similar?.ok ? a.similar : b?.similar?.ok ? b.similar : a?.similar ?? b?.similar ?? fallback(first?.error ?? second?.error),
  };
}

async function fetchIndividuality(mint, name) {
  const startedAtMs = Date.now();
  const first = await individualityBridgeLookup(mint, name);
  let wire = mergeIndividualityWire(first, null);
  if (!wire.image?.ok || !wire.similar?.ok) {
    await new Promise((resolve) => setTimeout(resolve, 650));
    const second = await individualityBridgeLookup(mint, name);
    wire = mergeIndividualityWire(first, second);
  }
  const summarize = globalThis.IPV2Individuality?.summarize;
  const model = typeof summarize === "function"
    ? summarize({ mint, name, image: wire.image, similar: wire.similar })
    : { mint, name, status: "UNKNOWN", imageOk: false, similarOk: false,
        imageCount: null, nameCount: null, replayCount: null, imageRows: [], nameRows: [], replayRows: [],
        errors: ["CORE_UNAVAILABLE"] };
  return { ...model, lookupStartedAtMs: startedAtMs,
    lookupFinishedAtMs: Date.now(), lookupLatencyMs: Date.now() - startedAtMs };
}

function drainIndividualityQueue() {
  while (individualityActive < INDIVIDUALITY_MAX_CONCURRENT && individualityQueue.length) {
    const task = individualityQueue.shift();
    individualityActive += 1;
    fetchIndividuality(task.mint, task.name).then((model) => {
      if (individualityEnabled) {
        rememberIndividuality(task.mint, model);
        renderIndividualityMint(task.mint);
        if (devEnabled && model.status !== "UNKNOWN") void scheduleAxiomDevLookup(task.mint, task.name);
      }
      task.resolve(model);
    }).catch((error) => {
      const model = { mint: task.mint, name: task.name, status: "UNKNOWN",
        imageOk: false, similarOk: false, imageCount: null, nameCount: null, replayCount: null,
        imageRows: [], nameRows: [], replayRows: [], errors: [String(error?.message ?? error ?? "LOOKUP_FAILED")] };
      if (individualityEnabled) {
        rememberIndividuality(task.mint, model);
        renderIndividualityMint(task.mint);
      }
      task.resolve(model);
    }).finally(() => {
      individualityActive -= 1;
      if (individualityInFlight.get(task.mint) === task.promise) individualityInFlight.delete(task.mint);
      drainIndividualityQueue();
    });
  }
}

function individualityStagePriority(stage) {
  if (stage === "NEW_PAIR") return 0;
  if (stage === "FINAL_STRETCH") return 1;
  if (stage === "MIGRATED") return 2;
  return 3;
}

function scheduleIndividualityLookup(mint, name, stage = "PULSE") {
  if (!individualityEnabled) return Promise.resolve(null);
  const cached = cachedIndividuality(mint);
  if (cached) return Promise.resolve(cached);
  const running = individualityInFlight.get(mint);
  if (running) return running;
  let resolveTask;
  const promise = new Promise((resolve) => { resolveTask = resolve; });
  const task = {
    mint, name, resolve: resolveTask, promise,
    priority: individualityStagePriority(stage),
    seq: ++individualityTaskSeq,
  };
  individualityInFlight.set(mint, promise);
  individualityQueue.push(task);
  individualityQueue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  drainIndividualityQueue();
  return promise;
}

function ensureFilterButton() {
  if (!pulseEnabled || !/\/pulse(?:\/|$)/i.test(location.pathname)) {
    filterButton?.remove();
    filterButton = null;
    return;
  }
  if (!filterButton?.isConnected) {
    filterButton = document.createElement("button");
    filterButton.type = "button";
    filterButton.className = "ipv2-filter-button";
    filterButton.addEventListener("click", () => {
      filterEntriesOnly = !filterEntriesOnly;
      queue();
      chrome.runtime.sendMessage({ type: "PULSE_FILTER_TOGGLE" }).catch(() => {});
    });
    document.body.appendChild(filterButton);
  }
  const label = filterEntriesOnly ? "★ Только INF · ВКЛ" : "☆ Только INF";
  if (filterButton.textContent !== label) filterButton.textContent = label;
  filterButton.classList.toggle("active", filterEntriesOnly);
  filterButton.setAttribute("aria-pressed", String(filterEntriesOnly));
  const title = filterEntriesOnly
    ? "Показаны монеты, куда вошёл хотя бы один отслеживаемый человек. Нажмите, чтобы показать все."
    : "Скрыть монеты без входа отслеживаемых людей во всех колонках Pulse";
  if (filterButton.title !== title) filterButton.title = title;
}

function showPopover(card) {
  if (!/\/pulse(?:\/|$)/i.test(location.pathname) || !card.isConnected) return hidePopover();
  const host = card.querySelector(":scope > .ipv2-badges");
  const detail = host?.dataset.detail ?? "";
  if (!detail) return hidePopover();
  const tip = ensurePopover();
  popoverCard = card;
  tip.textContent = detail;
  const rect = host.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - 268, rect.left))}px`;
  tip.style.top = `${Math.max(8, Math.min(window.innerHeight - 90, rect.bottom + 5))}px`;
  tip.classList.add("show");
}

function wireHover(card) {
  if (hoverWired.has(card)) return;
  hoverWired.add(card);
  card.addEventListener("mouseenter", () => showPopover(card), { passive: true });
  card.addEventListener("mouseleave", hidePopover, { passive: true });
  card.addEventListener("pointerdown", hidePopover, { capture: true, passive: true });
  card.addEventListener("click", hidePopover, { capture: true, passive: true });
}

function base58FromText(raw) {
  const hits = String(raw ?? "").match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? [];
  return hits.find((value) => BASE58.test(value)) ?? null;
}

function mintFromUrl(raw) {
  try {
    const url = new URL(raw, location.href);
    const axiom = url.hostname === "axiom.trade" || url.hostname.endsWith(".axiom.trade");
    const pump = url.hostname === "pump.fun" || url.hostname.endsWith(".pump.fun");
    const stonk = url.hostname === "stonkfun.xyz" || url.hostname.endsWith(".stonkfun.xyz");
    const axiomCdn = url.hostname === "axiom-cdn.io" || url.hostname.endsWith(".axiom-cdn.io");
    if (!axiom && !pump && !stonk && !axiomCdn) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const markers = axiom ? ["t", "token", "meme"] : pump ? ["coin"] : stonk ? ["token"] : [];
    const index = parts.findIndex((part) => markers.includes(part));
    if (index >= 0 && BASE58.test(parts[index + 1] ?? "")) return parts[index + 1];
    if (axiomCdn) {
      const basename = String(parts.at(-1) ?? "").replace(/\.(?:webp|png|jpe?g)$/i, "");
      if (BASE58.test(basename)) return basename;
    }
    for (const key of ["mint", "token", "tokenAddress", "address", "ca", "contract"]) {
      const value = url.searchParams.get(key);
      if (value && BASE58.test(value)) return value;
    }
  } catch {}
  return null;
}

function mintFromNode(node) {
  for (const attr of ATTRS) {
    const value = node.getAttribute?.(attr);
    if (value && BASE58.test(value.trim())) return value.trim();
  }
  if (node.href) {
    const fromUrl = mintFromUrl(node.href);
    if (fromUrl) return fromUrl;
  }
  for (const attr of ["aria-label", "title"]) {
    const found = base58FromText(node.getAttribute?.(attr));
    if (found) return found;
  }
  return base58FromText((node.textContent ?? "").slice(0, 180));
}

function stageText(raw) {
  const text = String(raw ?? "").toLowerCase().replace(/[_-]+/g, " ");
  const matches = [];
  // Axiom's column header concatenates preset controls directly after the title
  // (for example "New PairsP1P2P3"), so a normal trailing word boundary is
  // not present. Accept only the known P1/P2/P3 suffix in addition to a word
  // boundary to avoid fuzzy stage matches.
  if (/\bnew\s*pairs?(?=\b|p[123])/.test(text)) matches.push("NEW_PAIR");
  if (/\bfinal\s*stretch(?=\b|p[123])/.test(text)) matches.push("FINAL_STRETCH");
  if (/\bmigrated(?=\b|p[123])/.test(text)) matches.push("MIGRATED");
  return matches.length === 1 ? matches[0] : null;
}

function selectedPulseTabStage(node) {
  if (node?.tagName !== "SECTION") return null;
  const selected = [];
  for (const button of node.querySelectorAll?.("button") ?? []) {
    const stage = stageText((button.textContent ?? "").replace(/\s+/g, " ").trim());
    if (!stage) continue;
    const ariaSelected = button.getAttribute?.("aria-selected") === "true" ||
      button.getAttribute?.("data-state") === "active";
    const styledSelected = [button, ...(button.querySelectorAll?.("*") ?? [])].some((part) => {
      const classes = String(part.className ?? "");
      return classes.includes("border-b-[2px]") && classes.includes("border-textPrimary");
    });
    if (ariaSelected || styledSelected) selected.push(stage);
  }
  const unique = [...new Set(selected)];
  return unique.length === 1 ? unique[0] : null;
}

function stageFor(node) {
  for (let current = node, depth = 0; current && depth < 18; current = current.parentElement, depth += 1) {
    for (const attr of ["data-stage", "data-column", "aria-label"]) {
      const stage = stageText(current.getAttribute?.(attr));
      if (stage) return stage;
    }
    // Axiom also has a responsive/tabbed Pulse layout where all three lane
    // labels live in one SECTION and only the selected lane owns the mounted
    // virtual list. Resolve the selected tab structurally before aggregate
    // text sees all three labels and deliberately fails closed.
    const selectedTab = selectedPulseTabStage(current);
    if (selectedTab) return selectedTab;
    // Wide desktop Pulse renders the lane title in a direct HEADER sibling
    // above the virtual list. Prefer that structural authority before
    // scanning aggregate text, which can contain token names.
    const directHeader = [...(current.children ?? [])].find((child) => child.tagName === "HEADER");
    const headerStage = stageText(directHeader?.textContent);
    if (headerStage) return headerStage;
    const stage = stageText((current.textContent ?? "").slice(0, 320));
    if (stage) return stage;
  }
  return null;
}

// Axiom Pulse cards expose a shortened copy button. The older working Guardian
// located the card by walking from its native numeric-SOL Quick Buy to the
// nearest ancestor with a full token link. Reuse that read-only locator here.
function nativeQuickBuy(button) {
  return /(?:^|\s)\d+(?:[.,]\d+)?\s*SOL$/i.test(String(button?.textContent ?? "").replace(/\s+/g, " ").trim());
}

function mintLinksInside(node) {
  const mints = new Set();
  for (const link of node.querySelectorAll?.("a[href]") ?? []) {
    const mint = mintFromUrl(link.href || link.getAttribute("href"));
    if (mint) mints.add(mint);
  }
  for (const image of node.querySelectorAll?.("img[src]") ?? []) {
    const mint = mintFromUrl(image.src || image.getAttribute("src"));
    if (mint) mints.add(mint);
  }
  return mints;
}

function shortenedMintsInside(node) {
  const shorts = [];
  for (const button of node.querySelectorAll?.("button") ?? []) {
    const raw = String(button.textContent ?? "").replace(/\s+/g, "").trim();
    const match = raw.match(/([1-9A-HJ-NP-Za-km-z]{3,9})(?:…|\.\.\.)([1-9A-HJ-NP-Za-km-z]{3,9})/);
    if (match) shorts.push([match[1], match[2]]);
  }
  return shorts;
}

function matchingMint(node) {
  const candidates = mintLinksInside(node);
  const shorts = shortenedMintsInside(node);
  if (!shorts.length) return candidates.size === 1 ? [...candidates][0] : null;
  const matching = [...candidates].filter((mint) => shorts.some(([prefix, suffix]) => mint.startsWith(prefix) && mint.endsWith(suffix)));
  return matching.length === 1 ? matching[0] : null;
}

function cardForQuickBuy(button) {
  for (let card = button.parentElement, depth = 0; card && depth < 18; card = card.parentElement, depth += 1) {
    // The shortened copy button identifies the token card even when Axiom also
    // links a related token from inside it.
    if (!shortenedMintsInside(card).length) continue;
    const mint = matchingMint(card);
    if (mint) return { card, mint };
  }
  return null;
}

function cardFor(node) {
  let current = node;
  for (let depth = 0; current && depth < 7; current = current.parentElement, depth += 1) {
    if (current.matches?.('[role="row"],[data-row-key],[data-testid*="card"],article,li')) return current;
  }
  return null;
}

function model(state) {
  const identities = Array.isArray(state?.entryIdentities) ? state.entryIdentities : [];
  const labels = Array.isArray(state?.entryLabels) ? state.entryLabels.filter(Boolean) : [];
  const confirmedConvergence = Number(state?.convergence?.count) >= convergencePeople &&
    Number(state?.convergence?.deltaMs) <= convergenceWindowMs &&
    Number(state?.convergence?.deltaMs) >= 0;
  const count = Math.max(identities.length,
    confirmedConvergence ? Number(state.convergence.count) : 0);
  const allLabels = [...labels];
  if (!allLabels.length && confirmedConvergence && Array.isArray(state.convergence.labels)) {
    allLabels.push(...state.convergence.labels.filter(Boolean));
  }
  const convergence = confirmedConvergence;
  const dev = ["EXACT", "SNAPSHOT"].includes(state?.dev?.status) ? state.dev : null;
  return {
    text: `${count} INF`,
    count,
    convergence,
    cls: count > 0 ? "influencer" : "zero",
    detail: count > 0 ? allLabels.join(", ") : "",
    devQualified: dev?.qualified === true,
    devMigrated: dev?.lastPriorMigrated === true,
    devHistoryCount: Number(dev?.historyCount ?? 0),
    devThreshold: Number(dev?.threshold ?? 15000),
    devCoverage: dev?.coverage ?? "",
    devRetained: Array.isArray(dev?.retained) ? dev.retained.slice(0, 3) : [],
    devCounts: dev?.counts && typeof dev.counts === "object" ? dev.counts : null,
  };
}

function compactUsd(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "?";
  if (number >= 1_000_000) return `$${(number / 1_000_000).toFixed(number >= 10_000_000 ? 0 : 1)}M`;
  if (number >= 1_000) return `$${(number / 1_000).toFixed(number >= 100_000 ? 0 : 1)}K`;
  return `$${Math.round(number).toLocaleString("en-US")}`;
}

function devStatsText(view) {
  const lines = ["Axiom DEV"];
  const total = Number(view.devCounts?.totalCount);
  const migrated = Number(view.devCounts?.migratedCount);
  if (Number.isFinite(total) && total >= 0 && Number.isFinite(migrated) && migrated >= 0) {
    const percent = total > 0 ? Math.round((migrated / total) * 100) : 0;
    lines.push(`Devved ${Math.trunc(total)} · Migrated ${Math.trunc(migrated)} · ${percent}%`);
  }
  for (let index = 0; index < view.devRetained.length; index += 1) {
    const row = view.devRetained[index];
    const label = String(row?.ticker || row?.name || row?.mint || "?");
    lines.push(`#${index + 1} ${label} · ATH ${compactUsd(row?.peakCapUsd)}${row?.migrated ? " · MIG" : ""}`);
  }
  return lines.join("\n");
}
function normalizeLabel(value) {
  return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function virtualWrapper(card) {
  for (let node = card.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
    if (node.style?.contain === "strict" && /translateY\(/.test(node.style.transform) && node.parentElement) return node;
  }
  return null;
}

function layoutVirtualLists(changedMint = null) {
  const lists = new Set();
  const cardGroups = changedMint ? [visibleCardsByMint.get(changedMint) ?? []] : visibleCardsByMint.values();
  for (const cards of cardGroups) {
    for (const card of cards) {
      const wrapper = virtualWrapper(card);
      if (wrapper) lists.add(wrapper.parentElement);
    }
  }
  if (!changedMint) for (const list of document.querySelectorAll(".ipv2-compact-list")) lists.add(list);
  for (const list of lists) {
    const wrappers = [...list.children].filter((child) =>
      child instanceof HTMLElement && child.style?.contain === "strict" && /translateY\(/.test(child.style.transform));
    if (!wrappers.length) continue;
    list.classList.toggle("ipv2-compact-list", filterEntriesOnly);
    if (!filterEntriesOnly) {
      for (const wrapper of wrappers) {
        wrapper.classList.remove("ipv2-compact-row", "ipv2-filter-hidden");
        wrapper.style.removeProperty("--ipv2-slot-y");
      }
      continue;
    }
    wrappers.sort((a, b) =>
      Number.parseFloat(a.style.transform.match(/translateY\(([-\d.]+)/)?.[1] ?? "0") -
      Number.parseFloat(b.style.transform.match(/translateY\(([-\d.]+)/)?.[1] ?? "0"));
    let y = 0;
    for (const wrapper of wrappers) {
      const card = wrapper.querySelector(".ipv2-badges")?.parentElement;
      const mint = card?.querySelector(":scope > .ipv2-badges")?.dataset.mint;
      const visible = Boolean(mint && model({ ...states[mint], mint }).count > 0);
      wrapper.classList.toggle("ipv2-filter-hidden", !visible);
      wrapper.classList.toggle("ipv2-compact-row", visible);
      if (visible) {
        wrapper.style.setProperty("--ipv2-slot-y", `${y}px`);
        y += Number.parseFloat(wrapper.style.height) || 142;
      } else wrapper.style.removeProperty("--ipv2-slot-y");
    }
  }
}

function imageKey(raw) {
  try {
    const url = new URL(raw, location.href);
    if (!/^https?:$/.test(url.protocol)) return null;
    const source = url.searchParams.get("url");
    return source ? imageKey(source) : `${url.hostname}${decodeURIComponent(url.pathname)}`;
  } catch { return null; }
}

function imageKeysInside(node) {
  return [...new Set([...node.querySelectorAll("img[src]")]
    .map((image) => imageKey(image.src)).filter(Boolean))].slice(0, 8);
}

function tokenImageElement(card, mint) {
  const images = [...card.querySelectorAll("img[src]")];
  if (!images.length) return null;
  const exact = images.find((image) => mintFromUrl(image.src || image.getAttribute("src")) === mint);
  if (exact) return exact;
  const ranked = images.map((image) => {
    const width = Number(image.getAttribute("width") ?? 0);
    const height = Number(image.getAttribute("height") ?? 0);
    const alt = String(image.getAttribute("alt") ?? "").trim();
    return { image, score: Math.min(width * height, 10_000) + (alt ? 500 : 0) };
  }).sort((a, b) => b.score - a.score);
  return ranked[0]?.image ?? null;
}

function tokenNameForCard(card, mint) {
  const image = tokenImageElement(card, mint);
  const alt = String(image?.getAttribute("alt") ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
  return alt && alt.length <= 160 ? alt : "";
}

function nativeImageReuseCount(card, mint) {
  const image = tokenImageElement(card, mint);
  if (!image) return null;
  for (let node = image.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
    for (const icon of node.querySelectorAll?.("i.ri-image-circle-line") ?? []) {
      const text = String(icon.parentElement?.textContent ?? "").trim();
      const match = text.match(/^(\d+)(\+)?$/);
      if (match) return Number(match[1]);
    }
    if (node === card) break;
  }
  return null;
}

function rememberCardKey(table, key, mint) {
  if (!key || key.length > 300) return false;
  if (table.has(key)) {
    if (table.get(key) === mint || table.get(key) === null) return false;
    table.set(key, null);
    return true;
  }
  table.set(key, mint);
  if (table.size > 4000) table.delete(table.keys().next().value);
  return true;
}

function nativeCardAge(card) {
  const candidates = [...(card.querySelectorAll?.("span") ?? [])]
    .map((node) => ({
      node,
      text: String(node.textContent ?? "").trim(),
      preferred: String(node.className ?? "").includes("text-primaryGreen"),
    }))
    .filter((row) => /^\d+[smhd]$/.test(row.text))
    .sort((a, b) => Number(b.preferred) - Number(a.preferred));
  const ageText = candidates[0]?.text ?? "";
  if (!ageText) return null;
  const value = Number.parseInt(ageText, 10);
  const unit = ageText.at(-1);
  const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  if (!Number.isFinite(value) || !unitMs) return null;
  const ageMs = value * unitMs;
  return { ageText, ageMs, createdAtMs: Date.now() - ageMs };
}

function rememberCardAge(mint, card) {
  if (cardAgeSent.has(mint)) return;
  const age = nativeCardAge(card);
  if (!age) return;
  cardAgeSent.add(mint);
  chrome.runtime.sendMessage({
    type: "PULSE_CARD_AGE",
    mint,
    ageText: age.ageText,
    ageMs: age.ageMs,
    createdAtMs: age.createdAtMs,
  }).catch(() => {});
}

function rememberCard(mint, card) {
  rememberCardAge(mint, card);
  const routes = [...new Set([...card.querySelectorAll('a[href*="/meme/"]')]
    .map((link) => mintFromUrl(link.href)).filter(Boolean))];
  // Related-token links can exist inside a card. Only an unambiguous route is safe.
  const safeRoutes = routes.length === 1 ? [...new Set([mint, ...routes])] : [mint];
  const images = imageKeysInside(card);
  let changed = false;
  for (const route of safeRoutes) changed = rememberCardKey(cardRoutes, route, mint) || changed;
  for (const image of images) changed = rememberCardKey(cardImages, image, mint) || changed;
  if (changed) chrome.runtime.sendMessage({ type: "PULSE_AXIOM_CARD_MAP", mint,
    routes: safeRoutes, images }).catch(() => {});
}

function mintForTradeLink(link) {
  const direct = mintFromUrl(link.href);
  if (direct && visibleCardsByMint.has(direct)) return direct;
  const keys = imageKeysInside(link);
  const matches = new Set();
  if (direct && cardRoutes.get(direct)) matches.add(cardRoutes.get(direct));
  for (const key of keys) if (cardImages.get(key)) matches.add(cardImages.get(key));
  // /meme/<address> is often Axiom's pair address, not the token mint. Never
  // store an unmatched trade under that route and silently lose its card.
  return matches.size === 1 ? [...matches][0] : null;
}

function tradeRowFor(link) {
  for (let row = link.parentElement, depth = 0; row && depth < 14; row = row.parentElement, depth += 1) {
    if (row.querySelectorAll('a[href*="/meme/"]').length !== 1) break;
    const button = [...row.querySelectorAll("button")].find((node) => trackedLabels.has(normalizeLabel(node.textContent)));
    if (button) return { row, button, label: String(button.textContent ?? "").trim() };
    const text = String(row.textContent ?? "").trim()
      .replace(/^\d+[smh]\s+/, "").replace(/^[^\p{L}\p{N}]+/u, "");
    const match = text.match(/^(.{1,80}?)\s+(?:bought|sold|купил|продал)(?:\s|$)/i);
    if (match && trackedLabels.has(normalizeLabel(match[1]))) {
      return { row, button: null, label: match[1].trim() };
    }
  }
  return null;
}

function tradeAction(button, row) {
  const text = String(row.textContent ?? "").toLowerCase();
  if (/\bsold\b|продал/.test(text)) return "SELL";
  if (/\bbought\b|купил/.test(text)) return "BUY";
  if (!button) return null;
  const label = normalizeLabel(button.textContent);
  let strongest = 0;
  for (const node of [button, ...button.querySelectorAll("*")]) {
    if (normalizeLabel(node.textContent) !== label) continue;
    const color = getComputedStyle(node).color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!color) continue;
    const red = Number(color[1]);
    const green = Number(color[2]);
    const score = (green - red) / Math.max(green, red, 1);
    if (Math.abs(score) > Math.abs(strongest)) strongest = score;
  }
  if (strongest > 0.2) return "BUY";
  if (strongest < -0.2) return "SELL";
  return null;
}

function tradeTimeMs(row) {
  const age = [...row.querySelectorAll("button")].map((button) => String(button.textContent ?? "").trim())
    .find((text) => /^\d+[smhd]$/.test(text));
  if (!age) return Date.now();
  const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[age.at(-1)];
  return Date.now() - Number.parseInt(age, 10) * unitMs;
}

function observeTradeLink(link, baseline = false) {
  if (!mintFromUrl(link.href)) return;
  const found = tradeRowFor(link);
  if (!found) return;
  const action = tradeAction(found.button, found.row);
  if (!action) return;
  const tradeKey = `${link.href}|${normalizeLabel(found.label)}|${action}`;
  if (observedTradeRows.get(found.row) === tradeKey) return;
  observedTradeRows.set(found.row, tradeKey);
  if (!tradeFeedReady || action !== "BUY") return;
  const mint = mintForTradeLink(link);
  const label = found.label;
  if (!mint) {
    chrome.runtime.sendMessage({ type: "PULSE_AXIOM_TRADE",
      route: mintFromUrl(link.href), images: imageKeysInside(link), label,
      atMs: tradeTimeMs(found.row), baseline }).catch(() => {});
    return;
  }
  const atMs = tradeTimeMs(found.row);
  if (recordAxiomEntry(mint, label, atMs)) {
    chrome.runtime.sendMessage({ type: "PULSE_AXIOM_BUY", mint, route: mintFromUrl(link.href),
      label, atMs, baseline }).catch(() => {});
  }
  recordBuyActivity(mint, atMs, baseline);
}

function observeTrades(records) {
  if (!pulseEnabled || !trackedLabels.size || !/\/pulse(?:\/|$)/i.test(location.pathname)) return;
  for (const record of records) {
    if (ownNode(record.target)) continue;
    if (record.type === "attributes" && record.target.matches?.('a[href*="/meme/"]')) {
      observeTradeLink(record.target);
    }
    if (record.type === "childList" && [...record.addedNodes].some((node) =>
      node.nodeType === 3 && (/\bbought\b|\bsold\b|купил|продал/i.test(node.textContent ?? "") ||
        record.target.closest?.("button")))) {
      for (let parent = record.target, depth = 0; parent && depth < 4; parent = parent.parentElement, depth += 1) {
        const nearby = parent.querySelectorAll?.('a[href*="/meme/"]') ?? [];
        if (nearby.length === 1) { observeTradeLink(nearby[0]); break; }
        if (nearby.length > 1) break;
      }
    }
    for (const added of record.addedNodes ?? []) {
      if (!(added instanceof Element)) continue;
      const links = added.matches('a[href*="/meme/"]') ? [added] : added.querySelectorAll('a[href*="/meme/"]');
      for (const link of links) observeTradeLink(link);
      if (!links.length) {
        const text = String(added.textContent ?? "");
        const isAction = /\bbought\b|\bsold\b|купил|продал/i.test(text);
        const isTrackedButton = added.matches("button") && trackedLabels.has(normalizeLabel(text));
        if (!isAction && !isTrackedButton) continue;
        for (let parent = added.parentElement, depth = 0; parent && depth < 3; parent = parent.parentElement, depth += 1) {
          const nearby = parent.querySelectorAll('a[href*="/meme/"]');
          if (nearby.length === 1) { observeTradeLink(nearby[0]); break; }
          if (nearby.length > 1) break;
        }
      }
    }
  }
}

function baselineTrades() {
  tradeFeedReady = true;
  for (const link of document.querySelectorAll('a[href*="/meme/"]')) {
    const found = tradeRowFor(link);
    const action = found && tradeAction(found.button, found.row);
    if (!action) continue;
    if (action === "BUY") {
      observedTradeRows.delete(found.row);
      observeTradeLink(link, true);
    } else observedTradeRows.set(found.row, `${link.href}|${normalizeLabel(found.label)}|${action}`);
  }
}

function recordAxiomEntry(mint, label, atMs = Date.now()) {
  if (!BASE58.test(mint)) return false;
  const identity = normalizeLabel(label);
  if (!trackedLabels.has(identity)) return false;
  const previous = states[mint] ?? { mint, entryIdentities: [], entryLabels: [], axiomEntryTimesMs: {} };
  if (previous.entryIdentities?.includes(identity)) return false;
  const identities = [...(previous.entryIdentities ?? []), identity];
  const labels = [...(previous.entryLabels ?? []), label];
  const times = { ...(previous.axiomEntryTimesMs ?? {}), [identity]: atMs };
  let convergence = previous.convergence ?? null;
  const recent = Object.entries(times).filter(([, time]) =>
    time >= atMs - convergenceWindowMs && time <= atMs).sort((a, b) => a[1] - b[1]);
  if (!convergence && recent.length >= convergencePeople) {
    const selected = recent.slice(-convergencePeople);
    convergence = { count: convergencePeople, deltaMs: selected.at(-1)[1] - selected[0][1],
      labels: selected.map(([key]) => labels[identities.indexOf(key)] ?? key), atMs };
  }
  states[mint] = { mint, entryIdentities: identities, entryLabels: labels,
    entryCount: identities.length, axiomEntryTimesMs: times, convergence, updatedAtMs: atMs };
  renderMint(mint);
  return true;
}

function recentBuyCount(mint, now = Date.now()) {
  return recentBuysByMint.get(mint)?.times.filter((time) => time + BUY_ACTIVITY_WINDOW_MS > now).length ?? 0;
}

function renderBuyActivity(mint) {
  for (const card of visibleCardsByMint.get(mint) ?? []) {
    if (!card.isConnected) continue;
    const stage = card.querySelector(":scope > .ipv2-badges")?.dataset.stage ?? "PULSE";
    decorate(card, mint, stage);
  }
}

function scheduleBuyActivityExpiry(mint, activity) {
  const delay = Math.max(1, activity.times[0] + BUY_ACTIVITY_WINDOW_MS - Date.now() + 1);
  activity.timer = setTimeout(() => {
    if (recentBuysByMint.get(mint) !== activity) return;
    activity.times = activity.times.filter((time) => time + BUY_ACTIVITY_WINDOW_MS > Date.now());
    if (activity.times.length) scheduleBuyActivityExpiry(mint, activity);
    else recentBuysByMint.delete(mint);
    renderBuyActivity(mint);
  }, delay);
  activity.timer.unref?.();
}

function flashBuy(card) {
  card.querySelector(":scope > .ipv2-buy-flash")?.remove();
  const flash = document.createElement("span");
  flash.className = "ipv2-buy-flash";
  flash.setAttribute("aria-hidden", "true");
  card.appendChild(flash);
  const timer = setTimeout(() => flash.remove(), 1400);
  timer.unref?.();
}

function recordBuyActivity(mint, atMs, baseline) {
  const now = Date.now();
  if (baseline || !BASE58.test(mint) || atMs < now - 5000 || atMs > now + 1000) return;
  let activity = recentBuysByMint.get(mint);
  if (!activity) activity = { times: [], timer: null };
  if (activity.timer) clearTimeout(activity.timer);
  activity.times = activity.times.filter((time) => time + BUY_ACTIVITY_WINDOW_MS > now);
  activity.times.push(now);
  if (activity.times.length > 32) activity.times.shift();
  recentBuysByMint.delete(mint);
  recentBuysByMint.set(mint, activity);
  while (recentBuysByMint.size > 128) {
    const oldest = recentBuysByMint.keys().next().value;
    clearTimeout(recentBuysByMint.get(oldest).timer);
    recentBuysByMint.delete(oldest);
  }
  scheduleBuyActivityExpiry(mint, activity);
  renderBuyActivity(mint);
  for (const card of visibleCardsByMint.get(mint) ?? []) {
    if (card.isConnected) flashBuy(card);
  }
}

function updateTrackedLabels(raw) {
  const next = new Set((Array.isArray(raw) ? raw : []).map(normalizeLabel).filter(Boolean));
  const changed = next.size !== trackedLabels.size || [...next].some((label) => !trackedLabels.has(label));
  trackedLabels = next;
  if (changed) {
    for (const activity of recentBuysByMint.values()) clearTimeout(activity.timer);
    recentBuysByMint.clear();
    for (const flash of document.querySelectorAll(".ipv2-buy-flash")) flash.remove();
    needsAxiomBaseline = true;
  } else if (!tradeFeedReady) {
    needsAxiomBaseline = true;
  }
}
function updateConvergenceSettings(raw) {
  const windowMs = Number(raw?.windowMs);
  const people = Number(raw?.minDistinctIdentities);
  convergenceWindowMs = Number.isFinite(windowMs) ? Math.max(100, Math.min(60_000, windowMs)) : 5000;
  convergencePeople = Number.isFinite(people) ? Math.max(2, Math.min(20, Math.trunc(people))) : 2;
}

function formatIndividualityAge(ms) {
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 90) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

function latestIndividualityAge(rows) {
  const timeOf = globalThis.IPV2Individuality?.timeOf;
  if (typeof timeOf !== "function") return "";
  for (const row of rows ?? []) {
    const time = timeOf(row);
    if (time?.ms) return formatIndividualityAge(time.ms);
  }
  return "";
}

function individualityTitle(model) {
  switch (model?.status) {
    case "GREEN": return "Свежая монета";
    case "YELLOW": return "Название уже использовалось";
    case "RED_IMAGE": return "Картинка уже использовалась";
    case "RED_REPLAY": return "Повтор названия и картинки";
    case "PENDING": return "Проверяем индивидуальность";
    default: return "История недоступна";
  }
}

function individualityDetails(model) {
  if (!model || model.status === "PENDING") return "Проверяем историю…";
  const imageAge = latestIndividualityAge(model.imageRows);
  const nameAge = latestIndividualityAge(model.nameRows);
  const replayAge = latestIndividualityAge(model.replayRows);
  const image = model.imageCount === null ? "Image · неизвестно"
    : model.imageCount > 0 ? `Image · reused ${model.imageCount}×${imageAge ? ` · ${imageAge}` : ""}`
    : "Image · unique";
  const name = model.nameCount === null ? "Name · неизвестно"
    : model.nameCount > 0 ? `Name · seen ${model.nameCount}×${nameAge ? ` · ${nameAge}` : ""}`
    : "Name · unique";
  const replay = model.replayCount === null ? "Replay · неизвестно"
    : model.replayCount > 0 ? `Replay · ${model.replayCount}×${replayAge ? ` · ${replayAge}` : ""}`
    : "Replay · none";
  return `${individualityTitle(model)}\n${image}\n${name}\n${replay}`;
}

function ensureIndividualityPopover() {
  if (individualityPopover?.isConnected) return individualityPopover;
  individualityPopover = document.createElement("div");
  individualityPopover.className = "ipv2-individuality-popover";
  individualityPopover.setAttribute("role", "tooltip");
  document.body.appendChild(individualityPopover);
  return individualityPopover;
}

function hideIndividualityPopover() {
  individualityPopoverMarker = null;
  if (!individualityPopover) return;
  individualityPopover.classList.remove("show");
  individualityPopover.textContent = "";
}

function showIndividualityPopover(marker) {
  if (!marker?.isConnected || !/\/pulse(?:\/|$)/i.test(location.pathname)) {
    hideIndividualityPopover();
    return;
  }
  const mint = marker.dataset.mint;
  const model = cachedIndividuality(mint) ?? marker.__ipv2PreviewModel;
  const tip = ensureIndividualityPopover();
  individualityPopoverMarker = marker;
  tip.textContent = individualityDetails(model);
  const rect = marker.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - 276, rect.right + 7))}px`;
  tip.style.top = `${Math.max(8, Math.min(window.innerHeight - 110, rect.top - 2))}px`;
  tip.classList.add("show");
}

function individualityStatusMeta(status) {
  switch (status) {
    case "GREEN": return { symbol: "✓", aria: "Свежая монета" };
    case "YELLOW": return { symbol: "≈", aria: "Название уже использовалось" };
    case "RED_IMAGE": return { symbol: "!", aria: "Картинка уже использовалась" };
    case "RED_REPLAY": return { symbol: "↻", aria: "Повтор названия и картинки" };
    case "UNKNOWN": return { symbol: "?", aria: "История недоступна" };
    default: return { symbol: "", aria: "Проверяем индивидуальность" };
  }
}

function individualityAnchor(card, mint) {
  const image = tokenImageElement(card, mint);
  if (!image) return card;
  for (let node = image.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
    const classes = String(node.className ?? "");
    if (/(?:^|\s)relative(?:\s|$)/.test(classes)) return node;
    if (node === card) break;
  }
  const fallback = image.parentElement ?? card;
  fallback.classList.add("ipv2-individuality-host");
  return fallback;
}

function wireIndividualityHover(marker) {
  if (individualityHoverWired.has(marker)) return;
  individualityHoverWired.add(marker);
  marker.addEventListener("mouseenter", () => showIndividualityPopover(marker), { passive: true });
  marker.addEventListener("mouseleave", hideIndividualityPopover, { passive: true });
  marker.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    hideIndividualityPopover();
  });
  marker.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
}

function renderIndividualityMarker(card, mint, model) {
  let marker = card.querySelector(".ipv2-individuality-marker");
  if (marker && marker.dataset.mint !== mint) {
    if (individualityPopoverMarker === marker) hideIndividualityPopover();
    marker.remove();
    marker = null;
  }
  const anchor = individualityAnchor(card, mint);
  if (!marker) {
    marker = document.createElement("span");
    marker.className = "ipv2-individuality-marker";
    marker.dataset.mint = mint;
    marker.setAttribute("role", "status");
    anchor.appendChild(marker);
    wireIndividualityHover(marker);
  } else if (marker.parentElement !== anchor) {
    anchor.appendChild(marker);
  }

  const status = model?.status ?? "PENDING";
  const previous = marker.dataset.status;
  const meta = individualityStatusMeta(status);
  marker.dataset.status = status;
  marker.className = `ipv2-individuality-marker ipv2-individuality-${status.toLowerCase().replace("_", "-")}`;
  marker.textContent = meta.symbol;
  marker.setAttribute("aria-label", meta.aria);
  marker.title = meta.aria;
  marker.__ipv2PreviewModel = model;
  if (model?.lookupLatencyMs != null) marker.dataset.latencyMs = String(model.lookupLatencyMs);
  else delete marker.dataset.latencyMs;
  if (previous === "PENDING" && status === "GREEN") {
    marker.classList.add("ipv2-individuality-green-arrived");
    setTimeout(() => marker.classList.remove("ipv2-individuality-green-arrived"), 450);
  }
  if (individualityPopoverMarker === marker) showIndividualityPopover(marker);
}

function decorateIndividuality(card, mint, stage) {
  if (!individualityEnabled || !["NEW_PAIR", "FINAL_STRETCH", "MIGRATED"].includes(stage)) {
    const marker = card.querySelector(".ipv2-individuality-marker");
    if (individualityPopoverMarker === marker) hideIndividualityPopover();
    marker?.remove();
    return;
  }
  const name = tokenNameForCard(card, mint);
  const nativeCount = nativeImageReuseCount(card, mint);
  const cached = cachedIndividuality(mint);
  let model = cached;
  if ((!model || model.status === "UNKNOWN") && Number(nativeCount) > 0) {
    model = {
      ...(model ?? {}),
      mint,
      name,
      status: "RED_IMAGE",
      imageOk: true,
      imageCount: Math.max(Number(nativeCount), Number(model?.imageCount ?? 0)),
      nameCount: model?.nameCount ?? null,
      replayCount: model?.replayCount ?? null,
      imageRows: model?.imageRows ?? [],
      nameRows: model?.nameRows ?? [],
      replayRows: model?.replayRows ?? [],
    };
  }
  if (!model) model = { mint, name, status: "PENDING", imageCount: null,
    nameCount: null, replayCount: null, imageRows: [], nameRows: [], replayRows: [] };
  renderIndividualityMarker(card, mint, model);
  if (!cached && !individualityInFlight.has(mint)) {
    void scheduleIndividualityLookup(mint, name, stage);
  }
}

function decorate(card, mint, stage) {
  let host = card.querySelector(":scope > .ipv2-badges");
  if (host && host.dataset.mint !== mint) {
    if (popoverCard === card) hidePopover();
    card.querySelector(":scope > .ipv2-buy-flash")?.remove();
    host.remove(); host = null;
  }
  if (!host) {
    host = document.createElement("div");
    host.className = "ipv2-badges";
    card.appendChild(host);
  }
  const view = model({ ...states[mint], mint });
  const buyCount = recentBuyCount(mint);
  const signature = JSON.stringify([mint, stage, view.cls, view.detail, view.text,
    view.convergence, view.devQualified, view.devMigrated, view.devHistoryCount,
    view.devThreshold, view.devCoverage, buyCount]);
  card.classList.toggle("ipv2-entry-border", view.count > 0 && !view.convergence);
  card.classList.toggle("ipv2-convergence-border", view.convergence);
  card.classList.toggle("ipv2-dev-border", view.devQualified && !view.devMigrated);
  card.classList.toggle("ipv2-dev-migrated-border", view.devMigrated);
  wireHover(card);
  if (host.dataset.renderSignature === signature) return;
  host.dataset.renderSignature = signature;
  host.dataset.mint = mint;
  host.dataset.stage = stage;
  host.dataset.detail = view.detail;
  host.className = `ipv2-badges ipv2-${view.cls}`;
  host.replaceChildren();
  const badge = document.createElement("span");
  badge.className = "ipv2-badge";
  badge.textContent = view.text;
  host.appendChild(badge);
  if (view.devQualified) {
    const marker = document.createElement("span");
    marker.className = "ipv2-dev-marker";
    marker.textContent = `DEV ${view.devHistoryCount}/${view.devHistoryCount}`;
    marker.title = `Последние ${view.devHistoryCount} монет дева достигли ≥ $${Math.round(view.devThreshold).toLocaleString("en-US")}\n${devStatsText(view)}`;
    host.appendChild(marker);
  }
  if (view.devMigrated) {
    const marker = document.createElement("span");
    marker.className = "ipv2-dev-migration-marker";
    marker.textContent = "DEV ↗";
    marker.title = `Предыдущая монета этого дева мигрировала\n${devStatsText(view)}`;
    host.appendChild(marker);
  }
  if (buyCount) {
    const activity = document.createElement("span");
    activity.className = "ipv2-buy-activity";
    activity.textContent = `⚡ ${buyCount}/10с`;
    activity.title = `${buyCount} покупок отслеживаемых кошельков за последние 10 секунд`;
    host.appendChild(activity);
  }
  if (popoverCard === card) showPopover(card);
}

function scan() {
  queued = false;
  if (!pulseEnabled) return;
  if (!/\/pulse(?:\/|$)/i.test(location.pathname)) hidePopover();
  ensureFilterButton();
  const selector = [
    "a[href]", ...ATTRS.map((attr) => `[${attr}]`),
    '[aria-label*="copy" i]', '[title*="copy" i]',
  ].join(",");
  const rows = new Map();
  for (const button of document.querySelectorAll("button")) {
    const quote = String(button.textContent ?? "").match(/\bSOL\s*\$\s*(\d{2,4}(?:\.\d+)?)/i);
    if (quote && Number(quote[1]) >= 20 && Number(quote[1]) <= 1000 &&
        !solQuoteInFlight && Date.now() - lastQuoteAttemptMs >= 1000 &&
        Math.abs(Number(quote[1]) - (lastSolUsd ?? 0)) >= 0.05) {
      const value = Number(quote[1]);
      solQuoteInFlight = true;
      lastQuoteAttemptMs = Date.now();
      chrome.runtime.sendMessage({ type: "PULSE_SOL_USD", value })
        .then((reply) => { if (reply?.ok) lastSolUsd = value; })
        .catch(() => {})
        .finally(() => { solQuoteInFlight = false; });
    }
    if (!nativeQuickBuy(button)) continue;
    const located = cardForQuickBuy(button);
    if (!located) continue;
    // Axiom may render the column heading outside the card's ancestor chain.
    // The native Quick Buy plus matching short/full mint still identifies the
    // card; stage is display metadata and must not suppress the entry count.
    const stage = stageFor(located.card) ?? "PULSE";
    rows.set(located.card, { mints: new Set([located.mint]), stage });
  }
  for (const node of document.querySelectorAll(selector)) {
    const mint = mintFromNode(node);
    if (!mint) continue;
    const card = cardFor(node);
    const stage = card ? stageFor(card) : null;
    if (!card || !stage || [...rows.keys()].some((rowCard) => rowCard.contains(node))) continue;
    const row = rows.get(card) ?? { mints: new Set(), stage };
    row.mints.add(mint);
    if (row.stage !== stage) row.stage = null;
    rows.set(card, row);
  }

  const live = new Set();
  visibleCardsByMint.clear();
  for (const [card, row] of rows) {
    if (!row.stage || row.mints.size !== 1) continue;
    const mint = [...row.mints][0];
    const linkedMints = mintLinksInside(card);
    const matched = matchingMint(card);
    if ((matched && matched !== mint) || (!matched && linkedMints.size > 1)) continue;
    live.add(card);
    if (!visibleCardsByMint.has(mint)) visibleCardsByMint.set(mint, new Set());
    visibleCardsByMint.get(mint).add(card);
    rememberCard(mint, card);
    decorate(card, mint, row.stage);
    decorateIndividuality(card, mint, row.stage);
    card.classList.toggle("ipv2-card-hidden", !virtualWrapper(card) && filterEntriesOnly && model({ ...states[mint], mint }).count === 0);
  }
  for (const old of document.querySelectorAll(".ipv2-badges")) {
    if (!old.parentElement?.isConnected || !live.has(old.parentElement)) {
      old.parentElement?.classList.remove("ipv2-entry-border");
      old.parentElement?.classList.remove("ipv2-convergence-border");
      old.parentElement?.classList.remove("ipv2-dev-border", "ipv2-dev-migrated-border");
      old.parentElement?.classList.remove("ipv2-card-hidden");
      old.remove();
    }
  }
  for (const marker of document.querySelectorAll(".ipv2-individuality-marker")) {
    const mint = marker.dataset.mint;
    const cards = visibleCardsByMint.get(mint);
    const current = Boolean(cards && [...cards].some((card) => card.contains(marker)));
    if (!marker.isConnected || !current) {
      if (individualityPopoverMarker === marker) hideIndividualityPopover();
      marker.remove();
    }
  }
  if (popoverCard && (!popoverCard.isConnected || !live.has(popoverCard))) hidePopover();
  const visibleMints = [...visibleCardsByMint.keys()];
  const nextVisible = [...visibleMints].sort().join(",");
  if (nextVisible !== visibleMintSignature) {
    visibleMintSignature = nextVisible;
    chrome.runtime.sendMessage({ type: "PULSE_VISIBLE_MINTS", mints: visibleMints }).catch(() => {});
  }
  if (devEnabled && document.visibilityState !== "hidden") for (const mint of visibleMints) {
    const card = [...(visibleCardsByMint.get(mint) ?? [])].find((item) => item.isConnected);
    void scheduleAxiomDevLookup(mint, card ? tokenNameForCard(card, mint) : "");
  }
  layoutVirtualLists();
  if (needsAxiomBaseline) {
    needsAxiomBaseline = false;
    baselineTrades();
  }
}

function queue() {
  if (!pulseEnabled) return;
  if (queued) return;
  queued = true;
  requestAnimationFrame(scan);
}

function renderMint(mint) {
  if (!pulseEnabled) return;
  for (const card of visibleCardsByMint.get(mint) ?? []) {
    if (!card.isConnected) continue;
    const stage = card.querySelector(":scope > .ipv2-badges")?.dataset.stage ?? "PULSE";
    decorate(card, mint, stage);
    card.classList.toggle("ipv2-card-hidden", !virtualWrapper(card) && filterEntriesOnly &&
      model({ ...states[mint], mint }).count === 0);
  }
  if (filterEntriesOnly) layoutVirtualLists(mint);
}

function renderIndividualityMint(mint) {
  if (!pulseEnabled) return;
  for (const card of visibleCardsByMint.get(mint) ?? []) {
    if (!card.isConnected || matchingMint(card) !== mint) continue;
    const stage = card.querySelector(":scope > .ipv2-badges")?.dataset.stage ?? "PULSE";
    decorateIndividuality(card, mint, stage);
  }
}

function setPulseEnabled(enabled) {
  if (pulseEnabled === enabled) return;
  pulseEnabled = enabled;
  if (enabled) {
    needsAxiomBaseline = true;
    queue();
    return;
  }
  hidePopover();
  hideIndividualityPopover();
  filterButton?.remove();
  filterButton = null;
  const previousFilter = filterEntriesOnly;
  filterEntriesOnly = false;
  layoutVirtualLists();
  filterEntriesOnly = previousFilter;
  for (const card of document.querySelectorAll(
    ".ipv2-entry-border,.ipv2-convergence-border,.ipv2-dev-border,.ipv2-dev-migrated-border,.ipv2-card-hidden")) {
    card.classList.remove("ipv2-entry-border", "ipv2-convergence-border",
      "ipv2-dev-border", "ipv2-dev-migrated-border", "ipv2-card-hidden");
  }
  for (const node of document.querySelectorAll(".ipv2-badges,.ipv2-buy-flash,.ipv2-individuality-marker")) node.remove();
  for (const activity of recentBuysByMint.values()) clearTimeout(activity.timer);
  recentBuysByMint.clear();
  visibleCardsByMint.clear();
  visibleMintSignature = "";
  tradeFeedReady = false;
  needsAxiomBaseline = true;
}

function ownNode(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  return Boolean(element?.closest?.(".ipv2-badges,.ipv2-buy-flash,.ipv2-popover,.ipv2-filter-button,.ipv2-individuality-marker,.ipv2-individuality-popover"));
}

function insideKnownCard(node) {
  for (let parent = node?.parentElement, depth = 0; parent && depth < 10; parent = parent.parentElement, depth += 1) {
    if (parent.querySelector?.(":scope > .ipv2-badges")) return true;
  }
  return false;
}

function cardStructureChanged(node) {
  if (node.nodeType !== 1) return false;
  if (node.matches?.(".ipv2-badges") || node.querySelector?.(".ipv2-badges")) return true;
  if (node.matches?.("button") && nativeQuickBuy(node)) return true;
  for (const button of node.querySelectorAll?.("button") ?? []) {
    if (nativeQuickBuy(button)) return true;
  }
  const tokenChild = 'button,a[href],img[src],[data-mint],[data-token-address]';
  if ((node.matches?.(tokenChild) || node.querySelector?.(tokenChild)) && insideKnownCard(node)) return true;
  return Boolean(node.matches?.('[role="row"],[data-row-key],[data-testid*="card"],article,li') &&
    node.querySelector?.('a[href], [data-mint], [data-token-address]'));
}

function mutationNeedsScan(records) {
  if (!pulseEnabled) return false;
  for (const record of records) {
    if (ownNode(record.target)) continue;
    if (record.type === "attributes") {
      if (record.target.matches?.('a[href*="/meme/"]') && tradeRowFor(record.target)) continue;
      if (["data-stage", "data-column"].includes(record.attributeName) ||
          insideKnownCard(record.target) ||
          record.target.matches?.("button") && nativeQuickBuy(record.target) ||
          cardFor(record.target)) return true;
      continue;
    }
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (ownNode(node)) continue;
      if (node.nodeType === 1) {
        const tradeLink = node.matches?.('a[href*="/meme/"]') ? node : node.querySelector?.('a[href*="/meme/"]');
        if (tradeLink && tradeRowFor(tradeLink) &&
            !Array.from(node.querySelectorAll?.("button") ?? []).some(nativeQuickBuy)) continue;
      }
      if (cardStructureChanged(node)) return true;
      // Axiom replaces price and age text frequently. Only text inside a
      // button can change a Quick Buy or shortened mint locator.
      if (record.target.closest?.("button")) return true;
    }
  }
  return false;
}

function applyInfDiag(diag) {
  if (!diag || typeof diag !== "object") return;
  try { document.documentElement.dataset.ipv2InfDiag = JSON.stringify(diag); } catch {}
}

function applyMintRender(mint, state) {
    if (!pulseEnabled) return;
    if (!mint || !state) return;
    if (filterEntriesOnly) {
      const old = states[mint];
      const incoming = state;
      const identities = [...(incoming.entryIdentities ?? [])];
      const labels = [...(incoming.entryLabels ?? [])];
      for (let i = 0; i < (old?.entryIdentities?.length ?? 0); i += 1) {
        if (identities.includes(old.entryIdentities[i])) continue;
        identities.push(old.entryIdentities[i]);
        labels.push(old.entryLabels?.[i] ?? old.entryIdentities[i]);
      }
      states[mint] = { ...incoming, entryIdentities: identities, entryLabels: labels,
        entryCount: identities.length,
        axiomEntryTimesMs: { ...old?.axiomEntryTimesMs, ...incoming.axiomEntryTimesMs },
        convergence: incoming.convergence ?? old?.convergence ?? null };
    } else states[mint] = state;
    renderMint(mint);
}
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "PULSE_INF_DIAG") {
    applyInfDiag(message.infDiag);
    return;
  }
  if (message.type === "PULSE_RENDER_MINT") {
    applyInfDiag(message.infDiag);
    applyMintRender(message.mint, message.state);
    return;
  }
  if (message.type === "PULSE_RENDER_DEV_BATCH") {
    for (const [mint, state] of Object.entries(message.states ?? {})) applyMintRender(mint, state);
    return;
  }
  if (message.type !== "PULSE_RENDER") return;
  applyInfDiag(message.infDiag);
  states = message.states ?? {};
  health = message.health ?? health;
  filterEntriesOnly = Boolean(message.settings?.filterEntriesOnly);
  devEnabled = message.settings?.devEnabled === true;
  setIndividualityEnabled(message.settings?.individualityEnabled !== false);
  updateConvergenceSettings(message.settings);
  updateTrackedLabels(message.trackedLabels);
  setPulseEnabled(message.settings?.enabled === true);
  syncDirectFeedConfig(message.settings, message.directFeed);
  queue();
});
chrome.runtime.sendMessage({ type: "PULSE_GET" }).then((snapshot) => {
  applyInfDiag(snapshot?.infDiag);
  for (const [key, mint] of Object.entries(snapshot?.cardRoutes ?? {})) rememberCardKey(cardRoutes, key, mint);
  for (const [key, mint] of Object.entries(snapshot?.cardImages ?? {})) rememberCardKey(cardImages, key, mint);
  states = snapshot?.states ?? {};
  health = snapshot?.health ?? health;
  filterEntriesOnly = Boolean(snapshot?.settings?.filterEntriesOnly);
  devEnabled = snapshot?.settings?.devEnabled === true;
  setIndividualityEnabled(snapshot?.settings?.individualityEnabled !== false);
  updateConvergenceSettings(snapshot?.settings);
  updateTrackedLabels(snapshot?.trackedLabels);
  setPulseEnabled(snapshot?.settings?.enabled === true);
  syncDirectFeedConfig(snapshot?.settings, snapshot?.directFeed, true);
  queue();
}).catch(() => {});

// A live page must prove that its content script still belongs to the current
// extension context. After an unpacked-extension reload Chrome leaves the old
// page visible, but its old script can no longer send trades to the worker.
function heartbeat() {
  syncDirectFeedConfig({ directFeedEnabled }, { wallets: directFeedWallets });
  const pageReady = pulseEnabled && tradeFeedReady && Boolean(document.querySelector('a[href*="/meme/"]'));
  try {
    chrome.runtime.sendMessage({ type: "PULSE_AXIOM_HEARTBEAT", pageReady })
      .then((response) => {
        if (response?.settings) {
          filterEntriesOnly = Boolean(response.settings.filterEntriesOnly);
          devEnabled = response.settings.devEnabled === true;
          setIndividualityEnabled(response.settings.individualityEnabled !== false);
          updateConvergenceSettings(response.settings);
          updateTrackedLabels(response.trackedLabels);
          setPulseEnabled(response.settings.enabled === true);
        }
        if (response?.directFeed) {
          syncDirectFeedConfig(response.settings ?? { directFeedEnabled }, response.directFeed, true);
        }
        if (pulseEnabled) queue();
      }).catch(() => {});
  } catch {}
  if (devEnabled && document.visibilityState !== "hidden") for (const mint of visibleCardsByMint.keys()) {
    const card = [...(visibleCardsByMint.get(mint) ?? [])].find((item) => item.isConnected);
    void scheduleAxiomDevLookup(mint, card ? tokenNameForCard(card, mint) : "");
  }
}
heartbeat();
const heartbeatTimer = setInterval(heartbeat, 5000);
heartbeatTimer.unref?.();
addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") {
    queue();
    heartbeat();
  }
}, { passive: true });

new MutationObserver((records) => {
  if (!pulseEnabled) return;
  observeTrades(records);
  if (mutationNeedsScan(records)) queue();
}).observe(document.documentElement, {
  subtree: true,
  childList: true,
  attributes: true,
  attributeFilter: [
    "href", "src", "data-stage", "data-column", "data-mint",
    "data-token-address", "data-address", "data-ca", "data-token",
    "aria-label", "title",
  ],
});

addEventListener("popstate", () => {
  hidePopover(); hideIndividualityPopover();
  syncDirectFeedConfig({ directFeedEnabled }, { wallets: directFeedWallets }, true);
  queue();
});
addEventListener("pageshow", () => {
  hidePopover(); hideIndividualityPopover();
  syncDirectFeedConfig({ directFeedEnabled }, { wallets: directFeedWallets }, true);
  queue();
});
addEventListener("scroll", (event) => {
  const target = event.target;
  if (target === document || target === window ||
      target?.closest?.(".ipv2-compact-list") ||
      target?.querySelector?.(".ipv2-compact-list,.ipv2-badges")) queue();
}, true);

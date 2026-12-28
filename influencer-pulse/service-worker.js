import { AlertEngine } from "./runtime-core.js";
import { validateAxiomWallets } from "./roster-import.js";
import { addObservedBuy } from "./entry-counter.js";
import { DEFAULT_LABELS } from "./default-labels.js";
import { qualifyDevHistory } from "./dev-verdict.js";

const DEFAULTS = {
  enabled: true,
  directFeedEnabled: true,
  filterEntriesOnly: false,
  serverInfEnabled: false,
  individualityEnabled: true,
  singleEntryEnabled: false,
  convergenceEnabled: true,
  selectedWalletAddress: "",
  openConvergenceTab: false,
  convergenceOpenMode: "NEW_TAB",
  minDistinctIdentities: 2,
  windowMs: 5000,
  devEnabled: false,
  historyN: 3,
  minPeakMarketCapUsd: 15000,
  requiredGoodCount: "ALL",
  singleSound: true,
  convergenceSound: true,
};

const MAX_STATES = 2000;
const MAX_CARD_KEYS = 4000;
const MAX_PENDING_TRADES = 512;
const MAX_LIVE_SIGNAL_AGE_MS = 15_000;
const DIRECT_DOM_GRACE_MS = 300;
const MAX_PENDING_DOM_FALLBACKS = 2048;
const CONVERGENCE_OPEN_DEDUPE_MS = 30_000;
const MAX_INF_TOKEN_AGE_MS = 3 * 86_400_000;
const INF_AGE_PENDING_TTL_MS = 30_000;
const MAX_PENDING_INF_AGE_EVENTS = 512;
const INF_FEED_URL = "wss://relay.example.com/influencer-pulse-v2";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let settings = { ...DEFAULTS };
let states = {};
let stateOrder = [];
let axiomStates = {};
let axiomStateOrder = [];
let axiomCardRoutes = {};
let axiomCardImages = {};
let axiomPendingTrades = [];
let axiomRouteAlerts = {};
let visibleMints = new Set();
const mintAgeByMint = new Map();
const pendingInfAgeEvents = new Map();
let ageSuppressedEvents = 0;
let axiomSolUsd = 78;
let devStates = {};
let devStateOrder = [];
let devGeneration = 0;
let devRenderTimer = null;
const pendingDevRenders = new Set();
const pendingDomFallbacks = new Map();
const recentConvergenceOpens = new Map();
let health = { connection: "stopped", source: "Pulse feed", reconnects: 0, sync: "SYNC", holdBaselineExact: false };
let signals = [];
let soundedKeys = [];
let soundedSet = new Set();
let socket = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let generation = 0;
let wireQueue = Promise.resolve();
let alerts = new AlertEngine(settings);
let rosterRows = null;
let rosterLabelSet = new Set();
let rosterReady = false;
let rosterSummary = { wallets: 107, identities: 105, status: "DEFAULT" };
let directFeedLeaderTabId = null;
let directFeedLeaderLeaseAtMs = 0;

const INF_DIAG_MAX = 1000;
const INF_DIAG_MATURE_MS = 10_000;
const infDiagStartedAtMs = Date.now();
const infDiagHelius = new Map();
const infDiagAxiom = new Map();

function trimStates() {
  while (stateOrder.length > MAX_STATES) {
    const oldest = stateOrder.shift();
    if (!oldest) continue;
    if (visibleMints.has(oldest)) {
      stateOrder.push(oldest);
      continue;
    }
    delete states[oldest];
  }
}
function putState(mint, state) {
  const key = String(mint ?? "");
  if (!key) return;
  const previous = states[key];
  const index = stateOrder.indexOf(key);
  if (index >= 0) stateOrder.splice(index, 1);
  stateOrder.push(key);
  states[key] = {
    ...state,
    entryIdentities: state.entryIdentities ?? previous?.entryIdentities ?? [],
    entryLabels: state.entryLabels ?? previous?.entryLabels ?? [],
    entryCount: state.entryCount ?? previous?.entryCount ?? 0,
  };
  trimStates();
}

function recordEntry(event) {
  const mint = String(event?.mint ?? "");
  const next = addObservedBuy(states[mint], event);
  if (!next) return false;
  putState(mint, next);
  return true;
}
function resetStateOrder() {
  stateOrder = Object.keys(states);
  trimStates();
}
function normalizeLabel(value) {
  return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function isPulseUrl(value) {
  return /^https:\/\/axiom\.trade\/pulse(?:[/?#]|$)/.test(String(value ?? ""));
}

function assignDirectFeedLeader(tabId, reason = "CLAIM") {
  if (!Number.isInteger(tabId) || tabId < 0) return directFeedLeaderTabId;
  const changed = directFeedLeaderTabId !== tabId;
  directFeedLeaderTabId = tabId;
  directFeedLeaderLeaseAtMs = Date.now();
  if (changed) {
    health = {
      ...health,
      directFeed: settings.directFeedEnabled === true ? "connecting" : "off",
      directFeedReason: settings.directFeedEnabled === true ? reason : null,
      source: settings.directFeedEnabled === true ? "Axiom direct · waiting" : "Axiom Trades · local",
    };
    flushDomFallbacks();
  }
  return directFeedLeaderTabId;
}

function claimDirectFeedLeader(tabId, pageUrl, nowMs = Date.now()) {
  if (settings.enabled !== true || settings.directFeedEnabled !== true || !isPulseUrl(pageUrl)) {
    return directFeedLeaderTabId;
  }
  if (!Number.isInteger(directFeedLeaderTabId)) {
    return assignDirectFeedLeader(tabId, "LEADER_CLAIM");
  }
  if (directFeedLeaderTabId === tabId) directFeedLeaderLeaseAtMs = nowMs;
  return directFeedLeaderTabId;
}

function directFeedSenderIsLeader(sender, reason = "DIRECT_ACTIVITY") {
  const tabId = sender?.tab?.id;
  const pageUrl = String(sender?.url ?? sender?.tab?.url ?? "");
  if (!Number.isInteger(tabId) || tabId < 0 || !isPulseUrl(pageUrl) ||
      settings.enabled !== true || settings.directFeedEnabled !== true) {
    return false;
  }
  if (!Number.isInteger(directFeedLeaderTabId)) assignDirectFeedLeader(tabId, reason);
  if (directFeedLeaderTabId !== tabId) return false;
  directFeedLeaderLeaseAtMs = Date.now();
  return true;
}

function directFeedHealthy() {
  return settings.enabled === true && settings.directFeedEnabled === true &&
    Number.isInteger(directFeedLeaderTabId) && health.directFeed === "open";
}

function runDomFallback(task) {
  try {
    const value = task();
    if (value?.catch) value.catch(() => {});
  } catch {}
}

function queueDomFallback(task) {
  if (!directFeedHealthy() || pendingDomFallbacks.size >= MAX_PENDING_DOM_FALLBACKS) {
    return false;
  }
  const timer = setTimeout(() => {
    const queued = pendingDomFallbacks.get(timer);
    pendingDomFallbacks.delete(timer);
    if (queued) runDomFallback(queued);
  }, DIRECT_DOM_GRACE_MS);
  timer.unref?.();
  pendingDomFallbacks.set(timer, task);
  return true;
}

function flushDomFallbacks() {
  const queued = [...pendingDomFallbacks.entries()];
  pendingDomFallbacks.clear();
  for (const [timer, task] of queued) {
    clearTimeout(timer);
    runDomFallback(task);
  }
}
function browserLabelForWallet(wallet, fallback) {
  const key = String(wallet ?? "");
  const row = rosterRows?.find((item) => String(item?.trackedWalletAddress ?? "") === key);
  return String(row?.name ?? fallback ?? "").trim().slice(0, 80);
}

function rememberInfDiag(source, event) {
  if (!["HELIUS", "AXIOM"].includes(source)) return;
  const mint = String(event?.mint ?? "");
  const label = source === "HELIUS"
    ? browserLabelForWallet(event?.wallet, event?.label)
    : String(event?.label ?? "").trim().slice(0, 80);
  const identity = normalizeLabel(label);
  if (!BASE58.test(mint) || !identity) return;
  const key = `${mint}\0${identity}`;
  const table = source === "HELIUS" ? infDiagHelius : infDiagAxiom;
  if (table.has(key)) return;
  const observedAtMs = Date.now();
  const rawSourceAt = Number(event?.receivedAtMs ?? event?.atMs);
  const sourceAtMs = Number.isFinite(rawSourceAt) ? rawSourceAt : observedAtMs;
  table.set(key, { mint, label, identity, observedAtMs, sourceAtMs });
  while (table.size > INF_DIAG_MAX) table.delete(table.keys().next().value);
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.round((sorted.length - 1) * p))];
}

function infDiagSnapshot() {
  const now = Date.now();
  const matureBefore = now - INF_DIAG_MATURE_MS;
  const heliusKeys = new Set(infDiagHelius.keys());
  const axiomKeys = new Set(infDiagAxiom.keys());
  const bothKeys = [...heliusKeys].filter((key) => axiomKeys.has(key));
  const heliusOnly = [...heliusKeys].filter((key) =>
    !axiomKeys.has(key) && Number(infDiagHelius.get(key)?.observedAtMs ?? now) <= matureBefore);
  const axiomOnly = [...axiomKeys].filter((key) =>
    !heliusKeys.has(key) && Number(infDiagAxiom.get(key)?.observedAtMs ?? now) <= matureBefore);
  const heliusTransport = [...infDiagHelius.values()]
    .map((row) => row.observedAtMs - row.sourceAtMs)
    .filter((value) => Number.isFinite(value) && value >= 0 && value < 60_000);
  const axiomMinusHelius = bothKeys
    .map((key) => infDiagAxiom.get(key).observedAtMs - infDiagHelius.get(key).observedAtMs)
    .filter(Number.isFinite);
  const sample = (keys, table) => keys.slice(-20).map((key) => {
    const row = table.get(key);
    return { mint: row?.mint, label: row?.label, observedAtMs: row?.observedAtMs };
  });
  return {
    startedAtMs: infDiagStartedAtMs,
    elapsedMs: now - infDiagStartedAtMs,
    matureAfterMs: INF_DIAG_MATURE_MS,
    counts: {
      helius: heliusKeys.size,
      axiom: axiomKeys.size,
      both: bothKeys.length,
      heliusOnly: heliusOnly.length,
      axiomOnly: axiomOnly.length,
    },
    heliusTransportMs: {
      count: heliusTransport.length,
      p50: percentile(heliusTransport, 0.5),
      p90: percentile(heliusTransport, 0.9),
      max: heliusTransport.length ? Math.max(...heliusTransport) : null,
    },
    axiomMinusHeliusMs: {
      count: axiomMinusHelius.length,
      p50: percentile(axiomMinusHelius, 0.5),
      p90: percentile(axiomMinusHelius, 0.9),
      min: axiomMinusHelius.length ? Math.min(...axiomMinusHelius) : null,
      max: axiomMinusHelius.length ? Math.max(...axiomMinusHelius) : null,
    },
    heliusOnlySample: sample(heliusOnly, infDiagHelius),
    axiomOnlySample: sample(axiomOnly, infDiagAxiom),
  };
}

function serverInfHealthy() {
  return socket?.readyState === WebSocket.OPEN &&
    health.connection === "connected" &&
    health.heliusFast === "connected" &&
    health.entrySourceGap !== true &&
    rosterReady;
}
function rememberCardKey(table, key, mint) {
  if (!key || key.length > 300) return false;
  if (Object.hasOwn(table, key)) {
    if (table[key] === mint || table[key] === null) return false;
    table[key] = null; // Shared images are never used to identify a token.
    return true;
  }
  table[key] = mint;
  const keys = Object.keys(table);
  if (keys.length > MAX_CARD_KEYS) delete table[keys[0]];
  return true;
}
function rememberAuthoritativeRoute(pair, mint) {
  if (!BASE58.test(pair) || !BASE58.test(mint)) return false;
  if (axiomCardRoutes[pair] === mint) return false;
  axiomCardRoutes[pair] = mint;
  const keys = Object.keys(axiomCardRoutes);
  if (keys.length > MAX_CARD_KEYS) delete axiomCardRoutes[keys[0]];
  return true;
}
function mintForAxiomTrade(route, images) {
  const candidates = new Set();
  if (route && axiomCardRoutes[route]) candidates.add(axiomCardRoutes[route]);
  for (const image of images) {
    const mint = axiomCardImages[image];
    if (mint) candidates.add(mint);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}
function routeForMint(mint, preferredRoute) {
  const preferred = String(preferredRoute ?? "");
  if (BASE58.test(preferred)) return preferred;
  const pair = Object.entries(axiomCardRoutes).find(([route, value]) => value === mint && route !== mint);
  if (pair) return pair[0];
  return BASE58.test(mint) ? mint : null;
}
function openConvergenceMint(mint, preferredRoute, sourceTabId, force = false) {
  if (!force && !settings.openConvergenceTab) return;
  const route = routeForMint(mint, preferredRoute);
  if (!route) return;
  const now = Date.now();
  const lastOpenedAt = Number(recentConvergenceOpens.get(route) ?? 0);
  if (lastOpenedAt > 0 && now - lastOpenedAt < CONVERGENCE_OPEN_DEDUPE_MS) return;
  recentConvergenceOpens.delete(route);
  recentConvergenceOpens.set(route, now);
  while (recentConvergenceOpens.size > 512) {
    recentConvergenceOpens.delete(recentConvergenceOpens.keys().next().value);
  }
  const url = `https://axiom.trade/meme/${route}`;
  if (settings.convergenceOpenMode === "CURRENT_TAB") {
    if (Number.isInteger(sourceTabId) && sourceTabId >= 0) {
      void chrome.tabs.update(sourceTabId, { url }).catch(() => {});
      return;
    }
    void chrome.tabs.query({}).then((tabs) => {
      const pulseTab = (tabs ?? []).find((tab) =>
        Number.isInteger(tab?.id) &&
        /^https:\/\/axiom\.trade\/pulse(?:[/?#]|$)/.test(String(tab?.url ?? "")));
      if (pulseTab?.id != null) return chrome.tabs.update(pulseTab.id, { url });
    }).catch(() => {});
  } else {
    void chrome.tabs.create({ url, active: true }).catch(() => {});
  }
}
function publishSelectedWalletBuy({ mint, walletAddress, label, atMs, route = null, sourceTabId = null }) {
  const selectedWallet = String(settings.selectedWalletAddress ?? "");
  if (!selectedWallet || walletAddress !== selectedWallet || !BASE58.test(String(mint ?? ""))) return false;
  if (signals.some((signal) => signal.type === "SINGLE_WALLET_BUY" &&
      signal.walletAddress === selectedWallet && signal.mint === mint)) return false;
  const signal = {
    type: "SINGLE_WALLET_BUY",
    mint,
    labels: [String(label ?? "").trim().slice(0, 80) || "Выбранный кошелёк"],
    walletAddress: selectedWallet,
    deltaMs: 0,
    at: Number.isFinite(Number(atMs)) ? Number(atMs) : Date.now(),
    source: "AXIOM",
  };
  signals = [signal, ...signals].slice(0, 100);
  void sound("SINGLE_ENTRY");
  openConvergenceMint(mint, route, sourceTabId, true);
  try {
    void chrome.runtime.sendMessage({ type: "PULSE_SIGNAL_UPDATE",
      signals: signals.filter((row) => ["HELIUS", "AXIOM"].includes(row.source)) }).catch(() => {});
  } catch {}
  return true;
}
function convergenceFromTimes(times, identities, labels, atMs) {
  const windowMs = Math.max(100, Math.min(60_000, Number(settings.windowMs) || 5000));
  const needed = Math.max(2, Math.min(20, Number(settings.minDistinctIdentities) || 2));
  const recent = Object.entries(times).filter(([, time]) => time >= atMs - windowMs && time <= atMs)
    .sort((a, b) => a[1] - b[1]);
  if (recent.length < needed) return null;
  const selected = recent.slice(-needed);
  return { count: needed, deltaMs: selected.at(-1)[1] - selected[0][1],
    labels: selected.map(([key]) => labels[identities.indexOf(key)] ?? key), atMs };
}
function publishAxiomSignals(localSignals, atMs, key) {
  for (const signal of localSignals) {
    signals = [{ ...signal, at: atMs, source: "AXIOM" }, ...signals].slice(0, 100);
    const soundKey = `AXIOM:${signal.type}:${key}`;
    if (!soundedSet.has(soundKey)) {
      soundedSet.add(soundKey);
      soundedKeys.push(soundKey);
      if (soundedKeys.length > 2000) soundedSet.delete(soundedKeys.shift());
      void sound(signal.type);
    }
  }
  if (localSignals.length) {
    try {
      void chrome.runtime.sendMessage({ type: "PULSE_SIGNAL_UPDATE",
        signals: signals.filter((signal) => signal.source === "AXIOM") }).catch(() => {});
    } catch {}
  }
}
function alertPendingRoute(route, atMs, baseline, sourceTabId) {
  const pending = axiomPendingTrades.filter((entry) => entry.route === route);
  const liveEvent = !baseline && Date.now() - atMs <= MAX_LIVE_SIGNAL_AGE_MS;
  if (!liveEvent || !pending.length || serverInfHealthy()) return;
  const alerted = axiomRouteAlerts[route] ?? { single: false, convergence: false };
  const localSignals = [];
  if (settings.singleEntryEnabled && pending.length === 1 && !alerted.single) {
    alerted.single = true;
    localSignals.push({ type: "SINGLE_ENTRY", mint: route, route,
      labels: [pending[0].label], deltaMs: 0 });
  }
  if (settings.convergenceEnabled && !alerted.convergence) {
    const times = Object.fromEntries(pending.map((entry) => [entry.identity, entry.atMs]));
    const identities = pending.map((entry) => entry.identity);
    const labels = pending.map((entry) => entry.label);
    const convergence = convergenceFromTimes(times, identities, labels, atMs);
    if (convergence) {
      alerted.convergence = true;
      localSignals.push({ type: "CONVERGENCE", mint: route, route,
        labels: convergence.labels, deltaMs: convergence.deltaMs });
      openConvergenceMint(route, route, sourceTabId);
    }
  }
  if (!localSignals.length) return;
  axiomRouteAlerts[route] = alerted;
  const routes = Object.keys(axiomRouteAlerts);
  if (routes.length > MAX_CARD_KEYS) delete axiomRouteAlerts[routes[0]];
  publishAxiomSignals(localSignals, atMs, route);
}
function rememberPendingTrade(message) {
  if (settings.selectedWalletAddress) return false;
  const route = String(message.route ?? "");
  const label = String(message.label ?? "").trim().slice(0, 80);
  const identity = normalizeLabel(label);
  if (!BASE58.test(route) || !identity || !rosterLabelSet.has(identity)) return false;
  const images = [...new Set((Array.isArray(message.images) ? message.images : [])
    .map(String).filter((key) => key.length > 0 && key.length <= 300))].slice(0, 4);
  const now = Date.now();
  const rawAtMs = Number(message.atMs);
  const atMs = Number.isFinite(rawAtMs) && rawAtMs >= now - 86_400_000 && rawAtMs <= now + 1000
    ? rawAtMs : now;
  const mint = mintForAxiomTrade(route, images);
  if (mint) return recordAxiomEntry({ mint, route, label, atMs, baseline: message.baseline });
  if (axiomPendingTrades.some((entry) => entry.route === route && entry.identity === identity)) return false;
  axiomPendingTrades.push({ route, images, label, identity, atMs, baseline: Boolean(message.baseline) });
  if (axiomPendingTrades.length > MAX_PENDING_TRADES) axiomPendingTrades.shift();
  alertPendingRoute(route, atMs, message.baseline, message.sourceTabId);
  return true;
}
function resolvePendingTrades() {
  const remaining = [];
  const changedMints = new Set();
  for (const trade of axiomPendingTrades) {
    const mint = mintForAxiomTrade(trade.route, trade.images);
    if (mint) {
      if (recordAxiomEntry({ mint, route: trade.route, label: trade.label, atMs: trade.atMs,
        baseline: trade.baseline, suppressSignals: true })) {
        changedMints.add(mint);
      }
    } else remaining.push(trade);
  }
  axiomPendingTrades = remaining.slice(-MAX_PENDING_TRADES);
  return changedMints;
}
function recordAxiomEntry(message) {
  const mint = String(message?.mint ?? "");
  const label = String(message?.label ?? "").trim().slice(0, 80);
  const identity = normalizeLabel(label);
  if (!BASE58.test(mint) || !identity || !rosterLabelSet.has(identity)) return false;
  const selectedWallet = String(settings.selectedWalletAddress ?? "");
  const walletAddress = String(message?.walletAddress ?? "");
  if (selectedWallet && walletAddress !== selectedWallet) return false;
  const previous = axiomStates[mint];
  const receivedAtMs = Date.now();
  const rawAtMs = Number(message?.atMs);
  const atMs = Number.isFinite(rawAtMs) && rawAtMs >= receivedAtMs - 86_400_000 &&
    rawAtMs <= receivedAtMs + 1000 ? rawAtMs : receivedAtMs;
  const liveEvent = !message?.baseline && receivedAtMs - atMs <= MAX_LIVE_SIGNAL_AGE_MS;
  const selectedSignal = selectedWallet && liveEvent && !message?.suppressSignals
    ? publishSelectedWalletBuy({ mint, walletAddress, label, atMs,
      route: message.route, sourceTabId: message.sourceTabId })
    : false;
  if (previous?.entryIdentities?.includes(identity)) return Boolean(selectedSignal);
  const next = addObservedBuy(previous, { mint, identity, label }, atMs);
  if (!next) return false;
  const times = { ...(previous?.axiomEntryTimesMs ?? {}), [identity]: atMs };
  next.axiomEntryTimesMs = times;
  const convergence = convergenceFromTimes(times, next.entryIdentities, next.entryLabels, atMs);
  next.convergence = previous?.convergence ?? convergence;
  if (axiomRouteAlerts[message.route]?.convergence) next.axiomAlertedConvergence = true;
  axiomStates[mint] = next;
  const oldIndex = axiomStateOrder.indexOf(mint);
  if (oldIndex >= 0) axiomStateOrder.splice(oldIndex, 1);
  axiomStateOrder.push(mint);
  while (axiomStateOrder.length > MAX_STATES) delete axiomStates[axiomStateOrder.shift()];
  if (selectedWallet) return true;
  const localSignals = [];
  if (liveEvent) rememberInfDiag("AXIOM", { mint, label, atMs });
  const allowFallbackSignals = !serverInfHealthy();
  if (allowFallbackSignals && liveEvent && !message?.suppressSignals && !previous && settings.singleEntryEnabled &&
      !axiomRouteAlerts[message.route]?.single) {
    localSignals.push({ type: "SINGLE_ENTRY", mint, labels: [label], deltaMs: 0 });
  }
  if (allowFallbackSignals && liveEvent && !message?.suppressSignals && settings.convergenceEnabled &&
      !next.axiomAlertedConvergence) {
    if (convergence) {
      next.axiomAlertedConvergence = true;
      localSignals.push({ type: "CONVERGENCE", mint,
        labels: convergence.labels, deltaMs: convergence.deltaMs });
      openConvergenceMint(mint, message.route, message.sourceTabId);
    }
  }
  publishAxiomSignals(localSignals, atMs, mint);
  return true;
}
const save = () => chrome.storage.local.set({
  pulseSettings: settings,
  pulseStates: states,
  pulseAxiomStates: axiomStates,
  pulseAxiomPendingTrades: axiomPendingTrades,
  pulseAxiomRouteAlerts: axiomRouteAlerts,
  pulseHealth: health,
  pulseSignals: signals,
  pulseSoundedKeys: soundedKeys,
  pulseRosterRows: rosterRows,
});

function safeDev(raw) {
  if (!["EXACT", "SNAPSHOT"].includes(raw?.status) || !Array.isArray(raw.retained)) {
    return { status: "UNKNOWN", reason: String(raw?.reason ?? "DEV_HISTORY_UNAVAILABLE"),
      lastPriorMigrated: raw?.lastPriorKnown === true && raw?.lastPriorMigrated === true };
  }
  try {
    const verdict = qualifyDevHistory(raw.retained, settings.minPeakMarketCapUsd, axiomSolUsd);
    return {
      status: raw.status,
      ...verdict,
      coverage: raw.coverage ?? "LIVE",
      devAddress: raw.devAddress ?? null,
      counts: raw.counts && typeof raw.counts === "object" ? raw.counts : null,
    };
  } catch { return { status: "UNKNOWN", reason: "DEV_VERDICT_INVALID" }; }
}
function mergedEntryState(mint) {
  const primary = settings.serverInfEnabled !== false ? (states[mint] ?? null) : null;
  const fallback = axiomStates[mint] ?? null;
  const useFallback = !serverInfHealthy();
  const entryIdentities = [];
  const entryLabels = [];
  const seenIdentities = new Set();
  const primaryLabels = new Set();

  const addPrimary = () => {
    const identities = Array.isArray(primary?.entryIdentities) ? primary.entryIdentities : [];
    const labels = Array.isArray(primary?.entryLabels) ? primary.entryLabels : [];
    for (let i = 0; i < identities.length; i += 1) {
      const identity = String(identities[i] ?? "");
      if (!identity || seenIdentities.has(identity)) continue;
      const label = String(labels[i] ?? identity).slice(0, 80);
      seenIdentities.add(identity);
      primaryLabels.add(normalizeLabel(label));
      entryIdentities.push(identity);
      entryLabels.push(label);
    }
  };
  const addFallback = () => {
    const identities = Array.isArray(fallback?.entryIdentities) ? fallback.entryIdentities : [];
    const labels = Array.isArray(fallback?.entryLabels) ? fallback.entryLabels : [];
    const fallbackLabels = new Set();
    for (let i = 0; i < identities.length; i += 1) {
      const identity = String(identities[i] ?? "");
      const label = String(labels[i] ?? identity).slice(0, 80);
      const normalized = normalizeLabel(label);
      if (!identity || !normalized || seenIdentities.has(identity) ||
          primaryLabels.has(normalized) || fallbackLabels.has(normalized)) continue;
      seenIdentities.add(identity);
      fallbackLabels.add(normalized);
      entryIdentities.push(identity);
      entryLabels.push(label);
    }
  };

  addPrimary();
  if (useFallback) addFallback();
  return {
    ...(useFallback ? (fallback ?? {}) : {}),
    ...(primary ?? {}),
    mint,
    entryIdentities,
    entryLabels,
    entryCount: entryIdentities.length,
    axiomEntryTimesMs: {
      ...(useFallback ? (fallback?.axiomEntryTimesMs ?? {}) : {}),
      ...(primary?.axiomEntryTimesMs ?? {}),
    },
    convergence: primary?.convergence ?? (useFallback ? fallback?.convergence : null) ?? null,
    updatedAtMs: Math.max(Number(primary?.updatedAtMs ?? 0), Number(fallback?.updatedAtMs ?? 0), Date.now()),
  };
}
function mergedState(mint) {
  return { ...mergedEntryState(mint), mint,
    dev: settings.devEnabled ? safeDev(devStates[mint]) : { status: "UNKNOWN", reason: "DEV_DISABLED" } };
}
function mergedStates() {
  const result = {};
  const primaryMints = settings.serverInfEnabled !== false ? Object.keys(states) : [];
  for (const mint of new Set([...primaryMints, ...Object.keys(axiomStates), ...Object.keys(devStates)])) {
    result[mint] = mergedState(mint);
  }
  return result;
}
function resetDevRenderQueue() {
  ++devGeneration;
  if (devRenderTimer) clearTimeout(devRenderTimer);
  devRenderTimer = null;
  pendingDevRenders.clear();
}
function scheduleDevRender(mint) {
  pendingDevRenders.add(mint);
  if (devRenderTimer) return;
  devRenderTimer = setTimeout(async () => {
    devRenderTimer = null;
    const renderGeneration = devGeneration;
    const mints = [...pendingDevRenders].slice(0, 64);
    for (const key of mints) pendingDevRenders.delete(key);
    const next = Object.fromEntries(mints.map((key) => [key, mergedState(key)]));
    try {
      for (const tab of await chrome.tabs.query({ url: "https://axiom.trade/*" })) {
        if (renderGeneration !== devGeneration || !settings.enabled || !settings.devEnabled) break;
        if (tab.id) void chrome.tabs.sendMessage(tab.id,
          { type: "PULSE_RENDER_DEV_BATCH", states: next }).catch(() => {});
      }
    } catch {}
    if (pendingDevRenders.size) scheduleDevRender([...pendingDevRenders][0]);
  }, 16);
}
function directFeedConfig(tabId = null, pageUrl = "") {
  const selectedWallet = String(settings.selectedWalletAddress ?? "");
  const wallets = settings.directFeedEnabled === true && Array.isArray(rosterRows)
    ? rosterRows.filter((row) => !selectedWallet || row.trackedWalletAddress === selectedWallet).map((row) => ({
        trackedWalletAddress: row.trackedWalletAddress,
        name: row.name,
      }))
    : [];
  const baseEnabled = settings.enabled === true && settings.directFeedEnabled === true && wallets.length > 0;
  if (!baseEnabled) {
    return { enabled: false, wallets: [], leaderTabId: null, standby: false };
  }
  const leaderTabId = claimDirectFeedLeader(tabId, pageUrl);
  const pulseTab = isPulseUrl(pageUrl);
  const isLeader = pulseTab && Number.isInteger(tabId) && tabId === leaderTabId;
  return {
    enabled: isLeader,
    wallets: isLeader ? wallets : [],
    leaderTabId: Number.isInteger(leaderTabId) ? leaderTabId : null,
    standby: pulseTab && !isLeader,
  };
}

async function broadcast() {
  for (const tab of await chrome.tabs.query({ url: "https://axiom.trade/*" })) {
    if (tab.id) chrome.tabs.sendMessage(tab.id, { type: "PULSE_RENDER",
      states: mergedStates(), health, settings, infDiag: infDiagSnapshot(),
      directFeed: directFeedConfig(tab.id, tab.url),
      trackedLabels: rosterRows?.map((row) => row.name) ?? DEFAULT_LABELS }).catch(() => {});
  }
}

async function broadcastMint(mint, exceptTabId = null) {
  const state = mergedState(mint);
  for (const tab of await chrome.tabs.query({ url: "https://axiom.trade/*" })) {
    if (tab.id && tab.id !== exceptTabId) chrome.tabs.sendMessage(tab.id,
      { type: "PULSE_RENDER_MINT", mint, state, infDiag: infDiagSnapshot() }).catch(() => {});
  }
}

async function sound(kind, preview = false) {
  if (!preview && ((kind === "SINGLE_ENTRY" && !settings.singleSound) ||
      (kind === "CONVERGENCE" && !settings.convergenceSound))) return;
  try {
    const url = chrome.runtime.getURL("offscreen.html");
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["AUDIO_PLAYBACK"],
        justification: "Play a local read-only Pulse notification",
      });
    }
    await chrome.runtime.sendMessage({ type: "PULSE_SOUND", kind });
  } catch {}
}

function staleAll(reason) {
  for (const [mint, state] of Object.entries(states)) {
    states[mint] = {
      ...state,
      hold: { status: "SYNC", holderCount: null, holders: [], reason },
      dev: { status: "UNKNOWN", qualified: false, retained: [], reason: "DEV_DISABLED" },
      updatedAtMs: Date.now(),
    };
  }
  health = { ...health, sync: "SYNC", holdSync: "SYNC", holdBaselineExact: false, holdReason: reason };
}

function safeState(raw) {
  if (!raw?.mint) return null;
  const status = ["EXACT", "SYNC", "UNKNOWN"].includes(raw?.hold?.status) ? raw.hold.status : "UNKNOWN";
  let hold;
  if (status === "EXACT") {
    const count = Number(raw?.hold?.holderCount);
    hold = Number.isInteger(count) && count >= 0
      ? { ...raw.hold, status: "EXACT", holderCount: count, holders: Array.isArray(raw.hold.holders) ? raw.hold.holders : [] }
      : { status: "UNKNOWN", holderCount: null, holders: [], reason: "INVALID_EXACT_HOLDER_COUNT" };
  } else {
    hold = { ...raw.hold, status, holderCount: null, holders: [] };
  }
  const dev = settings.devEnabled !== false && raw?.dev
    ? raw.dev
    : {
        status: "UNKNOWN",
        qualified: false,
        reason: settings.devEnabled === false ? "DEV_DISABLED" : "DEV_UNAVAILABLE",
        retained: [],
      };
  return { ...raw, mint: String(raw.mint), hold, dev, updatedAtMs: Number(raw.updatedAtMs ?? Date.now()) };
}

function stateForSignal(mint) {
  return states[mint] ?? {
    mint,
    hold: {
      status: "SYNC",
      holderCount: null,
      holders: [],
      reason: health.holdBaselineExact ? "STATE_NOT_QUERIED" : (health.holdReason ?? "STATE_NOT_RECEIVED"),
    },
    dev: { status: "UNKNOWN", qualified: false, retained: [], reason: "DEV_STATE_NOT_RECEIVED" },
    convergence: null,
    updatedAtMs: Date.now(),
  };
}

function tokenAgeVerdict(mint) {
  const row = mintAgeByMint.get(String(mint ?? ""));
  if (!row) return "UNKNOWN";
  const ageText = String(row.ageText ?? "");
  const dayMatch = ageText.match(/^(\d+)d$/);
  if (dayMatch && Number(dayMatch[1]) >= 3) return "OLD";
  const createdAtMs = Number(row.createdAtMs);
  if (!Number.isFinite(createdAtMs) || createdAtMs <= 0) return "UNKNOWN";
  return Date.now() - createdAtMs >= MAX_INF_TOKEN_AGE_MS ? "OLD" : "FRESH";
}

function pendingInfKey(event) {
  return [
    String(event?.mint ?? ""),
    String(event?.wallet ?? ""),
    String(event?.signature ?? ""),
    String(event?.identity ?? event?.label ?? ""),
  ].join(":");
}

function dropMintInfState(mint) {
  delete states[mint];
  delete axiomStates[mint];
  stateOrder = stateOrder.filter((value) => value !== mint);
  axiomStateOrder = axiomStateOrder.filter((value) => value !== mint);
  signals = signals.filter((signal) => signal.mint !== mint);
}

async function processHeliusInfEvent(event) {
  const selectedWallet = String(settings.selectedWalletAddress ?? "");
  if (selectedWallet) {
    if (String(event?.wallet ?? "") !== selectedWallet) return;
    rememberInfDiag("HELIUS", event);
    recordEntry(event);
    const opened = publishSelectedWalletBuy({
      mint: String(event?.mint ?? ""),
      walletAddress: String(event?.wallet ?? ""),
      label: String(event?.label ?? ""),
      atMs: Number(event?.receivedAtMs),
    });
    await broadcastMint(String(event?.mint ?? ""));
    if (opened) scheduleSave();
    return;
  }
  rememberInfDiag("HELIUS", event);
  recordEntry(event);

  for (const signal of alerts.ingest(event)) {
    signals = [{ ...signal, at: Date.now(), source: "HELIUS" }, ...signals].slice(0, 100);
    if (signal.type === "CONVERGENCE") {
      const current = stateForSignal(signal.mint);
      putState(signal.mint, {
        ...current,
        convergence: {
          count: signal.labels.length,
          deltaMs: signal.deltaMs,
          labels: signal.labels,
          atMs: Date.now(),
        },
      });
      openConvergenceMint(signal.mint, null, null);
    }
    const soundKey = `${signal.type}:${signal.mint}`;
    if (!soundedSet.has(soundKey)) {
      soundedSet.add(soundKey);
      soundedKeys.push(soundKey);
      if (soundedKeys.length > 2000) soundedSet.delete(soundedKeys.shift());
      void sound(signal.type);
    }
  }
  await broadcastMint(String(event?.mint ?? ""));
  scheduleSave();
}

function queueHeliusUntilAge(event) {
  const key = pendingInfKey(event);
  if (!key || pendingInfAgeEvents.has(key)) return;
  while (pendingInfAgeEvents.size >= MAX_PENDING_INF_AGE_EVENTS) {
    pendingInfAgeEvents.delete(pendingInfAgeEvents.keys().next().value);
  }
  const timer = setTimeout(() => {
    pendingInfAgeEvents.delete(key);
  }, INF_AGE_PENDING_TTL_MS);
  timer.unref?.();
  pendingInfAgeEvents.set(key, { event, timer });
}

function rememberMintAge(mint, createdAtMs, ageText = "") {
  const key = String(mint ?? "");
  if (!BASE58.test(key)) return "UNKNOWN";
  mintAgeByMint.delete(key);
  mintAgeByMint.set(key, {
    createdAtMs: Number(createdAtMs),
    ageText: String(ageText ?? "").slice(0, 12),
    observedAtMs: Date.now(),
  });
  while (mintAgeByMint.size > MAX_STATES) {
    mintAgeByMint.delete(mintAgeByMint.keys().next().value);
  }

  const verdict = tokenAgeVerdict(key);
  const pending = [...pendingInfAgeEvents.entries()]
    .filter(([, row]) => String(row?.event?.mint ?? "") === key);

  if (verdict === "OLD") {
    ageSuppressedEvents += pending.length;
    for (const [pendingKey, row] of pending) {
      clearTimeout(row.timer);
      pendingInfAgeEvents.delete(pendingKey);
    }
    dropMintInfState(key);
    void broadcastMint(key);
    scheduleSave();
    return verdict;
  }

  if (verdict === "FRESH") {
    for (const [pendingKey, row] of pending) {
      clearTimeout(row.timer);
      pendingInfAgeEvents.delete(pendingKey);
      void processHeliusInfEvent(row.event);
    }
  }
  return verdict;
}

async function handleWire(raw, expectedGeneration) {
  if (expectedGeneration !== generation) return;
  let message;
  try { message = JSON.parse(String(raw)); } catch { return; }

  if (message.type === "ROSTER_ACK") {
    rosterReady = true;
    rosterSummary = { ...message.roster, status: "ACTIVE" };
    health = { ...health, rosterStatus: "ACTIVE", rosterWallets: rosterSummary.wallets,
      rosterIdentities: rosterSummary.identities, heliusFast: "sync",
      holdSync: "SYNC", holdBaselineExact: false };
    await save();
    await broadcast();
    return;
  }
  if (message.type === "ROSTER_ERROR") {
    rosterReady = false;
    rosterSummary = { ...rosterSummary, status: "ERROR" };
    health = { ...health, rosterStatus: "ERROR", rosterError: message.error,
      holdSync: "SYNC", holdBaselineExact: false, holdReason: message.error };
    await save();
    await broadcast();
    return;
  }
  if (["HELLO", "HEALTH", "INF_HEALTH"].includes(message.type)) {
    const remote = message.health ?? {};
    const localReconnects = Number(health.reconnects ?? 0);
    health = {
      ...health,
      connection: "connected",
      source: "Helius selective · server",
      reconnects: localReconnects,
      sourceReconnects: Number(remote.reconnects ?? health.sourceReconnects ?? 0),
      heliusFast: remote.heliusFast ?? health.heliusFast ?? "sync",
      heliusFastConnectedShards: Number(remote.heliusFastConnectedShards ?? health.heliusFastConnectedShards ?? 0),
      heliusFastShards: Number(remote.heliusFastShards ?? health.heliusFastShards ?? 0),
      heliusFastReason: remote.heliusFastReason ?? null,
      entrySourceGap: Boolean(remote.entrySourceGap),
      entrySourceReason: remote.entrySourceReason ?? null,
      fastQueueDepth: Number(remote.fastQueueDepth ?? 0),
      fastInFlight: Number(remote.fastInFlight ?? 0),
      fastOverflowed: Boolean(remote.fastOverflowed),
      serverTimeMs: Number(remote.serverTimeMs ?? health.serverTimeMs ?? 0),
    };
    if (message.roster && !rosterRows) rosterSummary = { ...message.roster, status: "DEFAULT" };
    if (rosterRows && !rosterReady) {
      health = { ...health, rosterStatus: rosterSummary.status };
    }
    await save();
    await broadcast();
    return;
  }
  if (message.type === "PONG") {
    health = { ...health, lastPongMs: Number(message.atMs ?? Date.now()), connection: "connected" };
    await save();
    return;
  }
  if (rosterRows && !rosterReady) return;
  if (settings.serverInfEnabled !== false &&
      ["RESET_STALE", "TOKEN_STATE", "DEV_STATE"].includes(message.type)) return;
  if (message.type === "RESET_STALE") {
    staleAll(message.reason ?? "SOURCE_GAP");
    await save();
    await broadcast();
    return;
  }
  if (message.type === "TOKEN_STATE" && message.state?.mint) {
    const state = safeState(message.state);
    if (!state) return;
    putState(state.mint, state);
    await broadcastMint(state.mint);
    scheduleSave();
    return;
  }
  if (message.type === "DEV_STATE" && message.mint) {
    const mint = String(message.mint);
    putState(mint, {
      ...stateForSignal(mint),
      dev: message.dev ?? { status: "UNKNOWN", qualified: false, retained: [] },
    });
    await broadcastMint(mint);
    scheduleSave();
    return;
  }
  if (message.type !== "INFLUENCER_BUY" || !message.event) return;

  const mint = String(message.event.mint ?? "");
  const ageVerdict = tokenAgeVerdict(mint);
  if (ageVerdict === "OLD") {
    ageSuppressedEvents += 1;
    return;
  }
  if (ageVerdict !== "FRESH") {
    queueHeliusUntilAge(message.event);
    return;
  }
  await processHeliusInfEvent(message.event);
}

let saveTimer = null;
let cardMapSaveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void save();
  }, 200);
}
function scheduleCardMapSave() {
  if (cardMapSaveTimer) return;
  cardMapSaveTimer = setTimeout(() => {
    cardMapSaveTimer = null;
    void chrome.storage.local.set({ pulseAxiomCardRoutes: axiomCardRoutes,
      pulseAxiomCardImages: axiomCardImages });
  }, 1000);
}

function clearConnection() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  reconnectTimer = null;
  heartbeatTimer = null;
  if (socket) {
    socket.onclose = null;
    try { socket.close(); } catch {}
  }
  socket = null;
}
async function connect() {
  const currentGeneration = ++generation;
  clearConnection();
  if (!settings.enabled || settings.directFeedEnabled !== true) {
    directFeedLeaderTabId = null;
    directFeedLeaderLeaseAtMs = 0;
    flushDomFallbacks();
  }
  if (!settings.enabled) {
    resetDevRenderQueue();
    visibleMints.clear();
    health = { ...health, connection: "stopped", heliusFast: "off",
      devConnection: settings.devEnabled ? "LIVE" : "STOPPED" };
    await save();
    await broadcast();
    return;
  }

  if (settings.serverInfEnabled === false) {
    rosterReady = true;
    rosterSummary = { ...rosterSummary, status: rosterRows ? "ACTIVE" : "DEFAULT" };
    health = { ...health, connection: "connected",
      source: settings.directFeedEnabled ? "Axiom direct · waiting" : "Axiom Trades · local",
      directFeed: settings.directFeedEnabled ? "connecting" : "off",
      directFeedReason: settings.directFeedEnabled ? "CONNECT" : null,
      heliusFast: "off", error: null,
      devConnection: settings.devEnabled ? "LIVE" : "STOPPED",
      devCoverage: settings.devEnabled ? "AXIOM_DEV_TOKENS_V5" : "DISABLED",
      devReason: settings.devEnabled ? null : "DEV_DISABLED" };
    await save();
    await broadcast();
    return;
  }

  rosterReady = !rosterRows;
  rosterSummary = { ...rosterSummary, status: rosterRows ? "SYNC" : "DEFAULT" };
  resetDevRenderQueue();
  health = { ...health, connection: "connecting", source: "Helius selective · server",
    error: null, heliusFast: "sync",
    devConnection: settings.devEnabled ? "LIVE" : "STOPPED",
    devCoverage: settings.devEnabled ? "AXIOM_DEV_TOKENS_V5" : "DISABLED",
    devReason: settings.devEnabled ? null : "DEV_DISABLED" };
  await save();
  await broadcast();

  try {
    socket = new WebSocket(INF_FEED_URL);
  } catch (error) {
    health = { ...health, connection: "error", heliusFast: "error",
      error: String(error?.message ?? error) };
    await save();
    await broadcast();
    return;
  }

  socket.onopen = () => {
    if (currentGeneration !== generation) return socket.close();
    health = { ...health, connection: "connected", source: "Helius selective · server",
      error: null, lastPongMs: Date.now() };
    socket.send(JSON.stringify({ type: "INF_SUBSCRIBE" }));
    if (rosterRows) {
      socket.send(JSON.stringify({ type: "ROSTER_REPLACE", rows: rosterRows,
        requestId: currentGeneration }));
    }
    socket.send(JSON.stringify({ type: "CLIENT_SETTINGS", settings: {
      minDistinctIdentities: settings.minDistinctIdentities,
      windowMs: settings.windowMs,
    } }));
    socket.send(JSON.stringify({ type: "PING", atMs: Date.now() }));
    heartbeatTimer = setInterval(() => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - Number(health.lastPongMs ?? 0) > 60_000) {
        socket.close();
        return;
      }
      socket.send(JSON.stringify({ type: "PING", atMs: Date.now() }));
    }, 20_000);
    heartbeatTimer.unref?.();
    void save();
    void broadcast();
  };

  socket.onmessage = (event) => {
    wireQueue = wireQueue.then(() => handleWire(event.data, currentGeneration)).catch(() => {});
  };
  socket.onerror = () => {};
  socket.onclose = () => {
    if (currentGeneration !== generation || !settings.enabled) return;
    socket = null;
    health = { ...health, connection: "reconnecting", heliusFast: "sync",
      reconnects: Number(health.reconnects ?? 0) + 1 };
    void save();
    void broadcast();
    reconnectTimer = setTimeout(connect, 2000);
    reconnectTimer.unref?.();
  };
}
async function boot() {
  const stored = await chrome.storage.local.get(["pulseSettings", "pulseStates", "pulseAxiomStates", "pulseAxiomCardRoutes", "pulseAxiomCardImages", "pulseAxiomPendingTrades", "pulseAxiomRouteAlerts", "pulseSignals", "pulseSoundedKeys", "pulseMvpDefaultsApplied", "pulseDevV230Applied", "pulseDevFastOffV2315Applied", "pulseHeliusInfPrimaryV2315Applied", "pulseAxiomDirectUnifiedV241Applied", "pulseAxiomLocalV2310Applied", "pulseRosterRows"]);
  settings = { ...DEFAULTS, ...(stored.pulseSettings ?? {}) };
  settings.convergenceOpenMode = settings.convergenceOpenMode === "CURRENT_TAB" ? "CURRENT_TAB" : "NEW_TAB";
  if (!stored.pulseHeliusInfPrimaryV2315Applied) {
    settings.serverInfEnabled = true;
    await chrome.storage.local.set({ pulseHeliusInfPrimaryV2315Applied: true });
  }
  if (!stored.pulseAxiomDirectUnifiedV241Applied) {
    settings.serverInfEnabled = false;
    settings.directFeedEnabled = true;
    await chrome.storage.local.set({ pulseAxiomDirectUnifiedV241Applied: true });
  }
  if (!stored.pulseDevV230Applied) {
    await chrome.storage.local.set({ pulseDevV230Applied: true });
  }
  if (!stored.pulseDevFastOffV2315Applied) {
    settings.devEnabled = false;
    await chrome.storage.local.set({ pulseDevFastOffV2315Applied: true });
  }
  if (!stored.pulseMvpDefaultsApplied) {
    settings.singleEntryEnabled = false;
    await chrome.storage.local.set({ pulseMvpDefaultsApplied: true });
  }
  const resetLocalAxiomEntries = stored.pulseAxiomLocalV2310Applied !== true;
  states = stored.pulseStates ?? {};
  axiomStates = resetLocalAxiomEntries ? {} : (stored.pulseAxiomStates ?? {});
  axiomStateOrder = Object.keys(axiomStates);
  axiomCardRoutes = stored.pulseAxiomCardRoutes ?? {};
  axiomCardImages = stored.pulseAxiomCardImages ?? {};
  axiomPendingTrades = resetLocalAxiomEntries ? [] : (Array.isArray(stored.pulseAxiomPendingTrades)
    ? stored.pulseAxiomPendingTrades.slice(-MAX_PENDING_TRADES) : []);
  axiomRouteAlerts = resetLocalAxiomEntries ? {} : (stored.pulseAxiomRouteAlerts ?? {});
  try { rosterRows = stored.pulseRosterRows ? validateAxiomWallets(stored.pulseRosterRows) : null; }
  catch { rosterRows = null; }
  rosterLabelSet = new Set((rosterRows?.map((row) => row.name) ?? DEFAULT_LABELS)
    .map(normalizeLabel).filter(Boolean));
  if (settings.selectedWalletAddress &&
      !rosterRows?.some((row) => row.trackedWalletAddress === settings.selectedWalletAddress)) {
    settings.selectedWalletAddress = "";
  }
  if (rosterRows) rosterSummary = { wallets: rosterRows.length,
    identities: new Set(rosterRows.map((row) => normalizeLabel(row.name))).size, status: "ACTIVE" };
  resetStateOrder();
  signals = resetLocalAxiomEntries ? [] : (stored.pulseSignals ?? []);
  soundedKeys = resetLocalAxiomEntries
    ? []
    : (Array.isArray(stored.pulseSoundedKeys) ? stored.pulseSoundedKeys.slice(-2000) : []);
  soundedSet = new Set(soundedKeys);
  if (resetLocalAxiomEntries) {
    await chrome.storage.local.set({
      pulseAxiomStates: {},
      pulseAxiomPendingTrades: [],
      pulseAxiomRouteAlerts: {},
      pulseSignals: [],
      pulseSoundedKeys: [],
      pulseAxiomLocalV2310Applied: true,
    });
  }
  resolvePendingTrades();
  alerts.setSettings(settings);
  staleAll("RESTORED_STALE");
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await save();
  await connect();
  await broadcast();
}

let bootPromise = null;
function ensureBoot() { return bootPromise ??= boot(); }
const axiomHeartbeats = new Map();
chrome.runtime.onInstalled.addListener((details) => {
  void ensureBoot();
  // Chrome does not replace content scripts in already-open tabs on extension
  // update. Reload Pulse tabs once so the live Trades feed is attached again.
  if (details?.reason !== "update") return;
  void chrome.tabs.query({ url: "https://axiom.trade/pulse*" }).then((tabs) =>
    Promise.allSettled(tabs.filter((tab) => tab.id).map((tab) => chrome.tabs.reload(tab.id)))).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => ensureBoot());
chrome.tabs.onRemoved?.addListener((tabId) => {
  axiomHeartbeats.delete(tabId);
  if (tabId !== directFeedLeaderTabId) return;
  directFeedLeaderTabId = null;
  directFeedLeaderLeaseAtMs = 0;
  health = {
    ...health,
    directFeed: settings.directFeedEnabled === true ? "connecting" : "off",
    directFeedReason: settings.directFeedEnabled === true ? "LEADER_TAB_REMOVED" : null,
    source: settings.directFeedEnabled === true ? "Axiom direct · waiting" : "Axiom Trades · local",
  };
  flushDomFallbacks();
  void broadcast();
});
chrome.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
  if (tabId !== directFeedLeaderTabId) return;
  const discarded = changeInfo?.discarded === true || tab?.discarded === true;
  const urlChangedAway = typeof changeInfo?.url === "string" && !isPulseUrl(changeInfo.url);
  if (!discarded && !urlChangedAway) return;
  directFeedLeaderTabId = null;
  directFeedLeaderLeaseAtMs = 0;
  health = {
    ...health,
    directFeed: settings.directFeedEnabled === true ? "connecting" : "off",
    directFeedReason: settings.directFeedEnabled === true
      ? (discarded ? "LEADER_TAB_DISCARDED" : "LEADER_LEFT_PULSE") : null,
    source: settings.directFeedEnabled === true ? "Axiom direct · waiting" : "Axiom Trades · local",
  };
  flushDomFallbacks();
  void broadcast();
});

const NARRATIVE_AGENT_BASE = "http://127.0.0.1:8788";
const NARRATIVE_X_CACHE_TTL_MS = 5 * 60_000;
const NARRATIVE_WEB_CACHE_TTL_MS = 5 * 60_000;
const narrativeXCache = new Map();
const narrativeXInFlight = new Map();
const narrativeWebCache = new Map();
const narrativeWebInFlight = new Map();

function narrativeXUrl(raw) {
  try {
    const url = new URL(String(raw ?? ""));
    if (!/^(?:www\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return "";
    if (!/^https:$/.test(url.protocol)) return "";
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

function narrativeDelay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

async function narrativeXSnapshot(rawUrl, { force = false, windowId } = {}) {
  const url = narrativeXUrl(rawUrl);
  if (!url) return { ok: false, error: "NARRATIVE_X_URL_INVALID" };

  const now = Date.now();
  const cached = narrativeXCache.get(url);
  if (!force && cached && cached.expiresAtMs > now) {
    return { ok: true, cached: true, snapshot: cached.snapshot };
  }
  if (!force && narrativeXInFlight.has(url)) return narrativeXInFlight.get(url);

  const promise = (async () => {
    let tabId = null;
    try {
      const tab = await chrome.tabs.create({
        url,
        active: false,
        ...(Number.isInteger(windowId) ? { windowId } : {}),
      });
      tabId = tab?.id ?? null;
      if (!tabId) return { ok: false, error: "NARRATIVE_X_TAB_CREATE_FAILED" };

      const deadline = Date.now() + 7_000;
      let lastError = "";
      while (Date.now() < deadline) {
        try {
          const snapshot = await chrome.tabs.sendMessage(tabId, {
            type: "PULSE_NARRATIVE_X_SNAPSHOT",
          });
          if (snapshot?.ok) {
            narrativeXCache.set(url, {
              snapshot,
              expiresAtMs: Date.now() + NARRATIVE_X_CACHE_TTL_MS,
            });
            while (narrativeXCache.size > 128) {
              narrativeXCache.delete(narrativeXCache.keys().next().value);
            }
            return { ok: true, cached: false, snapshot };
          }
          lastError = String(snapshot?.error ?? "NARRATIVE_X_SNAPSHOT_EMPTY");
        } catch (error) {
          lastError = String(error?.message ?? error ?? "NARRATIVE_X_READER_NOT_READY");
        }
        await narrativeDelay(180);
      }
      return { ok: false, error: lastError || "NARRATIVE_X_TIMEOUT" };
    } finally {
      if (tabId) {
        try { await chrome.tabs.remove(tabId); } catch {}
      }
    }
  })().finally(() => {
    if (narrativeXInFlight.get(url) === promise) narrativeXInFlight.delete(url);
  });

  narrativeXInFlight.set(url, promise);
  return promise;
}

function narrativeSearchQuery(raw) {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim();
  return value.slice(0, 320);
}

async function narrativeGoogleSnapshot(rawQuery, { force = false, windowId } = {}) {
  const query = narrativeSearchQuery(rawQuery);
  if (!query) return { ok: false, error: "NARRATIVE_WEB_QUERY_EMPTY" };

  const now = Date.now();
  const cached = narrativeWebCache.get(query);
  if (!force && cached && cached.expiresAtMs > now) {
    return { ok: true, cached: true, snapshot: cached.snapshot };
  }
  if (!force && narrativeWebInFlight.has(query)) return narrativeWebInFlight.get(query);

  const promise = (async () => {
    let tabId = null;
    try {
      const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&udm=web`;
      const tab = await chrome.tabs.create({
        url,
        active: false,
        ...(Number.isInteger(windowId) ? { windowId } : {}),
      });
      tabId = tab?.id ?? null;
      if (!tabId) return { ok: false, error: "NARRATIVE_WEB_TAB_CREATE_FAILED" };

      const deadline = Date.now() + 7_000;
      let lastError = "";
      while (Date.now() < deadline) {
        try {
          const snapshot = await chrome.tabs.sendMessage(tabId, {
            type: "PULSE_NARRATIVE_WEB_SEARCH_SNAPSHOT",
          });
          if (snapshot?.ok) {
            narrativeWebCache.set(query, {
              snapshot,
              expiresAtMs: Date.now() + NARRATIVE_WEB_CACHE_TTL_MS,
            });
            while (narrativeWebCache.size > 128) {
              narrativeWebCache.delete(narrativeWebCache.keys().next().value);
            }
            return { ok: true, cached: false, snapshot };
          }
          lastError = String(snapshot?.error ?? "NARRATIVE_WEB_SNAPSHOT_EMPTY");
        } catch (error) {
          lastError = String(error?.message ?? error ?? "NARRATIVE_WEB_READER_NOT_READY");
        }
        await narrativeDelay(160);
      }
      return { ok: false, error: lastError || "NARRATIVE_WEB_TIMEOUT" };
    } finally {
      if (tabId) {
        try { await chrome.tabs.remove(tabId); } catch {}
      }
    }
  })().finally(() => {
    if (narrativeWebInFlight.get(query) === promise) narrativeWebInFlight.delete(query);
  });

  narrativeWebInFlight.set(query, promise);
  return promise;
}

async function narrativeOnlineSearch(webQuery, xQuery, options = {}) {
  const web = narrativeSearchQuery(webQuery);
  const x = narrativeSearchQuery(xQuery);
  const [google, xResult] = await Promise.all([
    web
      ? narrativeGoogleSnapshot(web, options)
      : Promise.resolve({ ok: false, skipped: true, error: "WEB_QUERY_EMPTY" }),
    x
      ? narrativeXSnapshot(
          `https://x.com/search?q=${encodeURIComponent(x)}&src=typed_query&f=live`,
          options,
        )
      : Promise.resolve({ ok: false, skipped: true, error: "X_QUERY_EMPTY" }),
  ]);
  return {
    ok: Boolean(google?.ok || xResult?.ok),
    webQuery: web,
    xQuery: x,
    google,
    x: xResult,
  };
}

function narrativeSenderAllowed(sender) {
  return /^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""));
}

async function narrativeAgentRequest(path, init = {}, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${NARRATIVE_AGENT_BASE}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
    });
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      return {
        ok: false,
        error: String(payload?.error ?? `NARRATIVE_AGENT_HTTP_${response.status}`),
        status: response.status,
      };
    }
    return payload && typeof payload === "object"
      ? payload
      : { ok: false, error: "NARRATIVE_AGENT_INVALID_RESPONSE" };
  } catch (error) {
    return {
      ok: false,
      error: error?.name === "AbortError"
        ? "NARRATIVE_AGENT_TIMEOUT"
        : `NARRATIVE_AGENT_UNAVAILABLE:${String(error?.message ?? error)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  (async () => {
    if (message?.type === "PULSE_NARRATIVE_AGENT_HEALTH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      return narrativeAgentRequest("/health", { method: "GET" }, 4_000);
    }
    if (message?.type === "PULSE_NARRATIVE_X_RESEARCH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      return narrativeXSnapshot(message.url, {
        force: message.force === true,
        windowId: sender?.tab?.windowId,
      });
    }
    if (message?.type === "PULSE_NARRATIVE_ONLINE_SEARCH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      return narrativeOnlineSearch(message.webQuery, message.xQuery, {
        force: message.force === true,
        windowId: sender?.tab?.windowId,
      });
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_QUICK") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/quick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 15_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_PROJECT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 20_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_RESEARCH") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          xResearch: message.xResearch && typeof message.xResearch === "object"
            ? message.xResearch : null,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 768 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 30_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_CHAT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      const chatMessage = String(message.message ?? "").trim();
      if (!chatMessage) return { ok: false, error: "CHAT_MESSAGE_REQUIRED" };
      let serialized;
      try {
        serialized = JSON.stringify({
          context: message.context,
          translation: String(message.translation ?? ""),
          research: message.research && typeof message.research === "object"
            ? message.research : null,
          history: Array.isArray(message.history) ? message.history.slice(-12) : [],
          message: chatMessage,
          onlineResearch: message.onlineResearch && typeof message.onlineResearch === "object"
            ? message.onlineResearch : null,
        });
      } catch {
        return { ok: false, error: "NARRATIVE_CHAT_SERIALIZE_FAILED" };
      }
      if (serialized.length > 768 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 20_000);
    }
    if (message?.type === "PULSE_INLINE_TRANSLATE_TEXT") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      const mainText = String(message.mainText ?? "").trim();
      const quotedText = String(message.quotedText ?? "").trim();
      if (!mainText && !quotedText) return { ok: false, error: "TEXT_REQUIRED" };
      if (mainText.length > 5_000 || quotedText.length > 3_500) {
        return { ok: false, error: "TEXT_TOO_LARGE" };
      }
      let serialized;
      try {
        serialized = JSON.stringify({
          mainText,
          quotedText,
          force: message.force === true,
        });
      } catch {
        return { ok: false, error: "TEXT_SERIALIZE_FAILED" };
      }
      return narrativeAgentRequest("/translate-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 35_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_TRANSLATE") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try { serialized = JSON.stringify({ context: message.context, force: message.force === true }); }
      catch { return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" }; }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 12_000);
    }
    if (message?.type === "PULSE_NARRATIVE_AGENT_FAST") {
      if (!narrativeSenderAllowed(sender)) return { ok: false, error: "NARRATIVE_SENDER_DENIED" };
      if (!message.context || typeof message.context !== "object") {
        return { ok: false, error: "NARRATIVE_CONTEXT_REQUIRED" };
      }
      let serialized;
      try { serialized = JSON.stringify({ context: message.context, force: message.force === true }); }
      catch { return { ok: false, error: "NARRATIVE_CONTEXT_SERIALIZE_FAILED" }; }
      if (serialized.length > 512 * 1024) {
        return { ok: false, error: "NARRATIVE_CONTEXT_TOO_LARGE" };
      }
      return narrativeAgentRequest("/fast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serialized,
      }, 20_000);
    }

    await ensureBoot();
    if (message.type === "PULSE_GET") return { settings, states: mergedStates(),
      health, signals: signals.filter((signal) => ["HELIUS", "AXIOM"].includes(signal.source)),
      roster: rosterSummary, infDiag: infDiagSnapshot(),
      cardRoutes: axiomCardRoutes, cardImages: axiomCardImages,
      directFeed: directFeedConfig(sender?.tab?.id ?? null, sender?.url ?? sender?.tab?.url ?? ""),
      trackedLabels: rosterRows?.map((row) => row.name) ?? DEFAULT_LABELS };
    if (message.type === "PULSE_PANEL_GET") {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      const pulseTab = /^https:\/\/axiom\.trade\/pulse(?:[/?#]|$)/.test(String(active?.url ?? ""));
      const heartbeat = axiomHeartbeats.get(active.id);
      const fresh = pulseTab && heartbeat?.pageReady === true &&
        Date.now() - heartbeat.atMs < 15_000;
      return { settings, health: settings.enabled && pulseTab && !fresh
        ? { ...health, connection: "SYNC", error: "Axiom Pulse не загрузился или не подключён — обновите вкладку" }
        : health,
      signals: signals.filter((signal) => ["HELIUS", "AXIOM"].includes(signal.source)),
      roster: rosterSummary, walletOptions: rosterRows ?? [], infDiag: infDiagSnapshot() };
    }
    if (message.type === "PULSE_AXIOM_HEARTBEAT") {
      const pageUrl = String(sender?.url ?? sender?.tab?.url ?? "");
      if (!isPulseUrl(pageUrl)) return { ok: false };
      if (sender?.tab?.id) {
        axiomHeartbeats.set(sender.tab.id, { atMs: Date.now(), pageReady: message.pageReady === true });
        claimDirectFeedLeader(sender.tab.id, pageUrl);
      }
      return {
        ok: true,
        settings,
        trackedLabels: rosterRows?.map((row) => row.name) ?? DEFAULT_LABELS,
        directFeed: directFeedConfig(sender?.tab?.id ?? null, pageUrl),
      };
    }
    if (message.type === "PULSE_AXIOM_DIRECT_STATUS") {
      const pageUrl = String(sender?.url ?? sender?.tab?.url ?? "");
      if (!isPulseUrl(pageUrl) || !directFeedSenderIsLeader(sender)) {
        return { ok: false, reason: "NOT_DIRECT_LEADER" };
      }
      directFeedLeaderLeaseAtMs = Date.now();
      const state = ["connecting", "open", "closed", "error"].includes(message.state)
        ? message.state : "unknown";
      const reason = String(message.reason ?? "");
      health = {
        ...health,
        directFeed: state,
        directFeedReason: reason || null,
        directFeedTrackedWallets: Number(message.trackedWallets ?? 0),
        source: settings.directFeedEnabled === true
          ? (state === "open" ? "Axiom direct · DOM fallback" : "Axiom Trades · fallback")
          : "Axiom Trades · local",
      };
      if (state !== "open") flushDomFallbacks();
      if (state === "closed" && ["pagehide", "not-pulse", "disabled"].includes(reason)) {
        directFeedLeaderTabId = null;
        directFeedLeaderLeaseAtMs = 0;
        health = {
          ...health,
          directFeed: settings.directFeedEnabled === true ? "connecting" : "off",
          directFeedReason: settings.directFeedEnabled === true ? "LEADER_RELEASED" : null,
          source: settings.directFeedEnabled === true ? "Axiom direct · waiting" : "Axiom Trades · local",
        };
        void broadcast();
      }
      return { ok: true, state };
    }
    if (message.type === "PULSE_AXIOM_DIRECT_BUY") {
      if (!settings.enabled || settings.directFeedEnabled !== true ||
          !isPulseUrl(sender?.url ?? sender?.tab?.url ?? "") ||
          !directFeedSenderIsLeader(sender)) {
        return { ok: false, reason: "NOT_DIRECT_LEADER" };
      }
      directFeedLeaderLeaseAtMs = Date.now();
      if (health.directFeed !== "open") {
        health = {
          ...health,
          directFeed: "open",
          directFeedReason: "DIRECT_ACTIVITY",
          source: "Axiom direct · DOM fallback",
        };
        void broadcast();
      }
      const event = message.event && typeof message.event === "object" ? message.event : null;
      const mint = String(event?.tokenAddress ?? "");
      const route = String(event?.pairAddress ?? "");
      const label = String(event?.label ?? "").trim().slice(0, 80);
      const walletAddress = String(event?.walletAddress ?? "");
      const atMs = Number(event?.transactionTimeMs);
      if (!BASE58.test(mint) || !BASE58.test(route) || !label || !Number.isFinite(atMs)) {
        return { ok: false };
      }
      const routeChanged = rememberAuthoritativeRoute(route, mint);
      if (routeChanged) scheduleCardMapSave();
      const added = recordAxiomEntry({
        mint,
        route,
        label,
        walletAddress,
        atMs,
        sourceTabId: sender?.tab?.id,
        directFeed: true,
      });
      if (added || routeChanged) {
        scheduleSave();
        void broadcastMint(mint, sender?.tab?.id ?? null);
      }
      return { ok: true, added, routeChanged };
    }
    if (message.type === "PULSE_CARD_AGE") {
      if (!/^https:\/\/axiom\.trade\/pulse(?:[/?#]|$)/.test(String(sender?.url ?? sender?.tab?.url ?? "")))
        return { ok: false };
      const mint = String(message.mint ?? "");
      const createdAtMs = Number(message.createdAtMs);
      if (!BASE58.test(mint) || !Number.isFinite(createdAtMs) || createdAtMs <= 0) {
        return { ok: false };
      }
      const verdict = rememberMintAge(mint, createdAtMs, message.ageText);
      return { ok: true, verdict };
    }
    if (message.type === "PULSE_AXIOM_BUY") {
      if (!settings.enabled ||
          !/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) return { ok: false };
      const task = () => {
        const added = recordAxiomEntry({ ...message, sourceTabId: sender?.tab?.id });
        if (added) {
          scheduleSave();
          void broadcastMint(String(message.mint), sender?.tab?.id ?? null);
          if (sender?.tab?.id) {
            void chrome.tabs.sendMessage(sender.tab.id,
              { type: "PULSE_INF_DIAG", infDiag: infDiagSnapshot() }).catch(() => {});
          }
        }
        return added;
      };
      if (queueDomFallback(task)) return { ok: true, queued: true, graceMs: DIRECT_DOM_GRACE_MS };
      return { ok: true, added: task() };
    }
    if (message.type === "PULSE_AXIOM_TRADE") {
      if (!settings.enabled ||
          !/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) return { ok: false };
      const task = () => {
        const resolvedMint = mintForAxiomTrade(String(message.route ?? ""),
          Array.isArray(message.images) ? message.images : []);
        const changed = rememberPendingTrade({ ...message, sourceTabId: sender?.tab?.id });
        if (changed) {
          scheduleSave();
          if (resolvedMint) void broadcastMint(resolvedMint);
        }
        return changed;
      };
      if (queueDomFallback(task)) return { ok: true, queued: true, graceMs: DIRECT_DOM_GRACE_MS };
      return { ok: true, changed: task() };
    }
    if (message.type === "PULSE_AXIOM_PAIR_MAP_BATCH") {
      if (!settings.enabled ||
          !/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) {
        return { ok: false };
      }
      const rows = (Array.isArray(message.mappings) ? message.mappings : []).slice(0, 256);
      let changed = 0;
      for (const row of rows) {
        const pair = String(row?.pairAddress ?? "");
        const mint = String(row?.tokenAddress ?? "");
        if (rememberAuthoritativeRoute(pair, mint)) changed += 1;
      }
      const pendingBefore = axiomPendingTrades.length;
      const resolvedMints = resolvePendingTrades();
      const pendingAfter = axiomPendingTrades.length;
      if (changed || pendingAfter !== pendingBefore) {
        scheduleCardMapSave();
        scheduleSave();
      }
      for (const mint of resolvedMints) void broadcastMint(mint);
      return { ok: true, changed, resolvedPending: pendingBefore - pendingAfter,
        pending: pendingAfter, affectedMints: resolvedMints.size };
    }
    if (message.type === "PULSE_AXIOM_CARD_MAP") {
      if (!settings.enabled ||
          !/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) return { ok: false };
      const mint = String(message.mint ?? "");
      if (!BASE58.test(mint)) return { ok: false };
      let changed = false;
      for (const route of (Array.isArray(message.routes) ? message.routes : []).slice(0, 8)) {
        if (BASE58.test(String(route))) changed = rememberCardKey(axiomCardRoutes, String(route), mint) || changed;
      }
      for (const image of (Array.isArray(message.images) ? message.images : []).slice(0, 8)) {
        changed = rememberCardKey(axiomCardImages, String(image), mint) || changed;
      }
      if (changed) {
        const pendingBefore = axiomPendingTrades.length;
        const mints = resolvePendingTrades();
        scheduleCardMapSave();
        if (mints.size || axiomPendingTrades.length !== pendingBefore) scheduleSave();
        for (const resolved of mints) void broadcastMint(resolved);
      }
      return { ok: true, changed };
    }
    if (message.type === "PULSE_GET_ROSTER") return { rows: rosterRows };
    if (message.type === "PULSE_ROSTER_REPLACE") {
      rosterRows = validateAxiomWallets(message.rows);
      if (settings.selectedWalletAddress &&
          !rosterRows.some((row) => row.trackedWalletAddress === settings.selectedWalletAddress)) {
        settings.selectedWalletAddress = "";
      }
      rosterLabelSet = new Set(rosterRows.map((row) => normalizeLabel(row.name)).filter(Boolean));
      rosterReady = false;
      rosterSummary = { wallets: rosterRows.length,
        identities: new Set(rosterRows.map((row) => normalizeLabel(row.name))).size, status: "ACTIVE" };
      states = {};
      stateOrder = [];
      axiomStates = {};
      axiomStateOrder = [];
      axiomCardRoutes = {};
      axiomCardImages = {};
      if (cardMapSaveTimer) { clearTimeout(cardMapSaveTimer); cardMapSaveTimer = null; }
      await chrome.storage.local.set({ pulseAxiomCardRoutes: {}, pulseAxiomCardImages: {} });
      axiomPendingTrades = [];
      axiomRouteAlerts = {};
      signals = [];
      soundedKeys = [];
      soundedSet = new Set();
      alerts = new AlertEngine(settings);
      staleAll("ROSTER_REPLACING");
      await save();
      await broadcast();
      await connect();
      return { ok: true, roster: rosterSummary };
    }
    if (message.type === "PULSE_AXIOM_DEV_STATE") {
      if (!settings.enabled || !settings.devEnabled ||
          !/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) {
        return { ok: false };
      }
      const mint = String(message.mint ?? "");
      if (!BASE58.test(mint)) return { ok: false };
      const raw = message.dev && typeof message.dev === "object"
        ? message.dev
        : { status: "UNKNOWN", retained: [], reason: "AXIOM_DEV_STATE_MISSING" };
      const previous = JSON.stringify(devStates[mint] ?? null);
      devStates[mint] = {
        ...raw,
        status: ["SNAPSHOT", "EXACT"].includes(raw.status) ? raw.status : "UNKNOWN",
        retained: Array.isArray(raw.retained) ? raw.retained.slice(0, 12) : [],
        coverage: raw.coverage ?? "AXIOM_DEV_TOKENS_V5",
      };
      const oldIndex = devStateOrder.indexOf(mint);
      if (oldIndex >= 0) devStateOrder.splice(oldIndex, 1);
      devStateOrder.push(mint);
      while (devStateOrder.length > MAX_STATES) delete devStates[devStateOrder.shift()];
      health = { ...health, devConnection: "LIVE", devCoverage: "AXIOM_DEV_TOKENS_V5",
        devReason: devStates[mint].status === "UNKNOWN"
          ? devStates[mint].reason ?? "AXIOM_DEV_UNKNOWN" : null };
      if (JSON.stringify(devStates[mint]) !== previous) scheduleDevRender(mint);
      return { ok: true, status: devStates[mint].status };
    }
    if (message.type === "PULSE_VISIBLE_MINTS") {
      visibleMints = new Set((Array.isArray(message.mints) ? message.mints : [])
        .map(String).filter((mint) => BASE58.test(mint)).slice(0, 384));
      return { ok: true, count: visibleMints.size };
    }
    if (message.type === "PULSE_SOL_USD") {
      if (!/^https:\/\/axiom\.trade\//.test(String(sender?.url ?? sender?.tab?.url ?? ""))) return { ok: false };
      const quote = Number(message.value);
      if (!Number.isFinite(quote) || quote < 20 || quote > 1000) return { ok: false };
      if (Math.abs(quote - axiomSolUsd) >= 0.05) {
        axiomSolUsd = quote;
        health = { ...health, axiomSolUsd: quote };
        await broadcast();
      }
      return { ok: true };
    }
    if (message.type === "PULSE_SETTINGS") {
      if (Object.hasOwn(message.patch ?? {}, "selectedWalletAddress")) {
        const selectedWallet = String(message.patch.selectedWalletAddress ?? "").trim();
        if (selectedWallet && !rosterRows?.some((row) => row.trackedWalletAddress === selectedWallet)) {
          return { ok: false, error: "Выбранный адрес отсутствует в загруженном списке кошельков" };
        }
        message.patch.selectedWalletAddress = selectedWallet;
      }
      const reconnect = message.patch?.enabled !== undefined && message.patch.enabled !== settings.enabled
        || message.patch?.serverInfEnabled !== undefined && message.patch.serverInfEnabled !== settings.serverInfEnabled
        || message.patch?.directFeedEnabled !== undefined && message.patch.directFeedEnabled !== settings.directFeedEnabled
        || message.patch?.filterEntriesOnly !== undefined && message.patch.filterEntriesOnly !== settings.filterEntriesOnly;
      settings = { ...settings, ...message.patch };
      settings.minDistinctIdentities = Math.max(2, Math.min(20,
        Math.trunc(Number(settings.minDistinctIdentities) || DEFAULTS.minDistinctIdentities)));
      settings.windowMs = Math.max(100, Math.min(60_000,
        Math.round(Number(settings.windowMs) || DEFAULTS.windowMs)));
      settings.openConvergenceTab = settings.openConvergenceTab === true && settings.convergenceEnabled === true;
      settings.convergenceOpenMode = settings.convergenceOpenMode === "CURRENT_TAB" ? "CURRENT_TAB" : "NEW_TAB";
      settings.minPeakMarketCapUsd = Math.max(1, Math.min(10_000_000,
        Number(settings.minPeakMarketCapUsd) || DEFAULTS.minPeakMarketCapUsd));
      alerts.setSettings(settings);
      await save();
      if (reconnect) await connect();
      else {
        resetDevRenderQueue();
        if (!settings.devEnabled) {
          for (const mint of Object.keys(devStates)) {
            devStates[mint] = { status: "UNKNOWN", retained: [], reason: "DEV_DISABLED" };
          }
          health = { ...health, devConnection: "STOPPED",
            devCoverage: "DISABLED", devReason: "DEV_DISABLED" };
        } else {
          health = { ...health, devConnection: "LIVE",
            devCoverage: "AXIOM_DEV_TOKENS_V5", devReason: null };
        }
        await broadcast();
      }
      return { settings, health };
    }
    if (message.type === "PULSE_FILTER_TOGGLE") {
      settings.filterEntriesOnly = !settings.filterEntriesOnly;
      await connect();
      return { enabled: settings.filterEntriesOnly };
    }
    if (message.type === "PULSE_CLEAR") {
      signals = [];
      await save();
      return { ok: true };
    }
    if (message.type === "PULSE_TEST_SOUND") {
      await sound(message.kind ?? "SINGLE_ENTRY", true);
      return { ok: true };
    }
    throw new Error("UNKNOWN_MESSAGE");
  })().then(reply).catch((error) => reply({ error: error.message }));
  return true;
});

void ensureBoot();

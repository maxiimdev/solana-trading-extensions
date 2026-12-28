import {
  compileConfig,
  ConvergenceEngine,
  hasCompleteRelayCoverage,
  makeSignalHistoryItem,
  prependSignalHistory,
} from "./tracker-core.js";

const MAX_SIGNAL_HISTORY = 40;
const NAVIGATION_MODES = new Set(["ADJACENT_TAB", "CURRENT_TAB"]);
const ROSTER_REVISION = "owner-20260924-159-clean-history";

const DEFAULT_STATE = {
  running: false,
  mode: "ANY2_UNIFIED",
  rosterRevision: ROSTER_REVISION,
  navigationMode: "ADJACENT_TAB",
  connection: "stopped",
  source: "VPS relay",
  subscriptions: 0,
  expectedSubscriptions: 159,
  trackedWallets: 159,
  buys: 0,
  signals: 0,
  navigations: 0,
  reconnects: 0,
  markets: [],
  lastSignal: null,
  signalHistory: [],
  error: null,
};

const MODE_FILES = {
  ALL_TOPS: "config_all_tops.json",
  ANY2_ALL73: "config_any2_all73.json",
  ANY2_ALL39: "config_any2_all39.json",
  ANY2_UNIFIED: "config_any2_unified.json",
  ANY2_UNLIMITED: "config_any2_unlimited.json",
  TOP10_SINGLE: "config_top10_single.json",
};

let state = { ...DEFAULT_STATE };
let socket = null;
let engine = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let openTimer = null;
let generation = 0;

async function configureSidePanel() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

async function persist() {
  await chrome.storage.local.set({ trackerState: state });
}

async function restoreState() {
  const stored = await chrome.storage.local.get("trackerState");
  const previous = stored.trackerState ?? {};
  state = { ...DEFAULT_STATE, ...previous, rosterRevision: ROSTER_REVISION };
  if (!NAVIGATION_MODES.has(state.navigationMode)) {
    state = { ...state, navigationMode: DEFAULT_STATE.navigationMode };
  }
  if (previous.rosterRevision !== ROSTER_REVISION ||
      ["ANY2_ALL73", "ANY2_ALL39"].includes(state.mode)) {
    state = {
      ...state,
      mode: "ANY2_UNIFIED",
      navigationMode: "ADJACENT_TAB",
      running: false,
      connection: "stopped",
      subscriptions: 0,
      expectedSubscriptions: DEFAULT_STATE.expectedSubscriptions,
      trackedWallets: DEFAULT_STATE.trackedWallets,
      buys: 0,
      signals: 0,
      navigations: 0,
      signalHistory: [],
      lastSignal: null,
      error: null,
    };
  }
  if (!Array.isArray(state.signalHistory)) state.signalHistory = [];
  return state;
}

async function patchState(patch) {
  state = { ...state, ...patch };
  await persist();
  const text = state.running ? (state.connection === "connected" ? "ON" : "…") : "";
  const color = state.connection === "connected" ? "#2b8a68" : "#d28b13";
  await chrome.action.setBadgeText({ text });
  if (text) await chrome.action.setBadgeBackgroundColor({ color });
}

async function loadConfig(mode) {
  const file = MODE_FILES[mode];
  if (!file) throw new Error("UNKNOWN_MODE");
  const raw = await (await fetch(chrome.runtime.getURL(file))).json();
  let roster = null;
  if (raw.roster) {
    roster = await (await fetch(chrome.runtime.getURL(raw.roster.path))).text();
  }
  return compileConfig(raw, roster);
}

async function loadRelayConfig() {
  const response = await fetch(chrome.runtime.getURL("relay-config.json"));
  const config = await response.json();
  if (!config.relay_url?.startsWith("wss://") || !config.token) {
    throw new Error("RELAY_CONFIG_INVALID");
  }
  return config;
}

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url],
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK"],
    justification: "Play a short local sound when an influencer signal arrives.",
  });
}

async function playSignalSound() {
  try {
    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({ type: "PLAY_SIGNAL_SOUND", target: "offscreen" });
  } catch (error) {
    await patchState({ error: `SOUND:${error.message}` });
  }
}

async function handleSignal(signal) {
  await playSignalSound();
  const item = makeSignalHistoryItem(signal, state.mode, Date.now());
  let opened = false;
  let openingError = null;
  if (signal.action === "OPEN") {
    try {
      await openSignal(signal, state.navigationMode);
      opened = true;
    } catch (error) {
      openingError = `TAB:${error.message}`;
    }
  }
  await patchState({
    buys: engine.stats.buys,
    signals: engine.stats.signals,
    lastSignal: item,
    signalHistory: prependSignalHistory(state.signalHistory, item, MAX_SIGNAL_HISTORY),
    navigations: state.navigations + (opened ? 1 : 0),
    error: openingError ?? state.error,
  });
}

function isAllowedSignalUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:"
      && url.hostname === "axiom.trade"
      && url.pathname.startsWith("/t/");
  } catch {
    return false;
  }
}

async function openSignalInAdjacentTab(signal) {
  if (!isAllowedSignalUrl(signal.url)) throw new Error("SIGNAL_URL_REJECTED");
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const properties = { url: signal.url, active: true };
  if (Number.isInteger(activeTab?.windowId)) properties.windowId = activeTab.windowId;
  if (Number.isInteger(activeTab?.index)) properties.index = activeTab.index + 1;
  await chrome.tabs.create(properties);
}

async function openSignalInCurrentTab(signal) {
  if (!isAllowedSignalUrl(signal.url)) throw new Error("SIGNAL_URL_REJECTED");
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!Number.isInteger(activeTab?.id)) throw new Error("ACTIVE_TAB_UNAVAILABLE");
  await chrome.tabs.update(activeTab.id, { url: signal.url });
}

async function openSignal(signal, navigationMode) {
  if (navigationMode === "CURRENT_TAB") return openSignalInCurrentTab(signal);
  return openSignalInAdjacentTab(signal);
}

async function openStoredSignal(signalId) {
  const signal = state.signalHistory.find((item) => item.id === signalId);
  if (!signal) throw new Error("SIGNAL_NOT_FOUND");
  await openSignal(signal, state.navigationMode);
  await patchState({ navigations: state.navigations + 1 });
}

async function handleRelayMessage(event, localGeneration) {
  if (localGeneration !== generation) return;
  let message;
  try {
    message = JSON.parse(event.data);
  } catch {
    return;
  }
  if (message.type === "STATUS") {
    const connected = message.upstream === "connected";
    const subscriptions = Number(message.subscriptions ?? 0);
    const expectedSubscriptions = Number(message.expected_subscriptions ?? state.expectedSubscriptions);
    const coverageComplete = hasCompleteRelayCoverage(
      state.trackedWallets,
      subscriptions,
      expectedSubscriptions,
    );
    await patchState({
      connection: connected && coverageComplete ? "connected" : (connected ? "error" : "connecting"),
      subscriptions,
      expectedSubscriptions,
      markets: Array.isArray(message.markets)
        ? message.markets.filter((market) => typeof market === "string")
        : [],
      error: connected && !coverageComplete
        ? `Relay покрывает ${subscriptions}/${state.trackedWallets} адресов. Сигналы заблокированы до обновления relay.`
        : (message.error ?? null),
    });
    return;
  }
  if (message.type === "BUY" && engine) {
    if (state.connection !== "connected") return;
    const signal = engine.ingest({
      mint: String(message.mint),
      wallet: String(message.wallet),
      signature: String(message.signature),
      slot: Number(message.slot),
      receivedAtMs: Number(message.received_at_ms),
    });
    await patchState({ buys: engine.stats.buys });
    if (signal) await handleSignal(signal);
    return;
  }
  if (message.type === "ERROR") {
    await patchState({ connection: "error", error: String(message.message ?? "RELAY_ERROR") });
  }
}

function clearTimers() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (openTimer) clearTimeout(openTimer);
  heartbeatTimer = null;
  reconnectTimer = null;
  openTimer = null;
}

async function connectRelay(localGeneration) {
  if (!state.running || localGeneration !== generation) return;
  clearTimers();
  await patchState({ connection: "connecting", subscriptions: 0, error: null });
  let relay;
  try {
    relay = await loadRelayConfig();
  } catch (error) {
    await patchState({ connection: "error", error: error.message });
    return;
  }
  socket = new WebSocket(relay.relay_url);
  openTimer = setTimeout(() => {
    if (socket?.readyState === WebSocket.CONNECTING) socket.close();
  }, 12000);
  socket.onopen = async () => {
    if (localGeneration !== generation) return socket.close();
    clearTimeout(openTimer);
    openTimer = null;
    socket.send(JSON.stringify({ type: "AUTH", token: relay.token }));
    heartbeatTimer = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "PING", at: Date.now() }));
      }
    }, 20000);
    await patchState({ connection: "authorizing" });
  };
  socket.onmessage = (event) => {
    handleRelayMessage(event, localGeneration).catch(() => undefined);
  };
  socket.onerror = () => undefined;
  socket.onclose = async () => {
    clearTimers();
    socket = null;
    if (!state.running || localGeneration !== generation) return;
    await patchState({
      connection: "reconnecting",
      subscriptions: 0,
      reconnects: state.reconnects + 1,
      error: "Relay disconnected",
    });
    reconnectTimer = setTimeout(() => connectRelay(localGeneration), 2000);
  };
}

async function startTracker(mode, navigationMode) {
  if (!NAVIGATION_MODES.has(navigationMode)) throw new Error("UNKNOWN_NAVIGATION_MODE");
  generation += 1;
  const localGeneration = generation;
  if (socket) socket.close();
  clearTimers();
  const config = await loadConfig(mode);
  engine = new ConvergenceEngine(config);
  const priorHistory = Array.isArray(state.signalHistory) ? state.signalHistory : [];
  const priorNavigations = Number(state.navigations ?? 0);
  state = {
    ...DEFAULT_STATE,
    running: true,
    mode,
    rosterRevision: ROSTER_REVISION,
    navigationMode,
    connection: "connecting",
    expectedSubscriptions: config.walletMap.size,
    trackedWallets: config.walletMap.size,
    signalHistory: priorHistory,
    lastSignal: priorHistory[0] ?? null,
    navigations: priorNavigations,
  };
  await persist();
  await connectRelay(localGeneration);
}

async function stopTracker() {
  generation += 1;
  clearTimers();
  if (socket) socket.close();
  socket = null;
  engine = null;
  await patchState({ running: false, connection: "stopped", subscriptions: 0, error: null });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const run = async () => {
    if (message.type === "GET_STATE") return state;
    if (message.type === "START") {
      await startTracker(message.mode, message.navigationMode);
      return state;
    }
    if (message.type === "STOP") {
      await stopTracker();
      return state;
    }
    if (message.type === "TEST_SOUND") {
      await playSignalSound();
      return { ok: true };
    }
    if (message.type === "OPEN_SIGNAL") {
      await openStoredSignal(String(message.signalId ?? ""));
      return state;
    }
    if (message.type === "CLEAR_SIGNALS") {
      await patchState({ signalHistory: [], lastSignal: null });
      return state;
    }
    throw new Error("UNKNOWN_MESSAGE");
  };
  run().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanel();
  await restoreState();
  await persist();
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanel();
  await restoreState();
  if (state.running) await startTracker(state.mode, state.navigationMode);
});

(async () => {
  await configureSidePanel();
  await restoreState();
  if (state.running && !socket) await startTracker(state.mode, state.navigationMode);
})();

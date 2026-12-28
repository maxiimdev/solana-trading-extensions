import {
  DevRadarEngine,
  RADAR_MODES,
  RADAR_MODE_STRICT,
  modeOptions,
} from "./tracker-core.js";
import { decodedPumpEvents, PUMP_PROGRAM } from "./pump-decoder.js";

const ENDPOINTS = [
  "wss://solana-rpc.publicnode.com",
  "wss://solana.publicnode.com",
];
const MAX_SIGNALS = 100;
const STORAGE_STATE = "devRadarState";
const LEGACY_STORAGE_DELTAS = "devRadarCreatorDeltas";
const STORAGE_DELTA_PREFIX = "devRadarCreator:";

const DEFAULT_STATE = {
  running: false,
  connection: "stopped",
  source: "PublicNode · Solana processed logs",
  creatorsLoaded: 0,
  launchesSeen: 0,
  signalsSeen: 0,
  reconnects: 0,
  signals: [],
  error: null,
  snapshotCutoff: null,
  mode: RADAR_MODE_STRICT,
};

let state = { ...DEFAULT_STATE };
let engine = null;
let socket = null;
let endpointIndex = 0;
let heartbeatTimer = null;
let reconnectTimer = null;
let statsTimer = null;
let deltaTimer = null;
let generation = 0;
let dirtyCreators = new Set();
let seenEvents = new Set();
let seenOrder = [];

async function persistState() {
  await chrome.storage.local.set({ [STORAGE_STATE]: state });
}

async function patchState(patch) {
  state = { ...state, ...patch };
  await persistState();
  const text = state.running ? (state.connection === "connected" ? "ON" : "…") : "";
  await chrome.action.setBadgeText({ text });
  if (text) {
    await chrome.action.setBadgeBackgroundColor({
      color: state.connection === "connected" ? "#238466" : "#B47C24",
    });
  }
}

async function loadEngine() {
  const memory = await (await fetch(chrome.runtime.getURL("creator-memory.json"))).json();
  engine = new DevRadarEngine(memory, modeOptions(state.mode));
  const stored = await chrome.storage.local.get(null);
  const deltas = { ...(stored[LEGACY_STORAGE_DELTAS] ?? {}) };
  for (const [key, rows] of Object.entries(stored)) {
    if (key.startsWith(STORAGE_DELTA_PREFIX)) {
      deltas[key.slice(STORAGE_DELTA_PREFIX.length)] = rows;
    }
  }
  engine.restoreDeltas(deltas);
  state = {
    ...state,
    creatorsLoaded: engine.creatorCount(),
    snapshotCutoff: memory.snapshotCutoffUtc ?? null,
  };
}

function rememberEvent(event) {
  const key = `${event.signature}:${event.logIndex}:${event.eventKind}`;
  if (seenEvents.has(key)) return false;
  seenEvents.add(key);
  seenOrder.push(key);
  while (seenOrder.length > 20_000) seenEvents.delete(seenOrder.shift());
  return true;
}

function scheduleStateFlush() {
  if (statsTimer) return;
  statsTimer = setTimeout(async () => {
    statsTimer = null;
    await persistState();
  }, 500);
}

function scheduleDeltaFlush() {
  if (deltaTimer) return;
  deltaTimer = setTimeout(async () => {
    deltaTimer = null;
    const pending = dirtyCreators;
    dirtyCreators = new Set();
    const updates = {};
    for (const creator of pending) {
      const rows = engine?.deltaFor(creator);
      if (rows) updates[`${STORAGE_DELTA_PREFIX}${creator}`] = rows;
    }
    try {
      if (Object.keys(updates).length) await chrome.storage.local.set(updates);
    } catch (error) {
      for (const creator of pending) dirtyCreators.add(creator);
      await patchState({ error: `Не удалось сохранить live-историю: ${error.message}` });
    }
  }, 750);
}

function handleEvent(event) {
  if (!engine || !rememberEvent(event)) return;
  if (event.eventKind === "create") {
    state.launchesSeen += 1;
    const result = engine.ingestCreate(event);
    if (result.changedCreator) {
      state.creatorsLoaded = engine.creatorCount();
      dirtyCreators.add(result.changedCreator);
      scheduleDeltaFlush();
    }
    if (result.signal) {
      state.signalsSeen += 1;
      state.signals = [result.signal, ...state.signals.filter((row) => row.mint !== result.signal.mint)]
        .slice(0, MAX_SIGNALS);
    }
    scheduleStateFlush();
    return;
  }
  if (event.eventKind === "trade") {
    const result = engine.ingestTrade(event);
    if (result.changedCreator) {
      dirtyCreators.add(result.changedCreator);
      scheduleDeltaFlush();
    }
  }
}

function clearConnection() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  heartbeatTimer = null;
  reconnectTimer = null;
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  socket = null;
}

async function connect(localGeneration) {
  if (!state.running || localGeneration !== generation) return;
  clearConnection();
  const endpoint = ENDPOINTS[endpointIndex % ENDPOINTS.length];
  endpointIndex += 1;
  await patchState({
    connection: "connecting",
    error: null,
    source: `PublicNode · ${new URL(endpoint).hostname}`,
  });
  socket = new WebSocket(endpoint);
  socket.onopen = async () => {
    if (localGeneration !== generation) return socket.close();
    socket.send(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "logsSubscribe",
      params: [{ mentions: [PUMP_PROGRAM] }, { commitment: "processed" }],
    }));
    heartbeatTimer = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getSlot", params: [] }));
      }
    }, 20_000);
  };
  socket.onmessage = async (raw) => {
    if (localGeneration !== generation) return;
    let message;
    try {
      message = JSON.parse(raw.data);
    } catch {
      return;
    }
    if (message.id === 1) {
      if (message.error) {
        await patchState({ connection: "error", error: `Subscription: ${message.error.message}` });
        socket.close();
      } else {
        await patchState({ connection: "connected", error: null });
      }
      return;
    }
    for (const event of decodedPumpEvents(message)) handleEvent(event);
  };
  socket.onerror = () => undefined;
  socket.onclose = async () => {
    if (localGeneration !== generation || !state.running) return;
    clearConnection();
    await patchState({
      connection: "reconnecting",
      reconnects: state.reconnects + 1,
      error: "Поток прервался, переподключаюсь",
    });
    reconnectTimer = setTimeout(() => connect(localGeneration), 2_000);
  };
}

async function start() {
  generation += 1;
  if (!engine) await loadEngine();
  state = { ...state, running: true, connection: "connecting", error: null };
  await persistState();
  await connect(generation);
  return state;
}

async function stop() {
  generation += 1;
  clearConnection();
  await patchState({ running: false, connection: "stopped", error: null });
  return state;
}

async function navigate(url) {
  if (!String(url).startsWith("https://axiom.trade/")) throw new Error("URL_NOT_ALLOWED");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("ACTIVE_TAB_NOT_FOUND");
  await chrome.tabs.update(tab.id, { url, active: true });
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const run = async () => {
    await bootPromise;
    if (message.type === "GET_STATE") return state;
    if (message.type === "START") return start();
    if (message.type === "STOP") return stop();
    if (message.type === "SET_MODE") {
      const mode = String(message.mode ?? "");
      if (!RADAR_MODES[mode]) throw new Error("UNKNOWN_MODE");
      if (!engine) await loadEngine();
      engine.setOptions(modeOptions(mode));
      await patchState({ mode });
      return state;
    }
    if (message.type === "CLEAR_SIGNALS") {
      state = { ...state, signals: [] };
      await persistState();
      return state;
    }
    if (message.type === "NAVIGATE") return navigate(String(message.url ?? ""));
    throw new Error("UNKNOWN_MESSAGE");
  };
  run().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

async function initialize() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_STATE);
    state = { ...DEFAULT_STATE, ...(stored[STORAGE_STATE] ?? {}) };
    if (!RADAR_MODES[state.mode]) state.mode = RADAR_MODE_STRICT;
    await loadEngine();
    await persistState();
    if (state.running) await start();
  } catch (error) {
    state = {
      ...state,
      running: false,
      connection: "error",
      error: `Не удалось запустить радар: ${error.message}`,
    };
    await persistState();
  }
}

const bootPromise = initialize();

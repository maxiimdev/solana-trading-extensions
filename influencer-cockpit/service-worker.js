import { MintActionDeduper } from "./signal-dedupe.js";
import {
  SOCKET_STALE_AFTER_MS,
  offlineConsoleSnapshot,
  privateLinkConfigured,
  replayableSignals,
  recoverableDeviceAuthError,
  socketMessageIsFresh,
} from "./connection-health.js";

const STATE = {
  socket: null,
  authenticated: false,
  reconnectTimer: null,
  keepaliveTimer: null,
  pending: new Map(),
  pendingTrackerSounds: new Map(),
  soundedSignals: new Set(),
  commandSequence: 0,
  connectStartedAt: 0,
  lastSocketMessageAt: 0,
  socketWatchdogTimer: null,
  deployment: null,
};

const TAB_DEDUPER = new MintActionDeduper(1000);
const DB_NAME = "influencer-private-device-v2";
const DB_STORE = "keys";
const DEVICE_KEY_ID = "device-hmac-raw-v2";

const bytesToB64url = (bytes) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

const utf8 = (value) => new TextEncoder().encode(value);

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
}

async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(value)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function openDeviceDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getDeviceKey() {
  const db = await openDeviceDb();
  const encoded = await new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(DEVICE_KEY_ID);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
  if (!encoded) return null;
  const normalized = String(encoded).replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const raw = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  try {
    return await crypto.subtle.importKey(
      "raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
  } finally {
    raw.fill(0);
  }
}

async function getEncodedDeviceKey() {
  const db = await openDeviceDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(DEVICE_KEY_ID);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}

async function storeDeviceKey(encoded) {
  const db = await openDeviceDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).put(encoded, DEVICE_KEY_ID);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function deleteDeviceKey() {
  const db = await openDeviceDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).delete(DEVICE_KEY_ID);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function createDeviceKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const encoded = bytesToB64url(raw);
  const key = await crypto.subtle.importKey(
    "raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  await storeDeviceKey(encoded);
  raw.fill(0);
  return { key, encoded };
}

async function hmacSign(key, message) {
  return bytesToB64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(message))));
}

async function deployment() {
  if (STATE.deployment) return STATE.deployment;
  const response = await fetch(chrome.runtime.getURL("deployment.json"));
  if (!response.ok) throw new Error("PRIVATE_DEPLOYMENT_CONFIG_MISSING");
  const value = await response.json();
  if (value.schema_version !== "influencer_private_extension_v1" || !value.websocket_url) {
    throw new Error("PRIVATE_DEPLOYMENT_CONFIG_INVALID");
  }
  STATE.deployment = value;
  return value;
}

function rememberSound(key) {
  STATE.soundedSignals.add(key);
  if (STATE.soundedSignals.size > 2000) {
    STATE.soundedSignals.delete(STATE.soundedSignals.values().next().value);
  }
}

async function saveStatus(status, detail = "") {
  await chrome.storage.local.set({
    connectionStatus: status,
    connectionDetail: detail,
    connectionUpdatedAt: Date.now(),
  });
  await chrome.action.setBadgeText({ text: status === "connected" ? "LIVE" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#2d8f83" });
}

async function ensureOffscreen() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url],
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["AUDIO_PLAYBACK"],
    justification: "Play distinct tracker and execution convergence sounds",
  });
}

async function playSound(signal, purpose, enabled) {
  if (!enabled) return;
  const mint = signal.mint;
  const soundKey = `${purpose}:${mint}`;
  if (STATE.soundedSignals.has(soundKey)) return;
  if (purpose === "execution") {
    const pending = STATE.pendingTrackerSounds.get(mint);
    if (pending) clearTimeout(pending);
    STATE.pendingTrackerSounds.delete(mint);
    rememberSound(soundKey);
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ type: "PLAY_SIGNAL", purpose: "execution", tier: signal.tier });
    return;
  }
  if (STATE.pendingTrackerSounds.has(mint)) return;
  const timer = setTimeout(async () => {
    STATE.pendingTrackerSounds.delete(mint);
    if (STATE.soundedSignals.has(`execution:${mint}`)) return;
    rememberSound(soundKey);
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ type: "PLAY_SIGNAL", purpose: "tracker", tier: signal.tier });
  }, 300);
  STATE.pendingTrackerSounds.set(mint, timer);
}

async function handleSignal(payload, { replay = false } = {}) {
  const signal = payload?.signal;
  if (!signal?.mint || !signal?.axiom_url) return;
  const stored = await chrome.storage.local.get({
    openAxiom: true, soundEnabled: true, openedMints: [], recentSignals: [],
  });
  if (replay && stored.openedMints.includes(signal.mint)) return;
  const recentSignals = [
    { ...signal, purpose: payload.purpose ?? "tracker", execution: payload.execution },
    ...stored.recentSignals.filter((row) => row.mint !== signal.mint),
  ].slice(0, 40);
  await chrome.storage.local.set({
    lastSignal: signal,
    lastExecution: payload.execution ?? { mode: "shadow", status: "alert_only" },
    recentSignals,
  });
  const purpose = payload.purpose === "execution" ? "execution" : "tracker";
  await playSound(signal, purpose, stored.soundEnabled);
  const claimed = await TAB_DEDUPER.claim(
    signal.mint,
    async () => (await chrome.storage.local.get({ openedMints: [] })).openedMints,
    async (openedMints) => chrome.storage.local.set({ openedMints }),
  );
  if (claimed && stored.openAxiom) {
    await chrome.tabs.create({ url: signal.axiom_url, active: true });
  }
}

async function authenticateSocket(socket, challenge) {
  const stored = await chrome.storage.local.get({
    privateClientId: "", pendingActivationCode: "", privateDeviceLabel: "Friend Chrome",
  });
  let key = await getDeviceKey();
  if (stored.privateClientId && !key) {
    await chrome.storage.local.remove(["privateClientId", "privatePrincipalId"]);
    stored.privateClientId = "";
    await saveStatus("activating", "Восстанавливаю локальный ключ устройства…");
  }
  if (stored.privateClientId) {
    const message = [
      "INFLUENCER-DEVICE-AUTH-V1",
      stored.privateClientId,
      challenge.challengeId,
      challenge.nonce,
      challenge.issuedAt,
    ].join("\n");
    socket.send(JSON.stringify({
      type: "AUTH",
      clientId: stored.privateClientId,
      signature: await hmacSign(key, message),
    }));
    return;
  }
  const config = await deployment();
  const activationToken = stored.pendingActivationCode || config.bootstrap_activation_token || "";
  if (!activationToken) throw new Error("ACTIVATION_CODE_REQUIRED");
  let encoded;
  if (!key) {
    const created = await createDeviceKey();
    key = created.key;
    encoded = created.encoded;
  } else {
    encoded = await getEncodedDeviceKey();
    if (!encoded) throw new Error("DEVICE_KEY_RECOVERY_FAILED");
  }
  socket.send(JSON.stringify({
    type: "ENROLL",
    activationToken,
    deviceKey: encoded,
    label: stored.privateDeviceLabel,
  }));
}

async function handleSocketMessage(event) {
  let payload;
  try {
    payload = JSON.parse(event.data);
    STATE.lastSocketMessageAt = Date.now();
  } catch (error) {
    await saveStatus("error", `Неверное сообщение: ${String(error).slice(0, 80)}`);
    return;
  }
  if (payload.type === "AUTH_CHALLENGE") {
    try {
      await authenticateSocket(STATE.socket, payload);
    } catch (error) {
      await saveStatus("setup", String(error.message || error));
      STATE.socket?.close();
    }
    return;
  }
  if (payload.type === "ENROLLED") {
    await chrome.storage.local.set({
      privateClientId: payload.clientId,
      privatePrincipalId: payload.principalId,
    });
    await chrome.storage.local.remove("pendingActivationCode");
    await saveStatus("activating", "Устройство привязано. Проверяю защищённый вход…");
    STATE.socket?.close();
    return;
  }
  if (payload.type === "AUTH_OK") {
    STATE.authenticated = true;
    STATE.commandSequence = 0;
    await chrome.storage.local.set({ privatePrincipalId: payload.principalId });
    await saveStatus("connected", `Приватный профиль ${payload.principalId} на связи`);
    sendCommand("GET_SNAPSHOT").catch(() => {});
    return;
  }
  if (payload.type === "AUTH_ERROR") {
    const stored = await chrome.storage.local.get({ privateClientId: "" });
    const config = await deployment().catch(() => ({}));
    if (
      stored.privateClientId
      && config.bootstrap_activation_token
      && recoverableDeviceAuthError(payload.error)
    ) {
      await deleteDeviceKey();
      await chrome.storage.local.remove(["privateClientId", "privatePrincipalId"]);
      await chrome.storage.local.set({ privateEnabled: true });
      await saveStatus("activating", "Перепривязываю это устройство…");
      STATE.socket?.close();
      return;
    }
    if (!stored.privateClientId) {
      await deleteDeviceKey();
      await chrome.storage.local.remove("pendingActivationCode");
      await chrome.storage.local.set({ privateEnabled: false });
    }
    await saveStatus("blocked", payload.error || "Доступ отклонён");
    return;
  }
  if (payload.type === "INFLUENCER_SIGNAL") {
    await handleSignal(payload);
    return;
  }
  if (payload.type === "CONSOLE_SNAPSHOT") {
    await chrome.storage.local.set({ consoleSnapshot: payload });
    for (const missed of replayableSignals(payload.recent_signals)) {
      await handleSignal(missed, { replay: true });
    }
    return;
  }
  if (payload.type === "COMMAND_RESPONSE") {
    const pending = STATE.pending.get(payload.requestId);
    if (!pending) return;
    STATE.pending.delete(payload.requestId);
    clearTimeout(pending.timer);
    if (payload.ok) pending.resolve(payload.value);
    else pending.reject(new Error(payload.error || "Команда отклонена"));
    return;
  }
  if (payload.type === "EXECUTION_RESULT" || payload.type === "PROFILE_STOPPED") {
    const stored = await chrome.storage.local.get({ executionNotices: [] });
    await chrome.storage.local.set({
      executionNotices: [payload, ...stored.executionNotices].slice(0, 30),
    });
  }
}

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function privateLinkReady() {
  return Boolean(
    STATE.authenticated
    && STATE.socket
    && STATE.socket.readyState === WebSocket.OPEN
    && socketMessageIsFresh(STATE.lastSocketMessageAt)
  );
}

async function ensurePrivateLink(timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let staleSocketReplaced = false;
  await connect();
  while (Date.now() < deadline) {
    if (privateLinkReady()) return STATE.socket;
    const socket = STATE.socket;
    if (!socket) {
      await connect();
    } else if (
      !staleSocketReplaced
      && STATE.connectStartedAt
      && Date.now() - STATE.connectStartedAt > 5_000
    ) {
      staleSocketReplaced = true;
      STATE.socket = null;
      STATE.authenticated = false;
      try { socket.close(4001, "reauthenticate"); } catch {}
      await connect();
    }
    await pause(100);
  }
  const stored = await chrome.storage.local.get({ connectionDetail: "" });
  const detail = String(stored.connectionDetail || "VPS-пульт не ответил");
  throw new Error(`Приватный пульт не подключился: ${detail}`);
}

function sendCommand(command, payload = {}) {
  return new Promise(async (resolve, reject) => {
    try {
      const socket = await ensurePrivateLink();
      const stored = await chrome.storage.local.get({ privateClientId: "" });
      const key = await getDeviceKey();
      if (!stored.privateClientId || !key) throw new Error("DEVICE_AUTH_MISSING");
      const requestId = crypto.randomUUID();
      const sequence = ++STATE.commandSequence;
      const payloadDigest = await sha256Hex(stableJson(payload));
      const message = [
        "INFLUENCER-COMMAND-V1",
        stored.privateClientId,
        sequence,
        requestId,
        command,
        payloadDigest,
      ].join("\n");
      const timeoutMs = ["GUARDED_BUY", "FAST_SELL"].includes(command)
        ? 65_000 : 35_000;
      const timer = setTimeout(() => {
        STATE.pending.delete(requestId);
        reject(new Error(`Приватный пульт не ответил за ${timeoutMs / 1000} секунд`));
      }, timeoutMs);
      STATE.pending.set(requestId, { resolve, reject, timer });
      socket.send(JSON.stringify({
        type: "COMMAND", requestId, sequence, command, payload,
        signature: await hmacSign(key, message),
      }));
    } catch (error) {
      reject(error);
    }
  });
}

async function connect() {
  const stored = await chrome.storage.local.get({
    privateClientId: "", pendingActivationCode: "", privateEnabled: true,
  });
  if (STATE.socket && [WebSocket.OPEN, WebSocket.CONNECTING].includes(STATE.socket.readyState)) return;
  let config;
  try {
    config = await deployment();
  } catch (error) {
    await saveStatus("error", String(error.message || error));
    return;
  }
  if (!privateLinkConfigured(stored, config)) {
    await saveStatus("setup", "Введи одноразовый код активации");
    return;
  }
  if (!stored.privateEnabled) {
    await chrome.storage.local.set({ privateEnabled: true });
  }
  const socket = new WebSocket(config.websocket_url);
  STATE.socket = socket;
  STATE.authenticated = false;
  STATE.connectStartedAt = Date.now();
  STATE.lastSocketMessageAt = Date.now();
  socket.onopen = async () => {
    await saveStatus("auth", "Проверяю привязанное устройство…");
    clearInterval(STATE.keepaliveTimer);
    STATE.keepaliveTimer = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "PING" }));
    }, 15_000);
    clearInterval(STATE.socketWatchdogTimer);
    STATE.socketWatchdogTimer = setInterval(() => {
      if (
        STATE.socket === socket
        && socket.readyState === WebSocket.OPEN
        && !socketMessageIsFresh(STATE.lastSocketMessageAt)
      ) {
        STATE.socket = null;
        STATE.authenticated = false;
        try { socket.close(4002, `stale>${SOCKET_STALE_AFTER_MS}`); } catch {}
        connect();
      }
    }, 5_000);
  };
  socket.onmessage = (event) => {
    if (STATE.socket === socket) handleSocketMessage(event);
  };
  socket.onerror = async () => {
    if (STATE.socket === socket) await saveStatus("offline", "VPS-пульт недоступен");
  };
  socket.onclose = async (event) => {
    if (STATE.socket !== socket) return;
    clearInterval(STATE.keepaliveTimer);
    clearInterval(STATE.socketWatchdogTimer);
    STATE.authenticated = false;
    STATE.connectStartedAt = 0;
    STATE.lastSocketMessageAt = 0;
    STATE.socket = null;
    for (const pending of STATE.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Связь с приватным пультом потеряна"));
    }
    STATE.pending.clear();
    if (![1000, 4403].includes(event.code)) {
      await saveStatus("offline", "Переподключаю приватный пульт…");
    }
    clearTimeout(STATE.reconnectTimer);
    STATE.reconnectTimer = setTimeout(connect, event.code === 4403 ? 10_000 : 2_000);
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "AXIOM_GUARD_COMMAND") {
    const allowed = new Set(["GET_SNAPSHOT", "GUARDED_BUY", "FAST_SELL"]);
    if (!allowed.has(message.command)) {
      sendResponse({ ok: false, error: "AXIOM_GUARD_COMMAND_NOT_ALLOWED" });
      return false;
    }
    sendCommand(message.command, message.payload)
      .then((value) => sendResponse({ ok: true, value }))
      .catch(async (error) => {
        if (message.command === "GET_SNAPSHOT") {
          const stored = await chrome.storage.local.get({ consoleSnapshot: null });
          const cached = offlineConsoleSnapshot(stored.consoleSnapshot);
          if (cached) {
            sendResponse({ ok: true, value: cached });
            return;
          }
        }
        sendResponse({ ok: false, error: String(error.message || error) });
      });
    return true;
  }
  if (message?.type === "CONSOLE_COMMAND") {
    sendCommand(message.command, message.payload)
      .then((value) => sendResponse({ ok: true, value }))
      .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === "ACTIVATE_PRIVATE_DEVICE") {
    chrome.storage.local.set({
      pendingActivationCode: String(message.activationCode || "").trim(),
      privateDeviceLabel: String(message.deviceLabel || "Friend Chrome").trim(),
      privateEnabled: true,
    }).then(() => {
      if (STATE.socket) STATE.socket.close();
      connect();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (message?.type === "RECONNECT_BRIDGE") {
    if (STATE.socket) STATE.socket.close();
    connect();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  connect();
});
chrome.runtime.onStartup.addListener(connect);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.pendingActivationCode || changes.privateEnabled) {
    if (STATE.socket) STATE.socket.close();
    connect();
  }
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
connect();

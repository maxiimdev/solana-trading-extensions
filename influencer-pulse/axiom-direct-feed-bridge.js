(() => {
  const CONFIG = "IPV2_AXIOM_DIRECT_CONFIG_V1";
  const BUY = "IPV2_AXIOM_DIRECT_BUY_V1";
  const STATUS = "IPV2_AXIOM_DIRECT_STATUS_V1";
  const URL = "wss://eucalyptus-unified.axiom.trade/ws";
  const MAX_WALLETS = 250;
  const MAX_SEEN = 20_000;
  const RECONNECT_DELAYS = [250, 500, 1_000, 2_000, 4_000, 10_000];

  let enabled = false;
  let wallets = new Map();
  let socket = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let generation = 0;
  const seen = new Set();
  const seenOrder = [];

  function emit(message) {
    window.postMessage(message, location.origin);
  }

  function emitStatus(state, extra = {}) {
    emit({
      type: STATUS,
      state,
      atMs: Date.now(),
      enabled,
      trackedWallets: wallets.size,
      ...extra,
    });
  }

  function remember(key) {
    if (!key || seen.has(key)) return false;
    seen.add(key);
    seenOrder.push(key);
    while (seenOrder.length > MAX_SEEN) {
      seen.delete(seenOrder.shift());
    }
    return true;
  }

  function closeSocket(reason = "disabled") {
    ++generation;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectAttempt = 0;
    const old = socket;
    socket = null;
    if (old) {
      old.onopen = null;
      old.onmessage = null;
      old.onerror = null;
      old.onclose = null;
      try { old.close(); } catch {}
    }
    emitStatus("closed", { reason });
  }

  function scheduleReconnect(localGeneration) {
    if (!enabled || location.pathname !== "/pulse" || localGeneration !== generation) return;
    const delayMs = RECONNECT_DELAYS[Math.min(reconnectAttempt, RECONNECT_DELAYS.length - 1)];
    reconnectAttempt += 1;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
  }

  function emitBuy(row) {
    if (!Array.isArray(row) || Number(row[0]) !== 1 || row.length < 28) return;
    const walletAddress = String(row[2] ?? "");
    const label = wallets.get(walletAddress);
    if (!label) return;
    const type = String(row[15] ?? "").trim().toLowerCase();
    if (type !== "buy") return;

    const signature = String(row[3] ?? "");
    const pairAddress = String(row[5] ?? "");
    const tokenAddress = String(row[6] ?? "");
    const transactionTimeMs = Number(row[1]);
    const pairCreatedAtMs = Number(row[16]);
    if (!signature || !pairAddress || !tokenAddress || !Number.isFinite(transactionTimeMs)) return;

    const replayKey = [signature, walletAddress, pairAddress, tokenAddress, type].join(":");
    if (!remember(replayKey)) return;

    emit({
      type: BUY,
      event: {
        source: "AXIOM_EUCALYPTUS",
        label,
        walletAddress,
        signature,
        pairAddress,
        tokenAddress,
        transactionTimeMs,
        pairCreatedAtMs: Number.isFinite(pairCreatedAtMs) ? pairCreatedAtMs : null,
        detailedTypeCode: row[4],
        tokenName: String(row[20] ?? ""),
        tokenTicker: String(row[21] ?? ""),
        realProtocol: String(row[25] ?? ""),
        isMigrated: row[26] === true,
        receivedAtMs: Date.now(),
      },
    });
  }

  function handleFrame(raw) {
    let frame;
    try { frame = JSON.parse(raw); }
    catch { return; }
    if (!Array.isArray(frame) || Number(frame[0]) !== 0 || !Array.isArray(frame[1])) return;
    for (const row of frame[1]) emitBuy(row);
  }

  function connect() {
    if (!enabled || location.pathname !== "/pulse") return;
    if (socket?.readyState === WebSocket.OPEN) {
      emitStatus("open");
      return;
    }
    if (socket?.readyState === WebSocket.CONNECTING) {
      emitStatus("connecting");
      return;
    }

    const localGeneration = ++generation;
    emitStatus("connecting");
    let ws;
    try { ws = new WebSocket(URL); }
    catch (error) {
      emitStatus("error", { reason: String(error?.message ?? error).slice(0, 160) });
      scheduleReconnect(localGeneration);
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws || localGeneration !== generation) return;
      reconnectAttempt = 0;
      emitStatus("open");
    };
    ws.onmessage = (event) => {
      if (socket !== ws || localGeneration !== generation || typeof event.data !== "string") return;
      handleFrame(event.data);
    };
    ws.onerror = () => {
      if (socket === ws && localGeneration === generation) emitStatus("error", { reason: "WS_ERROR" });
    };
    ws.onclose = (event) => {
      if (socket !== ws || localGeneration !== generation) return;
      socket = null;
      emitStatus("closed", { code: event.code, reason: String(event.reason ?? "").slice(0, 160) });
      scheduleReconnect(localGeneration);
    };
  }

  function applyConfig(data) {
    const next = new Map();
    if (Array.isArray(data?.wallets)) {
      for (const row of data.wallets.slice(0, MAX_WALLETS)) {
        const wallet = String(row?.trackedWalletAddress ?? "").trim();
        const name = String(row?.name ?? "").trim().slice(0, 80);
        if (wallet && name && !next.has(wallet)) next.set(wallet, name);
      }
    }
    wallets = next;
    enabled = data?.enabled === true && wallets.size > 0;

    if (!enabled || location.pathname !== "/pulse") {
      closeSocket(!enabled ? "disabled" : "not-pulse");
      return;
    }
    connect();
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type !== CONFIG) return;
    applyConfig(event.data);
  });

  window.addEventListener("pagehide", () => closeSocket("pagehide"));
})();
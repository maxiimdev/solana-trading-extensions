const elements = {
  toggle: document.getElementById("toggleButton"),
  statusBar: document.getElementById("statusBar"),
  statusTitle: document.getElementById("statusTitle"),
  statusDetail: document.getElementById("statusDetail"),
  launchCount: document.getElementById("launchCount"),
  signalCount: document.getElementById("signalCount"),
  creatorCount: document.getElementById("creatorCount"),
  clear: document.getElementById("clearButton"),
  feed: document.getElementById("feed"),
  empty: document.getElementById("emptyState"),
  snapshot: document.getElementById("snapshotText"),
  modeButtons: [...document.querySelectorAll(".mode-choice")],
  rulePrimary: document.getElementById("rulePrimary"),
  rulePrimaryDetail: document.getElementById("rulePrimaryDetail"),
  ruleSecondary: document.getElementById("ruleSecondary"),
  ruleSecondaryDetail: document.getElementById("ruleSecondaryDetail"),
};

let currentState = null;

const MODES = {
  light3: {
    name: "Лайт",
    primary: "1–3 монеты",
    primaryDetail: "все ≥$20K или MIG",
    secondary: "MIG не обяз.",
    secondaryDetail: "берём до 3 свежих",
  },
  strict5: {
    name: "Строгий",
    primary: "1–5 монет",
    primaryDetail: "минимум 60% good",
    secondary: "40%+ MIG",
    secondaryDetail: "до 2 свежих good",
  },
};

function shortAddress(value) {
  const text = String(value ?? "");
  return text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-5)}` : text;
}

function money(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "$20K+";
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `$${Math.round(amount / 1_000)}K`;
  return `$${Math.round(amount)}`;
}

function ageText(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - Number(timestamp)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}

function coinLabel(signal) {
  if (signal.symbol) return `$${signal.symbol}`;
  if (signal.name) return signal.name;
  return shortAddress(signal.mint);
}

function historyCell(coin) {
  const cell = document.createElement("div");
  cell.className = `history-cell${coin.migrated ? " migrated" : ""}`;
  const title = document.createElement("strong");
  title.textContent = coin.symbol ? `$${coin.symbol}` : shortAddress(coin.mint);
  const status = document.createElement("span");
  status.textContent = coin.migrated ? "MIG" : money(coin.peakCapUsd);
  cell.append(title, status);
  return cell;
}

function signalButton(signal) {
  const button = document.createElement("button");
  button.type = "button";
  const signalMode = MODES[signal.mode] ? signal.mode : "strict5";
  button.className = `signal ${signalMode}`;
  button.setAttribute("aria-label", `Открыть ${coinLabel(signal)} в текущей вкладке`);

  const top = document.createElement("div");
  top.className = "signal-top";
  const name = document.createElement("div");
  name.className = "coin-name";
  const title = document.createElement("strong");
  title.textContent = coinLabel(signal);
  const subtitle = document.createElement("span");
  subtitle.textContent = signal.name && signal.symbol ? signal.name : shortAddress(signal.mint);
  name.append(title, subtitle);
  const meta = document.createElement("div");
  meta.className = "signal-meta";
  const mode = document.createElement("span");
  mode.className = "signal-mode";
  mode.textContent = MODES[signalMode].name;
  const age = document.createElement("span");
  age.className = "signal-age";
  age.textContent = ageText(signal.receivedAtMs);
  meta.append(mode, age);
  top.append(name, meta);

  const evidence = document.createElement("div");
  evidence.className = "evidence-line";
  const migration = document.createElement("strong");
  const size = Number(signal.historySize ?? signal.history?.length ?? 5);
  migration.textContent = `${signal.migrationCount}/${size} MIG`;
  const cap = document.createElement("span");
  const newest = Number(signal.newestGoodCount ?? (signalMode === "light3" ? 3 : 2));
  cap.textContent = `· ${signal.capCount}/${size} ≥$20K/MIG · latest ${newest} ✓`;
  evidence.append(migration, cap);

  const rail = document.createElement("div");
  rail.className = "history-rail";
  rail.style.gridTemplateColumns = `repeat(${Math.max(1, size)}, minmax(0, 1fr))`;
  for (const coin of [...signal.history].reverse()) rail.append(historyCell(coin));

  const creator = document.createElement("div");
  creator.className = "creator-line";
  creator.textContent = `dev ${shortAddress(signal.creator)} · открыть в текущей вкладке`;

  button.append(top, evidence, rail, creator);
  button.addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({ type: "NAVIGATE", url: signal.url });
    if (response?.error) throw new Error(response.error);
  });
  return button;
}

function render(state) {
  currentState = state;
  const mode = MODES[state.mode] ? state.mode : "strict5";
  const visual = state.connection === "connected"
    ? "connected"
    : (["connecting", "reconnecting"].includes(state.connection) ? "connecting"
      : (state.connection === "error" ? "error" : "stopped"));
  elements.statusBar.className = `status-bar ${visual}`;
  const title = {
    connected: "Подключено",
    connecting: "Подключаю поток…",
    reconnecting: "Переподключаюсь…",
    error: "Ошибка потока",
    stopped: "Остановлен",
  }[state.connection] ?? state.connection;
  elements.statusTitle.textContent = title;
  elements.statusDetail.textContent = state.error
    || (state.connection === "connected" ? state.source : (state.running ? "Ожидаю Solana" : "Запусти радар"));
  elements.toggle.textContent = state.running ? "Stop" : "Start";
  elements.toggle.classList.toggle("running", Boolean(state.running));
  elements.launchCount.textContent = Number(state.launchesSeen ?? 0).toLocaleString("ru-RU");
  elements.signalCount.textContent = Number(state.signalsSeen ?? 0).toLocaleString("ru-RU");
  elements.creatorCount.textContent = Number(state.creatorsLoaded ?? 0).toLocaleString("ru-RU");
  for (const button of elements.modeButtons) {
    const active = button.dataset.mode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  elements.rulePrimary.textContent = MODES[mode].primary;
  elements.rulePrimaryDetail.textContent = MODES[mode].primaryDetail;
  elements.ruleSecondary.textContent = MODES[mode].secondary;
  elements.ruleSecondaryDetail.textContent = MODES[mode].secondaryDetail;
  elements.snapshot.textContent = state.snapshotCutoff
    ? `память до ${new Date(state.snapshotCutoff).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}`
    : "история загружается…";
  elements.feed.replaceChildren(...(state.signals ?? []).map(signalButton));
  elements.empty.classList.toggle("hidden", Boolean(state.signals?.length));
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

elements.toggle.addEventListener("click", async () => {
  elements.toggle.disabled = true;
  try {
    render(await send({ type: currentState?.running ? "STOP" : "START" }));
  } finally {
    elements.toggle.disabled = false;
  }
});

elements.clear.addEventListener("click", async () => {
  render(await send({ type: "CLEAR_SIGNALS" }));
});

for (const button of elements.modeButtons) {
  button.addEventListener("click", async () => {
    if (button.dataset.mode === currentState?.mode) return;
    for (const item of elements.modeButtons) item.disabled = true;
    try {
      render(await send({ type: "SET_MODE", mode: button.dataset.mode }));
    } finally {
      for (const item of elements.modeButtons) item.disabled = false;
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.devRadarState?.newValue) {
    render(changes.devRadarState.newValue);
  }
});

send({ type: "GET_STATE" }).then(render).catch((error) => {
  render({
    running: false,
    connection: "error",
    error: error.message,
    launchesSeen: 0,
    signalsSeen: 0,
    creatorsLoaded: 0,
    signals: [],
  });
});

setInterval(() => {
  if (currentState) render(currentState);
}, 15_000);

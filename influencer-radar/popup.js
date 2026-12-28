const elements = {
  statusCard: document.getElementById("statusCard"),
  statusText: document.getElementById("statusText"),
  statusDetail: document.getElementById("statusDetail"),
  modePicker: document.getElementById("modePicker"),
  modeSummary: document.getElementById("modeSummary"),
  navigationPicker: document.getElementById("navigationPicker"),
  navigationSummary: document.getElementById("navigationSummary"),
  navigationHint: document.getElementById("navigationHint"),
  buyCount: document.getElementById("buyCount"),
  signalCount: document.getElementById("signalCount"),
  navigationCount: document.getElementById("navigationCount"),
  signalList: document.getElementById("signalList"),
  emptyState: document.getElementById("emptyState"),
  clearButton: document.getElementById("clearButton"),
  primaryButton: document.getElementById("primaryButton"),
  soundButton: document.getElementById("soundButton"),
};

let currentState = null;

function selectedMode() {
  return document.querySelector('input[name="mode"]:checked').value;
}

function selectedNavigationMode() {
  return document.querySelector('input[name="navigationMode"]:checked').value;
}

const MODE_LABELS = {
  ANY2_UNIFIED: "ANY 2 / 152 · 30 SEC",
  ANY2_UNLIMITED: "ANY 2 / 152 · NO LIMIT",
  ANY2_ALL73: "ANY 2 / 73 · 5 SEC",
  ANY2_ALL39: "ANY 2 / 39 · 5 SEC",
  ALL_TOPS: "ALL TOPS · 5 SEC",
  TOP10_SINGLE: "TOP 10 · SINGLE",
};

const NAVIGATION_LABELS = {
  ADJACENT_TAB: "СОСЕДНЯЯ ВКЛАДКА",
  CURRENT_TAB: "ЗАМЕНИТЬ ТЕКУЩУЮ",
};

const NAVIGATION_HINTS = {
  ADJACENT_TAB: "Сигнал откроет Axiom в соседней вкладке. Нажми строку, чтобы открыть снова.",
  CURRENT_TAB: "Сигнал заменит ссылку в активной вкладке на Axiom. Нажми строку, чтобы открыть снова.",
};

const MARKET_LABELS = {
  PUMP_AND_CUSTOM_PAIRS: "Pump + пары",
  RAYDIUM_LAUNCHLAB_STONK: "Stonk / LaunchLab",
};

function marketSummary(markets) {
  const labels = (Array.isArray(markets) ? markets : [])
    .map((market) => MARKET_LABELS[market])
    .filter(Boolean);
  return labels.length ? labels.join(" · ") : "Проверяю рынки";
}

function shortMint(mint) {
  return `${mint.slice(0, 5)}…${mint.slice(-4)}`;
}

function localTime(timestamp) {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(timestamp));
}

function renderSignals(history) {
  const rows = Array.isArray(history) ? history : [];
  elements.signalList.replaceChildren();
  elements.emptyState.classList.toggle("hidden", rows.length > 0);
  elements.clearButton.disabled = rows.length === 0;
  for (const [index, signal] of rows.entries()) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "signal-row";
    button.dataset.signalId = signal.id;
    button.setAttribute("aria-label", `Открыть ${signal.labels.join(" и ")} выбранным способом`);

    const rail = document.createElement("span");
    rail.className = "signal-rail";
    rail.textContent = String(index + 1).padStart(2, "Wallet 180");

    const content = document.createElement("span");
    content.className = "signal-content";
    const top = document.createElement("span");
    top.className = "signal-top";
    const names = document.createElement("strong");
    names.textContent = signal.labels.join(" + ");
    const time = document.createElement("time");
    time.dateTime = new Date(signal.at).toISOString();
    time.textContent = localTime(signal.at);
    top.append(names, time);

    const bottom = document.createElement("span");
    bottom.className = "signal-bottom";
    const timing = document.createElement("b");
    timing.textContent = signal.mode === "ANY2_UNLIMITED"
      ? "no limit"
      : (signal.windowMs === 0 ? "same tick" : `${(signal.windowMs / 1000).toFixed(2)}s`);
    const tier = document.createElement("span");
    tier.textContent = signal.tier;
    const mint = document.createElement("code");
    mint.textContent = shortMint(signal.mint);
    bottom.append(timing, tier, mint);
    content.append(top, bottom);

    const arrow = document.createElement("span");
    arrow.className = "signal-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    button.append(rail, content, arrow);
    button.addEventListener("click", () => {
      button.disabled = true;
      send({ type: "OPEN_SIGNAL", signalId: signal.id }).catch((error) => {
        button.disabled = false;
        elements.statusDetail.textContent = error.message;
      });
    });
    elements.signalList.append(button);
  }
}

function render(state) {
  currentState = state;
  const visual = state.connection === "connected"
    ? "connected"
    : (["connecting", "authorizing", "reconnecting"].includes(state.connection) ? "connecting" : (state.connection === "error" ? "error" : "stopped"));
  elements.statusCard.className = `status-copy ${visual}`;
  const titles = {
    connected: "Трекер работает",
    connecting: "Подключаюсь…",
    authorizing: "Проверяю доступ…",
    reconnecting: "Переподключаюсь…",
    error: state.error?.startsWith("Relay покрывает") ? "Нужен relay" : "Нет соединения",
    stopped: "Остановлен",
  };
  elements.statusText.textContent = titles[state.connection] ?? state.connection;
  if (state.connection === "connected") {
    elements.statusDetail.textContent = `${state.trackedWallets ?? state.expectedSubscriptions} адресов · relay ${state.subscriptions}/${state.trackedWallets ?? state.expectedSubscriptions} · ${marketSummary(state.markets)}`;
  } else if (state.error) {
    elements.statusDetail.textContent = state.error;
  } else {
    elements.statusDetail.textContent = state.running ? "Ожидаю relay" : "Выбери режим и нажми Start";
  }
  const radio = document.querySelector(`input[name="mode"][value="${state.mode}"]`);
  if (radio) radio.checked = true;
  const navigationRadio = document.querySelector(`input[name="navigationMode"][value="${state.navigationMode}"]`);
  if (navigationRadio) navigationRadio.checked = true;
  elements.modeSummary.textContent = MODE_LABELS[state.mode] ?? state.mode;
  elements.navigationSummary.textContent = NAVIGATION_LABELS[state.navigationMode] ?? NAVIGATION_LABELS.ADJACENT_TAB;
  elements.navigationHint.textContent = NAVIGATION_HINTS[state.navigationMode] ?? NAVIGATION_HINTS.ADJACENT_TAB;
  elements.modePicker.disabled = state.running;
  elements.navigationPicker.disabled = state.running;
  elements.buyCount.textContent = state.buys;
  elements.signalCount.textContent = state.signals;
  elements.navigationCount.textContent = state.navigations ?? 0;
  elements.primaryButton.textContent = state.running ? "Stop" : "Start";
  elements.primaryButton.classList.toggle("stop", state.running);
  renderSignals(state.signalHistory);
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

elements.primaryButton.addEventListener("click", async () => {
  elements.primaryButton.disabled = true;
  try {
    const next = currentState?.running
      ? await send({ type: "STOP" })
      : await send({
        type: "START",
        mode: selectedMode(),
        navigationMode: selectedNavigationMode(),
      });
    render(next);
  } catch (error) {
    elements.statusCard.className = "status-copy error";
    elements.statusText.textContent = "Ошибка запуска";
    elements.statusDetail.textContent = error.message;
  } finally {
    elements.primaryButton.disabled = false;
  }
});

elements.soundButton.addEventListener("click", async () => {
  elements.soundButton.disabled = true;
  try {
    await send({ type: "TEST_SOUND" });
    elements.soundButton.textContent = "Sound ok";
  } catch (error) {
    elements.soundButton.textContent = `Ошибка: ${error.message}`;
  } finally {
    setTimeout(() => {
      elements.soundButton.textContent = "Test sound";
      elements.soundButton.disabled = false;
    }, 1200);
  }
});

elements.clearButton.addEventListener("click", async () => {
  elements.clearButton.disabled = true;
  try {
    render(await send({ type: "CLEAR_SIGNALS" }));
  } catch (error) {
    elements.statusDetail.textContent = error.message;
    elements.clearButton.disabled = false;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.trackerState?.newValue) {
    render(changes.trackerState.newValue);
  }
});

send({ type: "GET_STATE" }).then(render).catch((error) => {
  render({ ...currentState, connection: "error", error: error.message });
});

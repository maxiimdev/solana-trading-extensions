const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BUTTON_ATTR = "data-axiom-guardian-mint";
const REPLACEMENT_ATTR = "data-axiom-guardian-native-replacement";
const NATIVE_HIDDEN_ATTR = "data-axiom-guardian-native-hidden";
const ORIGINAL_DISPLAY_ATTR = "data-axiom-guardian-original-display";
const ORIGINAL_PRIORITY_ATTR = "data-axiom-guardian-original-display-priority";
let snapshot = null;
let refreshTimer = null;
let scanQueued = false;
let refreshInFlight = false;

function base58FromText(raw) {
  const matches = String(raw || "").match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) || [];
  return matches.find((candidate) => BASE58.test(candidate)) || null;
}

function mintFromUrl(raw, base = "https://axiom.trade/") {
  try {
    const url = new URL(raw, base);
    const parts = url.pathname.split("/").filter(Boolean);
    const axiomHost = url.hostname === "axiom.trade" || url.hostname.endsWith(".axiom.trade");
    const pumpHost = url.hostname === "pump.fun" || url.hostname.endsWith(".pump.fun");
    const allowed = axiomHost ? ["t", "token", "meme"] : pumpHost ? ["coin"] : [];
    const tokenMarker = parts.findIndex((part) => allowed.includes(part));
    const candidate = tokenMarker >= 0 ? parts[tokenMarker + 1] : null;
    if (candidate && BASE58.test(candidate)) return candidate;
    if (axiomHost || pumpHost) {
      for (const key of ["mint", "token", "tokenAddress", "address", "ca", "contract"]) {
        const value = url.searchParams.get(key);
        if (value && BASE58.test(value)) return value;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function shortMint(value = "") {
  return value.length > 18 ? `${value.slice(0, 7)}…${value.slice(-5)}` : value;
}

async function command(name, payload = {}) {
  const response = await chrome.runtime.sendMessage({
    type: "AXIOM_GUARD_COMMAND",
    command: name,
    payload,
  });
  if (!response?.ok) throw new Error(response?.error || "Guardian command failed");
  return response.value;
}

function guardian() {
  return snapshot?.guardian || {};
}

function guardianEnabled(value = snapshot) {
  // Stopping the Guardian must immediately hand the surface back to Axiom.
  // A configured-but-stopped contract is not authority to hide native Quick Buy.
  return value?.guardian?.enabled === true && value?.bot?.running === true;
}

function guardianButtonReady(value, mint) {
  return value?.gateway?.connected === true
    && value?.guardian?.enabled === true
    && value?.guardian?.live_applicable === true
    && value?.bot?.running === true
    && value?.bot?.ready === true
    && value?.bot?.kill !== true
    && !(value?.positions || []).some((row) => row.mint === mint);
}

function guardianReplacementLabel(config = guardian()) {
  return `🛡 ${Number(config?.buy_sol || 0.0001).toFixed(4)}`;
}

function positionFor(mint) {
  return (snapshot?.positions || []).find((row) => row.mint === mint) || null;
}

function statusText() {
  const config = guardian();
  if (!snapshot?.gateway?.connected) return "PRIVATE OFFLINE";
  if (!config.enabled) return "GUARD OFF";
  if (!config.live_applicable) return "GUARD LOCKED";
  if (!snapshot?.bot?.running || !snapshot?.bot?.ready) return "START GUARD";
  if (snapshot?.bot?.kill) return "KILL ACTIVE";
  return `${config.mode} · ${Number(config.buy_sol || 0).toFixed(4)} SOL`;
}

function toast(message, error = false) {
  let node = document.getElementById("axiom-guardian-toast");
  if (!node) {
    node = document.createElement("div");
    node.id = "axiom-guardian-toast";
    document.documentElement.append(node);
  }
  node.textContent = message;
  node.dataset.error = String(error);
  node.dataset.show = "true";
  clearTimeout(node._guardianTimer);
  node._guardianTimer = setTimeout(() => { node.dataset.show = "false"; }, 5_000);
}

async function guardedBuy(mint, button) {
  if (!BASE58.test(mint)) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "ARMING…";
  try {
    const value = await command("GUARDED_BUY", { mint });
    if (!value?.transactionSubmitted) {
      throw new Error("Executor не подтвердил отправку BUY");
    }
    toast(`🛡 BUY подтверждён: ${shortMint(mint)}`);
    snapshot = await command("GET_SNAPSHOT");
    queueScan();
    renderHud();
  } catch (error) {
    toast(String(error.message || error), true);
  } finally {
    button.textContent = original;
    refreshBuyButton(button, mint);
  }
}

async function panicSell(mint, button) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "SELLING…";
  try {
    await command("FAST_SELL", { mint });
    toast(`⚡ SELL подтверждён: ${shortMint(mint)}`);
    snapshot = await command("GET_SNAPSHOT");
    renderHud();
  } catch (error) {
    toast(String(error.message || error), true);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function buyButton(mint, compact = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = compact ? "axiom-guardian-row-button" : "axiom-guardian-buy";
  button.setAttribute(BUTTON_ATTR, mint);
  button.textContent = compact ? guardianReplacementLabel() : "🛡 GUARDED BUY";
  button.title = `Guarded Buy · ${statusText()} · ${shortMint(mint)}`;
  button.disabled = !guardianButtonReady(snapshot, mint);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    guardedBuy(mint, button);
  }, true);
  return button;
}

function refreshBuyButton(button, mint) {
  button.disabled = !guardianButtonReady(snapshot, mint);
  button.textContent = guardianReplacementLabel();
  button.title = `Guarded Buy · ${statusText()} · ${shortMint(mint)}`;
  button.setAttribute("aria-label", button.title);
}

function currentMint() {
  return mintFromUrl(location.href, location.href);
}

function renderHud() {
  const mint = currentMint();
  let hud = document.getElementById("axiom-guardian-hud");
  if (!mint || !guardianEnabled()) {
    hud?.remove();
    return;
  }
  if (!hud) {
    hud = document.createElement("section");
    hud.id = "axiom-guardian-hud";
    document.documentElement.append(hud);
  }
  const open = positionFor(mint);
  const executable = Number(open?.return);
  const flow = open?.targeted_flow;
  hud.replaceChildren();
  const head = document.createElement("header");
  const title = document.createElement("b");
  const state = document.createElement("span");
  title.textContent = "AXIOM GUARD";
  state.textContent = statusText();
  head.append(title, state);
  const detail = document.createElement("div");
  detail.className = "axiom-guardian-detail";
  detail.textContent = open
    ? `${open.guardian_mode || "SAFE"} · executable ${Number.isFinite(executable) ? `${(executable * 100).toFixed(2)}%` : "QUOTE…"} · ${open.stop_reason || open.stop_action || "HOLD"} · flow ${flow?.state || "starting"}/${Number(flow?.estimatedCredits || 0).toFixed(1)}cr · RPC ${Number(open.guardian_rpc_credits_estimated || 0).toFixed(0)}cr`
    : `${shortMint(mint)} · stop ${guardian().hard_stop_percent ?? "—"}% · wallet ${shortMint(guardian().wallet || "—")}`;
  hud.append(head, detail);
  if (open) {
    const sell = document.createElement("button");
    sell.type = "button";
    sell.className = "axiom-guardian-sell";
    sell.textContent = "⚡ PANIC SELL 100%";
    sell.addEventListener("click", () => panicSell(mint, sell));
    hud.append(sell);
  } else {
    hud.append(buyButton(mint));
  }
}

function isNativeQuickBuy(button) {
  const text = String(button?.textContent || "").replace(/\s+/g, " ").trim();
  return /(?:^|\s)\d+(?:[.,]\d+)?\s*SOL$/i.test(text)
    && !button.hasAttribute(BUTTON_ATTR);
}

function mintLinkInside(node) {
  for (const link of node?.querySelectorAll?.("a[href]") || []) {
    const mint = mintFromUrl(link.href || link.getAttribute?.("href"), location.href);
    if (mint) return mint;
  }
  const selectors = [
    "[data-mint]",
    "[data-token-mint]",
    "[data-token-address]",
    "[data-contract]",
    "[data-ca]",
  ];
  for (const element of node?.querySelectorAll?.(selectors.join(",")) || []) {
    for (const attribute of [
      "data-mint", "data-token-mint", "data-token-address", "data-contract", "data-ca",
    ]) {
      const mint = base58FromText(element.getAttribute?.(attribute));
      if (mint) return mint;
    }
  }
  for (const element of node?.querySelectorAll?.('[title*="Copy"],[aria-label*="Copy"]') || []) {
    const mint = base58FromText(`${element.title || ""} ${element.getAttribute?.("aria-label") || ""}`);
    if (mint) return mint;
  }
  return null;
}

function cardForQuickBuy(button) {
  let node = button.parentElement;
  for (let depth = 0; node && depth < 18; depth += 1, node = node.parentElement) {
    const mint = mintLinkInside(node);
    if (mint) return { card: node, mint };
  }
  return null;
}

function hideNativeQuickBuy(button, mint) {
  if (!button.hasAttribute(ORIGINAL_DISPLAY_ATTR)) {
    button.setAttribute(ORIGINAL_DISPLAY_ATTR, button.style.getPropertyValue("display"));
    button.setAttribute(
      ORIGINAL_PRIORITY_ATTR,
      button.style.getPropertyPriority("display"),
    );
  }
  button.setAttribute(NATIVE_HIDDEN_ATTR, mint);
  button.style.setProperty("display", "none", "important");
}

function restoreNativeQuickBuy(button) {
  const original = button.getAttribute(ORIGINAL_DISPLAY_ATTR);
  const priority = button.getAttribute(ORIGINAL_PRIORITY_ATTR) || "";
  if (original) button.style.setProperty("display", original, priority);
  else button.style.removeProperty("display");
  button.removeAttribute(NATIVE_HIDDEN_ATTR);
  button.removeAttribute(ORIGINAL_DISPLAY_ATTR);
  button.removeAttribute(ORIGINAL_PRIORITY_ATTR);
}

function restoreNativeQuickBuys() {
  for (const replacement of document.querySelectorAll(`[${REPLACEMENT_ATTR}]`)) {
    replacement.remove();
  }
  for (const nativeButton of document.querySelectorAll(`[${NATIVE_HIDDEN_ATTR}]`)) {
    restoreNativeQuickBuy(nativeButton);
  }
}

function createNativeReplacement(nativeButton, mint) {
  const rect = nativeButton.getBoundingClientRect();
  const replacement = nativeButton.cloneNode(true);
  replacement.removeAttribute("id");
  replacement.removeAttribute("disabled");
  replacement.removeAttribute(NATIVE_HIDDEN_ATTR);
  replacement.removeAttribute(ORIGINAL_DISPLAY_ATTR);
  replacement.removeAttribute(ORIGINAL_PRIORITY_ATTR);
  replacement.type = "button";
  replacement.classList.add("axiom-guardian-native-replacement");
  replacement.setAttribute(REPLACEMENT_ATTR, "true");
  replacement.setAttribute(BUTTON_ATTR, mint);
  replacement.__guardianNative = nativeButton;
  if (rect.width > 0) {
    for (const property of ["width", "min-width", "max-width"]) {
      replacement.style.setProperty(property, `${rect.width}px`, "important");
    }
  }
  if (rect.height > 0) {
    for (const property of ["height", "min-height", "max-height"]) {
      replacement.style.setProperty(property, `${rect.height}px`, "important");
    }
  }
  replacement.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    guardedBuy(mint, replacement);
  }, true);
  nativeButton.insertAdjacentElement("beforebegin", replacement);
  hideNativeQuickBuy(nativeButton, mint);
  refreshBuyButton(replacement, mint);
  return replacement;
}

function ensureNativeReplacement(nativeButton, mint) {
  const parent = nativeButton.parentElement;
  if (!parent) return;
  let replacement = Array.from(parent.querySelectorAll(`[${REPLACEMENT_ATTR}]`))
    .find((candidate) => candidate.__guardianNative === nativeButton
      && candidate.getAttribute(BUTTON_ATTR) === mint);
  for (const candidate of parent.querySelectorAll(`[${REPLACEMENT_ATTR}]`)) {
    if (candidate !== replacement) candidate.remove();
  }
  if (!replacement) replacement = createNativeReplacement(nativeButton, mint);
  hideNativeQuickBuy(nativeButton, mint);
  replacement.setAttribute(BUTTON_ATTR, mint);
  refreshBuyButton(replacement, mint);
}

function scanRows() {
  scanQueued = false;
  if (!guardianEnabled()) {
    restoreNativeQuickBuys();
    renderHud();
    return;
  }
  for (const replacement of document.querySelectorAll(`[${REPLACEMENT_ATTR}]`)) {
    if (!replacement.__guardianNative?.isConnected) replacement.remove();
  }
  const detailMint = currentMint();
  for (const nativeButton of document.querySelectorAll("button")) {
    if (!isNativeQuickBuy(nativeButton)) continue;
    const located = cardForQuickBuy(nativeButton);
    if (!located) continue;
    const { mint } = located;
    if (!mint || mint === detailMint) continue;
    ensureNativeReplacement(nativeButton, mint);
  }
  renderHud();
}

function queueScan() {
  if (scanQueued) return;
  scanQueued = true;
  requestAnimationFrame(scanRows);
}

async function refresh() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    if (!snapshot) {
      const stored = await chrome.storage.local.get({ consoleSnapshot: null });
      if (stored.consoleSnapshot) {
        snapshot = {
          ...stored.consoleSnapshot,
          gateway: { ...(stored.consoleSnapshot.gateway || {}), connected: false },
          bot: { ...(stored.consoleSnapshot.bot || {}), ready: false, stream: "offline" },
        };
        queueScan();
        renderHud();
      }
    }
    snapshot = await command("GET_SNAPSHOT");
    queueScan();
  } catch {
    if (snapshot) {
      snapshot = {
        ...snapshot,
        gateway: { ...(snapshot.gateway || {}), connected: false },
      };
      queueScan();
    }
    renderHud();
  } finally {
    refreshInFlight = false;
  }
}

globalThis.__AXIOM_GUARD_LOCATOR__ = {
  mintFromUrl,
  base58FromText,
  isNativeQuickBuy,
  guardianEnabled,
  guardianButtonReady,
  guardianReplacementLabel,
};

if (typeof document !== "undefined") {
  new MutationObserver(queueScan).observe(document.documentElement, {
    subtree: true,
    childList: true,
  });
  window.addEventListener("popstate", () => setTimeout(queueScan, 0));
  refresh();
  refreshTimer = setInterval(refresh, 2_000);
  window.addEventListener("pagehide", () => clearInterval(refreshTimer), { once: true });
}

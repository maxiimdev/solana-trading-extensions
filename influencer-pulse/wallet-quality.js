(() => {
  const REQUEST = "IPV2_WALLET_QUALITY_REQUEST_V1";
  const RESULT = "IPV2_WALLET_QUALITY_RESULT_V1";
  const STATUS = "IPV2_WALLET_QUALITY_STATUS_V1";
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const BUTTON_SELECTOR = 'button[data-action="open-trader"][data-maker-address]';
  const scoreByWallet = new Map();
  const requestAt = new Map();
  const pendingWallets = new Set();
  let flushTimer = null;
  let scanQueued = false;

  function validWallet(value) {
    const wallet = String(value ?? "").trim();
    return BASE58.test(wallet) ? wallet : "";
  }

  function ensureBadge(button, wallet) {
    if (!(button instanceof Element) || !wallet) return null;
    const parent = button.parentElement;
    if (!parent) return null;
    let badge = parent.querySelector(':scope > .ipv2-wallet-quality[data-wallet="' + wallet + '"]');
    if (!badge) {
      for (const old of parent.querySelectorAll(":scope > .ipv2-wallet-quality")) old.remove();
      badge = document.createElement("span");
      badge.className = "ipv2-wallet-quality";
      badge.dataset.wallet = wallet;
      badge.setAttribute("aria-hidden", "true");
      button.insertAdjacentElement("afterend", badge);
    }
    return badge;
  }

  function renderBadge(button, wallet) {
    const badge = ensureBadge(button, wallet);
    if (!badge) return;
    const row = scoreByWallet.get(wallet);
    if (!row?.exact || !Number.isFinite(row.score) || row.n < 1) {
      badge.textContent = "";
      badge.hidden = true;
      badge.classList.remove("ipv2-wallet-quality-gold");
      return;
    }
    const rounded = Math.round(row.score);
    badge.hidden = false;
    badge.textContent = String(rounded) + "%";
    badge.classList.toggle("ipv2-wallet-quality-gold", row.score > 75);
    badge.removeAttribute("title");
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      const wallets = [...pendingWallets].slice(0, 100);
      for (const item of wallets) pendingWallets.delete(item);
      if (wallets.length) window.postMessage({ type: REQUEST, wallets }, location.origin);
      if (pendingWallets.size) scheduleFlush();
    }, 25);
  }

  function queueRequest(wallet) {
    const now = Date.now();
    if ((requestAt.get(wallet) ?? 0) + 10_000 > now) return;
    requestAt.set(wallet, now);
    pendingWallets.add(wallet);
    scheduleFlush();
  }

  function wireButton(button) {
    if (!(button instanceof Element)) return;
    const wallet = validWallet(button.getAttribute("data-maker-address"));
    if (!wallet) return;
    if (button.dataset.ipv2WalletQualityWallet !== wallet) {
      button.dataset.ipv2WalletQualityWallet = wallet;
      for (const old of button.parentElement?.querySelectorAll(":scope > .ipv2-wallet-quality") ?? []) old.remove();
    }
    renderBadge(button, wallet);
    if (!scoreByWallet.get(wallet)?.exact) queueRequest(wallet);
  }

  function scan(root = document) {
    if (root instanceof Element && root.matches(BUTTON_SELECTOR)) wireButton(root);
    for (const button of root.querySelectorAll?.(BUTTON_SELECTOR) ?? []) wireButton(button);
  }

  function scheduleScan(root = document) {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scan(root?.isConnected === false ? document : root);
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.type === RESULT) {
      const wallet = validWallet(event.data.wallet);
      if (!wallet) return;
      if (event.data.exact === true) {
        const n = Number(event.data.n ?? 0);
        const rawScore = event.data.score;
        scoreByWallet.set(wallet, {
          exact: true,
          score: Number.isFinite(Number(rawScore)) && n > 0 ? Number(rawScore) : null,
          n: Number.isFinite(n) && n >= 0 ? n : 0,
          wins: Number(event.data.wins ?? 0),
          stale: event.data.stale === true,
          atMs: Number(event.data.atMs ?? Date.now()),
        });
      }
      for (const button of document.querySelectorAll(BUTTON_SELECTOR)) {
        if (button.getAttribute("data-maker-address") === wallet) renderBadge(button, wallet);
      }
      return;
    }
    if (event.data?.type === STATUS) {
      try {
        document.documentElement.dataset.ipv2WalletQuality = JSON.stringify(event.data.stats ?? {}).slice(0, 1800);
      } catch {}
    }
  });

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        wireButton(record.target);
        continue;
      }
      for (const node of record.addedNodes) {
        if (node instanceof Element) scan(node);
      }
    }
  });

  function start() {
    scan(document);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-maker-address"],
    });
    document.documentElement.dataset.ipv2WalletQualityBoot = "ready";
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
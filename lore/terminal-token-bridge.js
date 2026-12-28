(() => {
  if (globalThis.__NARRATIVE_EXTERNAL_BRIDGE__) return;
  globalThis.__NARRATIVE_EXTERNAL_BRIDGE__ = true;
  const REQUEST = "IPV2_NARRATIVE_COLLECT_V1";
  const RESPONSE = "IPV2_NARRATIVE_CONTEXT_V1";
  const SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const EVM = /^0x[a-f0-9]{40}$/i;
  const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
  const SUI = /^0x[a-f0-9]{64}$/i;
  const SITE_HOSTS = new Set(["gmgn.ai", "www.gmgn.ai", "trade.padre.gg", "terminal.pump.fun"]);
  const PLATFORM = globalThis.__NARRATIVE_PLATFORM_CONTEXT__;
  const clean = (v, n = 500) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const first = (values) => values.find(Boolean) || "";
  const toUrl = (raw) => {
    if (!String(raw ?? "").trim()) return null;
    try {
      const url = new URL(String(raw), location.href);
      return url.protocol === "https:" ? url : null;
    } catch { return null; }
  };
  const getText = (root, selectors) => {
    for (const selector of selectors) {
      const el = root?.querySelector?.(selector);
      const value = clean(el?.getAttribute?.("content") || el?.textContent, 180);
      if (value) return value;
    }
    return "";
  };
  function tokenHeader(identity) {
    if (identity.platform === "gmgn") {
      // Verified in the live GMGN Chrome Dev page, Nov 3 2026.
      // The active token header uses a test-id on the symbol, not a generic TokenHeader class.
      // Scope the search to that symbol, never the X Tracker sidebar with unrelated posts.
      const symbol = document.querySelector('[data-testid="token-detail-symbol"]');
      if (!symbol) return null;
      return symbol.parentElement?.parentElement?.parentElement?.parentElement?.parentElement || null;
    }
    if (identity.platform === "terminal") {
      // Verified in the live Terminal (Padre) app: the header has a stable test-id.
      return document.querySelector('[data-testid="token-info"]') || null;
    }
    return null;
  }

  function tokenNameAndTicker(root, identity) {
    if (!root) return { name: "", ticker: "" };
    if (identity.platform === "gmgn") {
      const ticker = getText(root, ['[data-testid="token-detail-symbol"]']);
      const symbol = root.querySelector('[data-testid="token-detail-symbol"]');
      const nameBox = symbol?.parentElement?.parentElement;
      const name = getText(nameBox, ['div.truncate','[translate="yes"]']) || ticker;
      return { name, ticker };
    }
    if (identity.platform === "terminal") {
      const ticker = getText(root, ["h2", '[data-testid="token-symbol"]']);
      const name = getText(root, ["p.MuiTypography-root", "p"]) || ticker;
      return { name, ticker };
    }
    return { name: "", ticker: "" };
  }

  function scopedLinks(scope, identity) {
    // Limit searches to the active token header. Sidebars/lists show other tokens.
    if (!scope) return { website: "", twitter: "", telegram: "", discord: "", attachedTweetUrl: "" };
    const out = { website: "", twitter: "", telegram: "", discord: "", attachedTweetUrl: "" };
    for (const a of [...scope.querySelectorAll("a[href]")].slice(0, 48)) {
      const url = toUrl(a.getAttribute("href"));
      if (!url) continue;
      const h = url.hostname.toLowerCase();
      if (["x.com", "twitter.com", "www.x.com", "www.twitter.com"].includes(h)) {
        const status = /^\/([a-zA-Z0-9_]+)\/status\/(\d+)(?:\/|$)/.exec(url.pathname);
        const profile = /^\/([a-zA-Z0-9_]+)\/?$/.exec(url.pathname);
        const reserved = /^(?:search|home|explore|i|messages|settings|notifications|intent)$/i;
        if (status) {
          out.attachedTweetUrl ||= url.href;
          out.twitter ||= url.href;
        } else if (profile && !reserved.test(profile[1])) {
          out.twitter ||= url.href;
        }
        // x.com/search?q=... is not the token's official social profile.
      } else if (h === "t.me" || h === "telegram.me") out.telegram ||= url.href;
      else if (h === "discord.gg" || h === "discord.com") out.discord ||= url.href;
      else if (!(
        (h === "app.uniswap.org" && /^\/explore\/tokens\//.test(url.pathname)) ||
        (h === "sunpump.meme" && /^\/token\//.test(url.pathname)) ||
        (h === "pancakeswap.finance" && /^\/swap/.test(url.pathname)) ||
        ["gmgn.ai","www.gmgn.ai","trade.padre.gg","terminal.pump.fun",
        "pump.fun","solscan.io","solana.fm","dexscreener.com","www.dexscreener.com",
        "geckoterminal.com","birdeye.so","www.birdeye.so","lens.google.com",
        "google.com","www.google.com","raydium.io","www.raydium.io",
        "jup.ag","www.jupiter.ag",
        "etherscan.io","www.etherscan.io","basescan.org","www.basescan.org",
        "bscscan.com","www.bscscan.com","robin.etherscan.io",
        "arbiscan.io","polygonscan.com","snowtrace.io",
        "tronscan.org","www.tronscan.org","suivision.xyz","suiscan.xyz",
        "www.uniswap.org","uniswap.org"].includes(h) ||
        /\.(?:padre\.gg|gmgn\.ai|solscan\.io)$/.test(h))) out.website ||= url.href;
    }
    return out;
  }

  function explicitTokenAddress(scope, identity) {
    if (identity.tokenAddress) return identity.tokenAddress;
    // Terminal URL denotes a MARKET. Resolve a token only from explicit
    // token-specific fields/verified explorer token links in the active header.
    if (!scope) return "";
    const norm = (raw) => PLATFORM?.normalizeAddress(identity.chain, raw) || "";
    const attrCandidates = ["data-token-address", "data-mint", "data-token-mint", "data-contract-address"];
    for (const el of [scope, ...scope.querySelectorAll(
      "[data-token-address],[data-mint],[data-token-mint],[data-contract-address]"
    )].slice(0, 25)) {
      for (const attr of attrCandidates) {
        const candidate = norm(el.getAttribute?.(attr));
        if (candidate) return candidate;
      }
    }
    const explorers = new Set([
      "solscan.io", "solana.fm", "pump.fun", "etherscan.io", "www.etherscan.io",
      "basescan.org", "www.basescan.org", "bscscan.com", "www.bscscan.com",
      "robin.etherscan.io", "arbiscan.io", "polygonscan.com", "snowtrace.io",
      "tronscan.org", "www.tronscan.org", "suivision.xyz", "suiscan.xyz",
    ]);
    for (const a of [...scope.querySelectorAll("a[href]")].slice(0, 48)) {
      const url = toUrl(a.getAttribute("href"));
      if (!url || !explorers.has(url.hostname.toLowerCase())) continue;
      // Do not confuse account/transaction/pair links with the token contract.
      const path = /^\/(?:token|coin|contract)\/([^/?#]+)(?:\/|$)/i.exec(url.pathname);
      if (!path) continue;
      const candidate = norm(path[1]);
      if (candidate) return candidate;
    }
    return "";
  }

  function collectOnce() {
    const identity = PLATFORM?.current();
    if (!identity || !SITE_HOSTS.has(location.hostname.toLowerCase()) || identity.platform === "axiom") {
      throw new Error("NOT_SUPPORTED_TOKEN_PAGE");
    }
    const started = performance.now();
    const root = tokenHeader(identity);
    const links = scopedLinks(root, identity);
    const { name, ticker } = tokenNameAndTicker(root, identity);
    const rawImg = first([
      root?.querySelector?.("img[data-token-image]")?.getAttribute("src"),
      root?.querySelector?.("img[alt='logo']")?.getAttribute("src"),
      root?.querySelector?.("img[src*='thumbnails.padre.gg/']")?.getAttribute("src"),
      ticker ? [...(root?.querySelectorAll?.("img[alt]") || [])]
        .find(img => img.alt?.trim() === ticker)?.getAttribute("src") : "",
      root?.querySelector?.("img[alt*='token' i]")?.getAttribute("src"),
      root?.querySelector?.("img[alt*='coin' i]")?.getAttribute("src"),
    ]);
    const image = toUrl(rawImg)?.href || "";
    const mint = explicitTokenAddress(root, identity);
    const address = mint || identity.tokenAddress || "";
    const token = {
      pairAddress: identity.marketAddress || address,
      tokenAddress: address,
      marketAddress: identity.marketAddress || "",
      chain: identity.chain,
      name, ticker, image,
      tokenUri: "", description: "",
      deployerAddress: "",
      website: links.website, twitter: links.twitter, telegram: links.telegram, discord: links.discord,
      attachedTweetUrl: links.attachedTweetUrl,
      xProfileUrl: links.twitter && !links.attachedTweetUrl ? links.twitter : "",
      xCommunityUrl: "",
      xSource: links.attachedTweetUrl
        ? { type: "post", url: links.attachedTweetUrl }
        : links.twitter ? { type: "profile", url: links.twitter } : null,
      links,
    };
    return {
      version: 1,
      platform: identity.platform,
      chain: identity.chain,
      collectedAt: new Date().toISOString(),
      pageUrl: location.href,
      pairSource: "url-and-visible-dom",
      token,
      attachedTweet: null,
      xTweets: { count: 0, matched: false, discussion: [] },
      timings: { totalMs: Math.round(performance.now() - started) },
      errors: [
        ...(root ? [] : ["TOKEN_HEADER_NOT_FOUND"]),
        ...(!token.name ? ["TOKEN_NAME_NOT_VISIBLE"] : []),
        ...(!token.tokenAddress ? ["TOKEN_MINT_NOT_VISIBLE"] : []),
      ],
    };
  }
  async function collect() {
    const startKey = PLATFORM?.current()?.key;
    // Trading UIs can mount many seconds after the URL changes, especially
    // when Chrome Dev opens a page in a background tab. Never send an empty
    // name/ticker snapshot to Gemini or cache it as valid token metadata.
    for (let retry = 0; retry <= 50; retry++) {
      const context = collectOnce();
      if (PLATFORM?.current()?.key !== startKey) throw new Error("TOKEN_CHANGED_DURING_COLLECTION");
      const token = context.token;
      const hasTitle = Boolean(token.name && token.ticker);
      const hasMint = Boolean(context.platform === "gmgn" || token.tokenAddress);
      const hasProjectLinks = Boolean(token.website || token.twitter ||
        token.telegram || token.discord || token.attachedTweetUrl);
      // Token mint might be absent for an otherwise valid Terminal market;
      // in that case continue with a clearly marked missing mint, not a fake one.
      const complete = hasTitle && (hasMint || retry >= 18) &&
        (hasProjectLinks || retry >= 18);
      if (complete) return context;
      if (retry < 50) await new Promise((resolve) => setTimeout(resolve, 130));
    }
    throw new Error("TOKEN_HEADER_NOT_READY");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.type !== REQUEST || !/^[a-z0-9:_-]{1,96}$/i.test(String(message.requestId ?? ""))) return;
    collect().then((context) => {
      window.postMessage({ type: RESPONSE, requestId: message.requestId, ok: true, context }, location.origin);
    }).catch((err) => {
      window.postMessage({ type: RESPONSE, requestId: message.requestId, ok: false,
        error: String(err?.message || err) }, location.origin);
    });
  });
})();

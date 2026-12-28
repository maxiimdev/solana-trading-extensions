(() => {
  if (globalThis.__NARRATIVE_PLATFORM_CONTEXT__) return;

  const SOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const EVM = /^0x[a-f0-9]{40}$/i;
  const TRON = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
  const TON = /^(?:EQ|UQ|kQ|0Q)[a-zA-Z0-9_-]{46}$/;
  const SUI = /^0x[a-f0-9]{64}$/i;
  const ALIASES = Object.freeze({
    sol:"solana",solana:"solana",
    eth:"ethereum",ethereum:"ethereum",eth_mainnet:"ethereum",mainnet:"ethereum",
    bsc:"bsc",bnb:"bsc",bnbchain:"bsc",binance:"bsc",
    base:"base",robinhood:"robinhood",hood:"robinhood",arc:"arc",
    tron:"tron",trx:"tron",sui:"sui",ton:"ton",
    monad:"monad",hyperevm:"hyperevm",hyper:"hyperevm",
    arb:"arbitrum",arbitrum:"arbitrum",avax:"avalanche",avalanche:"avalanche",
    polygon:"polygon",matic:"polygon",op:"optimism",optimism:"optimism",
    blast:"blast",sei:"sei",apt:"aptos",aptos:"aptos",
  });

  function normalizeChain(raw) {
    const value = String(raw || "").toLowerCase().replace(/-/g, "_");
    // Route name is chosen by the trading terminal, not a query string controlled by us.
    if (!/^[a-z][a-z0-9_]{1,23}$/.test(value)) return "";
    return ALIASES[value] || value;
  }
  function normalizeAddress(chain, raw) {
    const address = String(raw ?? "").trim();
    const family = chain === "solana" ? "solana" :
      chain === "tron" ? "tron" : chain === "ton" ? "ton" :
      chain === "sui" ? "sui" : "evm";
    if (family === "solana") return SOL.test(address) ? address : "";
    if (family === "tron") return TRON.test(address) ? address : "";
    if (family === "ton") return TON.test(address) ? address : "";
    if (family === "sui") return SUI.test(address) ? address.toLowerCase() : "";
    return EVM.test(address) ? address.toLowerCase() : "";
  }
  function current(url = location.href) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const host = u.hostname.toLowerCase();
    const parts = u.pathname.split("/").filter(Boolean);
    if (host === "axiom.trade") {
      if (parts.length !== 2) return null;
      if (parts[0] === "meme" && SOL.test(parts[1])) {
        // Preserve legacy Axiom Solana storage key for existing chats.
        return { platform: "axiom", chain: "solana", key: parts[1],
          marketAddress: parts[1], tokenAddress: "", pageUrl: u.href };
      }
      // Axiom migrated Solana token pages from /meme/<pair> to
      // /token/<mint>?chain=sol. The URL is the MINT, not a pair address.
      if (parts[0] === "token" && SOL.test(parts[1]) &&
          ["sol", "solana"].includes(String(u.searchParams.get("chain")||"").toLowerCase())) {
        return { platform: "axiom", chain: "solana", key: parts[1],
          tokenAddress: parts[1], marketAddress: "", pageUrl: u.href };
      }
      if (parts[0] === "token" && EVM.test(parts[1])) {
        const chain = normalizeChain(u.searchParams.get("chain"));
        if (!chain || ["solana","tron","ton","sui"].includes(chain)) return null;
        const address = normalizeAddress(chain, parts[1]);
        return { platform: "axiom", chain, key: `${chain}:${address}`,
          marketAddress: "", tokenAddress: address, pageUrl: u.href };
      }
      return null;
    }
    if (host === "gmgn.ai" || host === "www.gmgn.ai") {
      if (parts.length !== 3 || parts[1] !== "token") return null;
      const chain = normalizeChain(parts[0]);
      if (!chain) return null;
      const address = normalizeAddress(chain, parts[2].split("_").at(-1));
      if (!address) return null;
      return { platform: "gmgn", chain, key: `${chain}:${address}`,
        tokenAddress: address, marketAddress: "", pageUrl: u.href };
    }
    if (host === "trade.padre.gg" || host === "terminal.pump.fun") {
      if (parts.length !== 3 || parts[0] !== "trade") return null;
      const chain = normalizeChain(parts[1]);
      if (!chain) return null;
      const market = normalizeAddress(chain, parts[2]);
      if (!market) return null;
      // The URL names a marketAddress, not necessarily the token mint.
      return { platform: "terminal", chain, key: `${chain}:market:${market}`,
        tokenAddress: "", marketAddress: market, pageUrl: u.href };
    }
    return null;
  }
  globalThis.__NARRATIVE_PLATFORM_CONTEXT__ = Object.freeze({
    current, normalizeChain, normalizeAddress,
  });
})();

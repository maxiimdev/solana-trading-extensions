(() => {
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  function parseMs(value) {
    if (value == null || value === "") return null;
    const ms = typeof value === "number" ? value : Date.parse(String(value));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  function normalizeTransaction(row) {
    if (!Array.isArray(row) || row.length < 20) return null;
    const wallet = String(row[0] ?? "").trim();
    const token = String(row[19] ?? "").trim();
    const type = String(row[10] ?? "").trim().toLowerCase();
    if (!BASE58.test(wallet) || !BASE58.test(token) || type !== "buy") return null;

    const protocol = String(row[17] ?? "");
    const migratedFrom = String(row[18]?.migratedFrom ?? "");
    const pumpOrigin = protocol === "Pump V1" || migratedFrom === "Pump V1";
    if (!pumpOrigin) return null;

    return {
      wallet,
      token,
      ticker: String(row[13] ?? "").slice(0, 64),
      atMs: parseMs(row[12]),
      migrated: migratedFrom === "Pump V1",
      protocol,
    };
  }

  function scoreTransactionRows(rows) {
    const buys = [];
    for (const raw of rows ?? []) {
      const row = normalizeTransaction(raw);
      if (!row || row.atMs == null) continue;
      buys.push(row);
    }
    buys.sort((a, b) => b.atMs - a.atMs);
    const sample = buys.slice(0, 20);
    const wins = sample.reduce((sum, row) => sum + (row.migrated ? 1 : 0), 0);
    return {
      score: sample.length ? (wins / sample.length) * 100 : null,
      n: sample.length,
      wins,
      sample,
      availablePumpBuys: buys.length,
    };
  }

  globalThis.IPV2WalletQualityCore = Object.freeze({
    parseMs,
    normalizeTransaction,
    scoreTransactionRows,
  });
})();

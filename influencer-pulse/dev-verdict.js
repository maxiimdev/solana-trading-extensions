// The card verdict is evaluated locally so changing the threshold never changes
// the global server policy or the fast Axiom Trades path.
export function qualifyDevHistory(history, threshold = 15000, solUsd = 78) {
  const limit = Number(threshold);
  if (!Number.isFinite(limit) || limit < 1) throw new Error("DEV_THRESHOLD_INVALID");
  const quote = Number(solUsd);
  if (!Number.isFinite(quote) || quote < 20 || quote > 1000) throw new Error("DEV_SOL_QUOTE_INVALID");
  const retained = [...(Array.isArray(history) ? history : [])]
    .filter((row) => row && typeof row.mint === "string")
    .sort((a, b) => {
      const x = BigInt(a.birthNs || 0), y = BigInt(b.birthNs || 0);
      return x === y ? a.mint.localeCompare(b.mint) : x > y ? -1 : 1;
    }).slice(0, 3);
  return {
    qualified: retained.length > 0 && retained.every((row) =>
      Number.isFinite(Number(row.peakCapUsd)) &&
      Number(row.peakCapUsd) * (row.capQuoteMode === "USD_FIXED" ? 1 : quote / 78) >= limit),
    lastPriorMigrated: retained[0]?.migrated === true,
    historyCount: retained.length,
    retained,
    threshold: limit,
    solUsd: quote,
  };
}

export const HISTORY_SIZE = 5;
export const MIN_MARKET_CAP_USD = 20_000;
export const MIN_GOOD_COUNT = 3;
export const MIN_MIGRATION_COUNT = 2;
export const RECENT_GOOD_COUNT = 2;
export const RESEARCH_SOL_USD = 78;
export const RADAR_MODE_LIGHT = "light3";
export const RADAR_MODE_STRICT = "strict5";
export const RADAR_MODES = Object.freeze({
  [RADAR_MODE_LIGHT]: Object.freeze({
    mode: RADAR_MODE_LIGHT,
    historySize: 3,
    minimumHistorySize: 1,
    minimumGoodRatio: 1,
    minimumMigrationRatio: 0,
    recentGoodCount: 3,
  }),
  [RADAR_MODE_STRICT]: Object.freeze({
    mode: RADAR_MODE_STRICT,
    historySize: HISTORY_SIZE,
    minimumHistorySize: 1,
    minimumGoodRatio: 0.6,
    minimumMigrationRatio: 0.4,
    recentGoodCount: RECENT_GOOD_COUNT,
  }),
});

export function modeOptions(mode) {
  const preset = RADAR_MODES[String(mode)] ?? RADAR_MODES[RADAR_MODE_STRICT];
  return { ...preset };
}

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeCoin(raw) {
  if (Array.isArray(raw)) {
    return {
      mint: String(raw[0] ?? ""),
      name: "",
      symbol: String(raw[1] ?? ""),
      birthNs: String(raw[2] ?? "0"),
      migrated: Boolean(raw[3]),
      peakCapUsd: raw[4] == null ? null : finiteNumber(raw[4], null),
      supplyAtoms: String(raw[5] ?? "0"),
      quoteMint: "",
      mayhemMode: null,
    };
  }
  return {
    mint: String(raw?.mint ?? ""),
    name: String(raw?.name ?? ""),
    symbol: String(raw?.symbol ?? ""),
    birthNs: String(raw?.birthNs ?? "0"),
    migrated: Boolean(raw?.migrated),
    peakCapUsd: raw?.peakCapUsd == null ? null : finiteNumber(raw.peakCapUsd, null),
    supplyAtoms: String(raw?.supplyAtoms ?? "0"),
    quoteMint: String(raw?.quoteMint ?? ""),
    mayhemMode: raw?.mayhemMode == null ? null : Boolean(raw.mayhemMode),
  };
}

export function coinReachedMinimum(coin, minimum = MIN_MARKET_CAP_USD) {
  return Boolean(coin?.migrated) || finiteNumber(coin?.peakCapUsd, -1) >= minimum;
}

export function qualifyHistory(history, options = {}) {
  const settings = { ...modeOptions(options.mode), ...options };
  const size = Number(settings.historySize ?? HISTORY_SIZE);
  const minimumHistorySize = Number(settings.minimumHistorySize ?? 1);
  const minimumCap = Number(settings.minimumMarketCapUsd ?? MIN_MARKET_CAP_USD);
  const configuredRecentGoodCount = Number(settings.recentGoodCount ?? RECENT_GOOD_COUNT);
  const rows = Array.isArray(history)
    ? newestFirst(history.map(normalizeCoin)).slice(0, size)
    : [];
  const minimumGoodCount = settings.minimumGoodRatio == null
    ? Number(settings.minimumGoodCount ?? MIN_GOOD_COUNT)
    : Math.ceil(rows.length * Number(settings.minimumGoodRatio));
  const minimumMigrationCount = settings.minimumMigrationRatio == null
    ? Number(settings.minimumMigrationCount ?? MIN_MIGRATION_COUNT)
    : Math.ceil(rows.length * Number(settings.minimumMigrationRatio));
  const recentGoodCount = Math.min(configuredRecentGoodCount, rows.length);
  const migrationCount = rows.filter((row) => row.migrated).length;
  const capCount = rows.filter((row) => coinReachedMinimum(row, minimumCap)).length;
  const newestGoodCount = rows.slice(0, recentGoodCount)
    .filter((row) => coinReachedMinimum(row, minimumCap)).length;
  const migrationRate = rows.length ? migrationCount / rows.length : 0;
  return {
    qualified: rows.length >= minimumHistorySize
      && capCount >= minimumGoodCount
      && migrationCount >= minimumMigrationCount
      && newestGoodCount === recentGoodCount,
    history: rows,
    historyCount: rows.length,
    migrationCount,
    migrationRate,
    capCount,
    newestGoodCount,
    minimumCap,
    minimumHistorySize,
    minimumGoodCount,
    minimumMigrationCount,
    recentGoodCountRequired: recentGoodCount,
  };
}

export function marketCapUsd(event, supplyAtoms, solUsd = RESEARCH_SOL_USD) {
  try {
    const virtualSol = BigInt(event.postVirtualSolLamports ?? event.virtualSolLamports ?? 0);
    const virtualToken = BigInt(event.postVirtualTokenAtoms ?? event.virtualTokenAtoms ?? 0);
    const supply = BigInt(supplyAtoms ?? 0);
    if (virtualSol <= 0n || virtualToken <= 0n || supply <= 0n) return null;
    const result = (Number(virtualSol) / 1e9) * (Number(supply) / Number(virtualToken)) * solUsd;
    return Number.isFinite(result) && result > 0 ? result : null;
  } catch {
    return null;
  }
}

function newestFirst(history) {
  return [...history].sort((left, right) => {
    const a = BigInt(left.birthNs || 0);
    const b = BigInt(right.birthNs || 0);
    if (a === b) return left.mint.localeCompare(right.mint);
    return a > b ? -1 : 1;
  });
}

export class DevRadarEngine {
  constructor(memory, options = {}) {
    this.options = { ...modeOptions(options.mode), ...options };
    this.creators = new Map();
    this.mintToCreator = new Map();
    this.signaledMints = new Set();
    for (const row of memory?.creators ?? []) {
      const creator = String(Array.isArray(row) ? row[0] : (row.creator ?? ""));
      if (!creator) continue;
      const rawHistory = Array.isArray(row) ? row[1] : row.history;
      const history = newestFirst((rawHistory ?? []).map(normalizeCoin)).slice(0, HISTORY_SIZE);
      this.creators.set(creator, history);
      for (const coin of history) {
        if (coin.mint) this.mintToCreator.set(coin.mint, creator);
      }
    }
  }

  creatorCount() {
    return this.creators.size;
  }

  setOptions(options = {}) {
    this.options = { ...modeOptions(options.mode), ...options };
  }

  historyFor(creator) {
    return [...(this.creators.get(String(creator)) ?? [])];
  }

  restoreDeltas(deltas) {
    for (const [creator, rawHistory] of Object.entries(deltas ?? {})) {
      if (!Array.isArray(rawHistory)) continue;
      const history = newestFirst(rawHistory.map(normalizeCoin)).slice(0, HISTORY_SIZE);
      this.creators.set(creator, history);
    }
    this.rebuildMintIndex();
  }

  rebuildMintIndex() {
    this.mintToCreator.clear();
    for (const [creator, history] of this.creators) {
      for (const coin of history) {
        if (coin.mint) this.mintToCreator.set(coin.mint, creator);
      }
    }
  }

  deltaFor(creator) {
    const history = this.creators.get(String(creator));
    return history ? history.map((row) => ({ ...row })) : null;
  }

  ingestCreate(event) {
    const creator = String(event.creator ?? "");
    const mint = String(event.mint ?? "");
    if (!creator || !mint) {
      return { tracked: false, signal: null, changedCreator: null };
    }
    const previous = this.creators.get(creator) ?? [];
    const verdict = qualifyHistory(previous, this.options);
    let signal = null;
    if (verdict.qualified && !this.signaledMints.has(mint)) {
      this.signaledMints.add(mint);
      signal = {
        id: `${mint}:${String(event.signature ?? "")}`,
        mint,
        creator,
        name: String(event.name ?? ""),
        symbol: String(event.symbol ?? ""),
        receivedAtMs: Number(event.receivedAtMs ?? Date.now()),
        migrationCount: verdict.migrationCount,
        migrationRate: verdict.migrationRate,
        capCount: verdict.capCount,
        newestGoodCount: verdict.newestGoodCount,
        historySize: verdict.historyCount,
        mode: this.options.mode,
        history: verdict.history.map((row) => ({ ...row })),
        url: `https://axiom.trade/meme/${encodeURIComponent(mint)}?chain=sol`,
      };
    }
    const current = normalizeCoin({
      mint,
      name: event.name,
      symbol: event.symbol,
      birthNs: event.receiveEpochNs ?? BigInt(Date.now()) * 1_000_000n,
      migrated: false,
      peakCapUsd: marketCapUsd(event, event.tokenTotalSupplyAtoms),
      supplyAtoms: event.tokenTotalSupplyAtoms,
      quoteMint: event.quoteMint,
      mayhemMode: event.mayhemMode,
    });
    const history = newestFirst([current, ...previous.filter((row) => row.mint !== mint)])
      .slice(0, HISTORY_SIZE);
    this.creators.set(creator, history);
    const retainedMints = new Set(history.map((row) => row.mint));
    for (const row of previous) {
      if (!retainedMints.has(row.mint) && this.mintToCreator.get(row.mint) === creator) {
        this.mintToCreator.delete(row.mint);
      }
    }
    for (const row of history) {
      if (row.mint) this.mintToCreator.set(row.mint, creator);
    }
    return { tracked: true, signal, changedCreator: creator };
  }

  ingestTrade(event) {
    const mint = String(event.mint ?? "");
    const creator = this.mintToCreator.get(mint);
    if (!creator) return { tracked: false, changedCreator: null };
    const history = this.creators.get(creator);
    const coin = history.find((row) => row.mint === mint);
    if (!coin) return { tracked: false, changedCreator: null };
    const cap = marketCapUsd(event, coin.supplyAtoms);
    if (cap != null) coin.peakCapUsd = Math.max(finiteNumber(coin.peakCapUsd, 0), cap);
    try {
      if (BigInt(event.postRealTokenAtoms ?? -1) === 0n) coin.migrated = true;
    } catch {
      // Malformed rows never turn a migration flag on.
    }
    return { tracked: true, changedCreator: creator };
  }
}

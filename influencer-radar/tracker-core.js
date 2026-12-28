const EXPECTED_COUNTS = {
  ALL_TOPS: [20, 22],
  ANY2_ALL73: [73, 74],
  ANY2_ALL39: [39, 41],
  ANY2_UNIFIED: [152, 159],
  ANY2_UNLIMITED: [152, 159],
  TOP10_SINGLE: [10, 11],
};

function parseCsvLine(line) {
  const fields = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(field);
      field = "";
    } else {
      field += character;
    }
  }
  fields.push(field);
  return fields;
}

export function parseRosterCsv(csvText) {
  const lines = csvText.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const header = parseCsvLine(lines.shift());
  const walletIndex = header.indexOf("wallet");
  const identityIndex = header.indexOf("identity");
  const labelIndex = header.indexOf("label");
  if (walletIndex < 0 || identityIndex < 0 || labelIndex < 0) {
    throw new Error("ROSTER_COLUMNS_MISSING");
  }
  const grouped = new Map();
  for (const line of lines) {
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    const identity = fields[identityIndex];
    if (!grouped.has(identity)) {
      grouped.set(identity, {
        identity,
        label: fields[labelIndex],
        development_rank: grouped.size + 1,
        addresses: [],
      });
    }
    grouped.get(identity).addresses.push(fields[walletIndex]);
  }
  return [...grouped.values()];
}

export function compileConfig(raw, rosterCsv = null) {
  const identities = raw.identities ?? parseRosterCsv(rosterCsv ?? "");
  const expected = EXPECTED_COUNTS[raw.mode];
  if (!expected) throw new Error("UNKNOWN_MODE");
  const addresses = identities.flatMap((identity) => identity.addresses);
  if (identities.length !== expected[0] || addresses.length !== expected[1]) {
    throw new Error("MODE_CARDINALITY_MISMATCH");
  }
  if (new Set(addresses).size !== addresses.length) {
    throw new Error("DUPLICATE_WALLET");
  }
  const CLUSTER_A = identities.filter((identity) => identity.identity === "demo_025");
  if (!["ANY2_UNIFIED", "ANY2_UNLIMITED"].includes(raw.mode) &&
      (CLUSTER_A.length !== 1 || CLUSTER_A[0].addresses.length !== 2)) {
    throw new Error("CLUSTER_A_CLUSTER_MISMATCH");
  }
  if (["ALL_TOPS", "ANY2_ALL39"].includes(raw.mode)) {
    const CLUSTER_B = identities.filter((identity) => identity.identity === "demo_024");
    if (CLUSTER_B.length !== 1 || CLUSTER_B[0].addresses.length !== 2) {
      throw new Error("CLUSTER_B_CLUSTER_MISMATCH");
    }
  }
  return {
    mode: raw.mode,
    identities,
    tiers: raw.tiers,
    minimumDistinctIdentities: raw.rule.minimum_distinct_identities,
    windowMs: raw.rule.window_ms,
    stateTtlMs: raw.rule.state_ttl_seconds === null ? null : raw.rule.state_ttl_seconds * 1000,
    axiomUrlTemplate: raw.notification.axiom_url_template,
    walletMap: new Map(
      identities.flatMap((identity) =>
        identity.addresses.map((wallet) => [wallet, identity]),
      ),
    ),
  };
}

export function hasCompleteRelayCoverage(trackedWallets, subscriptions, expectedSubscriptions) {
  return Number.isInteger(trackedWallets)
    && trackedWallets > 0
    && subscriptions === trackedWallets
    && expectedSubscriptions === trackedWallets;
}

export class ConvergenceEngine {
  constructor(config) {
    this.config = config;
    this.states = new Map();
    this.bestTierByMint = new Map();
    this.seenEvents = new Set();
    this.stats = {
      buys: 0,
      duplicates: 0,
      repeatIdentity: 0,
      signals: 0,
      tabs: 0,
    };
  }

  prune(nowMs) {
    if (this.config.stateTtlMs === null) return;
    const cutoff = nowMs - this.config.stateTtlMs;
    for (const [key, state] of this.states.entries()) {
      if (state.firstSeenMs < cutoff) this.states.delete(key);
    }
  }

  ingest(event) {
    const identity = this.config.walletMap.get(event.wallet);
    if (!identity) return null;
    const eventKey = `${event.signature}:${event.wallet}:${event.mint}`;
    if (this.seenEvents.has(eventKey)) {
      this.stats.duplicates += 1;
      return null;
    }
    this.seenEvents.add(eventKey);
    this.stats.buys += 1;
    this.prune(event.receivedAtMs);

    const candidates = [];
    let acceptedByPanel = false;
    for (const tier of this.config.tiers) {
      if (identity.development_rank > tier.max_development_rank) continue;
      const stateKey = `${tier.name}:${event.mint}`;
      let state = this.states.get(stateKey);
      if (!state) {
        state = {
          firstSeenMs: event.receivedAtMs,
          entries: [],
          identities: new Set(),
          alerted: false,
        };
        this.states.set(stateKey, state);
      }
      if (state.identities.has(identity.identity)) continue;
      acceptedByPanel = true;
      const entry = {
        identity: identity.identity,
        label: identity.label,
        wallet: event.wallet,
        signature: event.signature,
        slot: event.slot,
        receivedAtMs: event.receivedAtMs,
      };
      state.entries.push(entry);
      state.entries.sort((left, right) => left.receivedAtMs - right.receivedAtMs);
      state.identities.add(identity.identity);
      if (state.alerted || state.entries.length < this.config.minimumDistinctIdentities) continue;
      let selected = null;
      let deltaMs = null;
      for (let index = 0; index <= state.entries.length - this.config.minimumDistinctIdentities; index += 1) {
        const candidate = state.entries.slice(index, index + this.config.minimumDistinctIdentities);
        const candidateDeltaMs = candidate[candidate.length - 1].receivedAtMs - candidate[0].receivedAtMs;
        if (this.config.windowMs === null || candidateDeltaMs <= this.config.windowMs) {
          selected = candidate;
          deltaMs = candidateDeltaMs;
          break;
        }
      }
      if (!selected || deltaMs === null) continue;
      state.alerted = true;
      candidates.push({
        tier,
        selected,
        deltaMs,
      });
    }
    if (!acceptedByPanel) this.stats.repeatIdentity += 1;
    if (!candidates.length) return null;

    const current = this.bestTierByMint.get(event.mint);
    const upgrades = candidates.filter(
      ({ tier }) => !current || tier.priority > current.priority,
    );
    if (!upgrades.length) return null;
    upgrades.sort((left, right) => right.tier.priority - left.tier.priority);
    const { tier, selected, deltaMs } = upgrades[0];
    const action = current ? "UPGRADE" : "OPEN";
    this.bestTierByMint.set(event.mint, tier);
    this.stats.signals += 1;
    if (action === "OPEN") this.stats.tabs += 1;
    return {
      action,
      mint: event.mint,
      tier: tier.name,
      tierLabel: tier.label,
      labels: selected.map((entry) => entry.label),
      identities: selected.map((entry) => entry.identity),
      windowMs: deltaMs,
      sameSlot: selected[0].slot === selected[selected.length - 1].slot,
      url: this.config.axiomUrlTemplate.replace("{mint}", event.mint),
    };
  }

}

export function makeSignalHistoryItem(signal, mode, atMs) {
  const timestamp = Number(atMs);
  if (!Number.isFinite(timestamp)) throw new Error("SIGNAL_TIMESTAMP_INVALID");
  return {
    id: `${timestamp}:${signal.action}:${signal.tier}:${signal.mint}`,
    mint: signal.mint,
    tier: signal.tierLabel,
    labels: [...signal.labels],
    identities: [...signal.identities],
    windowMs: Math.round(signal.windowMs),
    sameSlot: Boolean(signal.sameSlot),
    action: signal.action,
    mode,
    at: timestamp,
    url: signal.url,
  };
}

export function prependSignalHistory(history, item, limit = 40) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("SIGNAL_HISTORY_LIMIT_INVALID");
  const existing = Array.isArray(history) ? history : [];
  return [item, ...existing.filter((candidate) => candidate.id !== item.id)].slice(0, limit);
}

export class AlertEngine {
  constructor(settings = {}, dedupeLimit = 20_000) {
    this.settings = settings;
    this.dedupeLimit = dedupeLimit;
    this.byMint = new Map();
    this.single = new Set();
    this.conv = new Set();
    this.seen = new Set();
    this.seenOrder = [];
  }
  setSettings(settings) { this.settings = { ...this.settings, ...settings }; }
  remember(key) {
    if (this.seen.has(key)) return false;
    this.seen.add(key); this.seenOrder.push(key);
    while (this.seenOrder.length > this.dedupeLimit) this.seen.delete(this.seenOrder.shift());
    return true;
  }
  ingest(event) {
    const key = `${event.signature}:${event.wallet}:${event.mint}:BUY`;
    if (!this.remember(key)) return [];
    const now = Number(event.receivedAtMs), windowMs = Number(this.settings.windowMs ?? 5000);
    if (!Number.isFinite(now)) return [];
    let rows = (this.byMint.get(event.mint) ?? []).filter((row) => row.receivedAtMs >= now - windowMs);
    if (!rows.some((row) => row.identity === event.identity)) rows.push({ ...event, receivedAtMs: now });
    rows.sort((a, b) => a.receivedAtMs - b.receivedAtMs); this.byMint.set(event.mint, rows);
    const out = [];
    if (this.settings.singleEntryEnabled !== false && !this.single.has(event.mint)) {
      this.single.add(event.mint);
      out.push({ type: "SINGLE_ENTRY", mint: event.mint, labels: [event.label], deltaMs: 0 });
    }
    const needed = Math.max(1, Number(this.settings.minDistinctIdentities ?? 2));
    if (this.settings.convergenceEnabled !== false && !this.conv.has(event.mint) && rows.length >= needed) {
      for (let i = 0; i <= rows.length - needed; i += 1) {
        const selected = rows.slice(i, i + needed);
        const deltaMs = selected.at(-1).receivedAtMs - selected[0].receivedAtMs;
        if (deltaMs <= windowMs) {
          this.conv.add(event.mint);
          out.push({
            type: "CONVERGENCE",
            mint: event.mint,
            labels: selected.map((row) => row.label),
            deltaMs,
          });
          break;
        }
      }
    }
    return out;
  }
}

const timestamp = (value, fallback = Date.now() / 1000) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const signalRow = (signal = {}) => ({
  ts: timestamp(signal.trigger_timestamp),
  outcome: signal.purpose === "execution" ? "SIGNAL" : "TRACKER_SIGNAL",
  event_type: signal.purpose === "execution" ? "EXECUTION_SIGNAL" : "TRACKER_SIGNAL",
  labels: signal.labels || signal.identities || [],
  mint: signal.mint || "",
  tier: signal.purpose === "execution" ? "BUY" : "TAB",
  error: null,
});

const noticeRow = (notice = {}) => {
  if (notice.type !== "EXECUTION_RESULT") return null;
  const signal = notice.signal || {};
  return {
    ts: timestamp(notice.ts, timestamp(signal.trigger_timestamp)),
    outcome: notice.ok ? "BUY_CONFIRMED" : "BUY_REJECTED",
    event_type: notice.ok ? "BUY_CONFIRMED" : "BUY_REJECTED",
    labels: signal.labels || signal.identities || [],
    mint: signal.mint || "",
    tier: notice.ok ? "BUY" : "ERROR",
    error: notice.ok ? null : String(notice.error || "BUY отклонён"),
  };
};

export function buildAuditTape({ serverEvents = [], recentSignals = [], notices = [] } = {}) {
  const rows = [
    ...serverEvents,
    ...recentSignals.map(signalRow),
    ...notices.map(noticeRow).filter(Boolean),
  ];
  const seen = new Set();
  return rows
    .filter((row) => row && (row.mint || row.error || row.event_type))
    .sort((left, right) => timestamp(right.ts, 0) - timestamp(left.ts, 0))
    .filter((row) => {
      const key = [row.outcome, row.mint, Math.floor(timestamp(row.ts, 0) * 10)].join(":");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 40);
}

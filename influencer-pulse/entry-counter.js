const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// Count distinct tracked identities that have a verified positive BUY delta.
// A later sell does not erase the historical observation.
export function addObservedBuy(current, event, nowMs = Date.now()) {
  const mint = String(event?.mint ?? "");
  const identity = String(event?.identity ?? event?.wallet ?? "");
  if (!BASE58.test(mint) || !identity) return null;
  const identities = Array.isArray(current?.entryIdentities) ? current.entryIdentities : [];
  if (identities.includes(identity) || identities.length >= 250) return null;
  const labels = Array.isArray(current?.entryLabels) ? current.entryLabels : [];
  return {
    ...(current ?? {}),
    mint,
    entryIdentities: [...identities, identity],
    entryLabels: [...labels, String(event?.label ?? identity).slice(0, 80)],
    entryCount: identities.length + 1,
    updatedAtMs: nowMs,
  };
}

export const SOCKET_STALE_AFTER_MS = 35_000;
export const SIGNAL_REPLAY_MAX_AGE_SECONDS = 120;

export function socketMessageIsFresh(lastMessageAt, now = Date.now()) {
  return Number(lastMessageAt) > 0 && now - Number(lastMessageAt) <= SOCKET_STALE_AFTER_MS;
}

export function replayableSignals(rows, nowSeconds = Date.now() / 1000) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => {
      const emittedAt = Number(row?.emitted_ts || 0);
      return row?.signal?.mint
        && emittedAt > 0
        && nowSeconds - emittedAt >= 0
        && nowSeconds - emittedAt <= SIGNAL_REPLAY_MAX_AGE_SECONDS;
    })
    .sort((left, right) => Number(left.emitted_ts) - Number(right.emitted_ts));
}

export function offlineConsoleSnapshot(value) {
  if (!value || typeof value !== "object") return null;
  return {
    ...value,
    gateway: { ...(value.gateway || {}), connected: false },
    bot: { ...(value.bot || {}), ready: false, stream: "offline" },
  };
}

export function privateLinkConfigured(stored, deployment) {
  return Boolean(
    stored?.privateClientId
    || stored?.pendingActivationCode
    || deployment?.bootstrap_activation_token,
  );
}

export function recoverableDeviceAuthError(value) {
  return /DEVICE_(?:UNKNOWN|REVOKED|KEY_MISSING)|AUTH_SIGNATURE_INVALID/.test(
    String(value || ""),
  );
}

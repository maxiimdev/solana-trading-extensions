(() => {
  const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  function normalizeName(value) {
    return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  }

  function tokenAddressOf(row) {
    if (!row || typeof row !== "object") return null;
    for (const key of ["tokenAddress", "token_address", "mint", "address"]) {
      const value = String(row[key] ?? "");
      if (BASE58.test(value)) return value;
    }
    return null;
  }

  function parseTime(value) {
    if (value == null || value === "") return null;
    if (typeof value === "number" || /^\d+(?:\.\d+)?$/.test(String(value))) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) return null;
      if (number > 1e15) return Math.round(number / 1000);
      if (number > 1e12) return Math.round(number);
      if (number > 1e9) return Math.round(number * 1000);
      return null;
    }
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function timeOf(row) {
    if (!row || typeof row !== "object") return null;
    const created = [
      "createdAt", "created_at", "pairCreatedAt", "pair_created_at",
      "createdTimestamp", "creationTime", "createdTime",
    ];
    for (const key of created) {
      const ms = parseTime(row[key]);
      if (ms) return { ms, kind: "created" };
    }
    const lastTx = [
      "lastTransactionAt", "lastTransactionTime", "lastTransactionTimestamp",
      "lastTxAt", "lastTxTime", "last_tx_at", "last_tx",
    ];
    for (const key of lastTx) {
      const ms = parseTime(row[key]);
      if (ms) return { ms, kind: "last_tx" };
    }
    return null;
  }

  function nameOf(row) {
    if (!row || typeof row !== "object") return "";
    return String(row.tokenName ?? row.token_name ?? row.name ?? "").trim();
  }

  function flattenRows(values) {
    const rows = [];
    for (const value of values) {
      if (Array.isArray(value)) rows.push(...value);
    }
    return rows.filter((row) => row && typeof row === "object");
  }

  function dedupeRows(rows, currentMint) {
    const seen = new Set();
    const output = [];
    for (const row of rows) {
      const address = tokenAddressOf(row);
      if (address === currentMint) continue;
      const key = address ?? JSON.stringify([
        nameOf(row), row.tokenTicker ?? row.ticker ?? "", row.tokenImage ?? row.image ?? "",
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      output.push(row);
    }
    return output;
  }

  function newest(rows) {
    return [...rows].sort((a, b) => (timeOf(b)?.ms ?? 0) - (timeOf(a)?.ms ?? 0));
  }

  function summarize({ mint, name, image, similar }) {
    const imageOk = image?.ok === true && image.data && typeof image.data === "object";
    const similarOk = similar?.ok === true && similar.data && typeof similar.data === "object";
    const rawImageRows = imageOk ? flattenRows([
      image.data.trending, image.data.og, image.data.otherChains,
    ]) : [];
    const selfIncluded = rawImageRows.some((row) => tokenAddressOf(row) === mint);
    const imageRows = imageOk ? dedupeRows(rawImageRows, mint) : [];
    const apiImageCount = imageOk ? Number(image.data.count) : NaN;
    const adjustedApiImageCount = Number.isFinite(apiImageCount) && apiImageCount >= 0
      ? Math.max(0, apiImageCount - (selfIncluded ? 1 : 0))
      : 0;
    const imageCount = imageOk ? Math.max(imageRows.length, adjustedApiImageCount) : null;

    const normalized = normalizeName(name);
    const candidates = similarOk ? dedupeRows(flattenRows([
      similar.data?.byName?.trending, similar.data?.byName?.og,
    ]), mint) : [];
    const nameRows = normalized
      ? candidates.filter((row) => normalizeName(nameOf(row)) === normalized)
      : [];
    const imageAddresses = new Set(imageRows.map(tokenAddressOf).filter(Boolean));
    const replayRows = nameRows.filter((row) => {
      const address = tokenAddressOf(row);
      return address && imageAddresses.has(address);
    });

    let status = "UNKNOWN";
    if (imageOk && imageCount > 0) {
      status = replayRows.length > 0 ? "RED_REPLAY" : "RED_IMAGE";
    } else if (imageOk && imageCount === 0 && similarOk && normalized) {
      status = nameRows.length > 0 ? "YELLOW" : "GREEN";
    }

    return {
      mint,
      name: String(name ?? "").trim(),
      status,
      imageOk,
      similarOk,
      imageCount,
      nameCount: similarOk && normalized ? nameRows.length : null,
      replayCount: similarOk && normalized ? replayRows.length : null,
      imageRows: newest(imageRows),
      nameRows: newest(nameRows),
      replayRows: newest(replayRows),
      errors: [
        image?.ok === false ? image.error ?? "IMAGE_LOOKUP_FAILED" : null,
        similar?.ok === false ? similar.error ?? "SIMILAR_LOOKUP_FAILED" : null,
      ].filter(Boolean),
    };
  }

  globalThis.IPV2Individuality = Object.freeze({
    normalizeName,
    tokenAddressOf,
    timeOf,
    nameOf,
    summarize,
  });
})();

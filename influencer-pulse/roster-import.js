const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const MAX_IMPORT_WALLETS = 250;

export function validateAxiomWallets(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_IMPORT_WALLETS) {
    throw new Error(`Нужен JSON-массив от 1 до ${MAX_IMPORT_WALLETS} кошельков`);
  }
  const seen = new Set();
  return rows.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`Строка ${index + 1}: нужен объект Axiom`);
    const wallet = String(row.trackedWalletAddress ?? "").trim();
    if (!WALLET.test(wallet)) throw new Error(`Строка ${index + 1}: неверный trackedWalletAddress`);
    if (seen.has(wallet)) throw new Error(`Строка ${index + 1}: повтор адреса`);
    seen.add(wallet);
    return { trackedWalletAddress: wallet, name: String(row.name ?? "").trim().slice(0, 80) };
  });
}

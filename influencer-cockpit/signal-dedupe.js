export class MintActionDeduper {
  constructor(limit = 1000) {
    this.limit = limit;
    this.claiming = new Set();
  }

  async claim(mint, loadOpened, saveOpened) {
    if (!mint || this.claiming.has(mint)) return false;
    this.claiming.add(mint);
    try {
      const opened = new Set(await loadOpened());
      if (opened.has(mint)) return false;
      opened.add(mint);
      await saveOpened([...opened].slice(-this.limit));
      return true;
    } finally {
      this.claiming.delete(mint);
    }
  }
}

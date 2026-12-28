const demoState = {
  running: true,
  connection: "connected",
  source: "Solana processed logs",
  creatorsLoaded: 101019,
  launchesSeen: 184,
  signalsSeen: 2,
  snapshotCutoff: "2026-09-20T00:00:00+00:00",
  mode: "light3",
  signals: [
    {
      mint: "DemoSignalMint111111111111111111111111pump",
      creator: "F2HLMfNTCzgQNkpwu5RgzRNdnnPtwrbnwqVD5rtVhmu",
      symbol: "TJR",
      name: "The Jobless Reincarnation",
      receivedAtMs: Date.now() - 6_000,
      migrationCount: 3,
      capCount: 5,
      newestGoodCount: 2,
      historySize: 5,
      mode: "strict5",
      url: "https://axiom.trade/meme/DemoSignalMint111111111111111111111111pump?chain=sol",
      history: [
        { mint: "a", symbol: "FATMUSIC", migrated: false, peakCapUsd: 27735 },
        { mint: "b", symbol: "DeFlock", migrated: true, peakCapUsd: 32048 },
        { mint: "c", symbol: "Chinese", migrated: false, peakCapUsd: 21816 },
        { mint: "d", symbol: "Verity", migrated: true, peakCapUsd: 32048 },
        { mint: "e", symbol: "PEPEAI", migrated: true, peakCapUsd: 32048 },
      ],
    },
    {
      mint: "DemoSignalMint222222222222222222222222pump",
      creator: "GZbDsxWJn64PTLo3mLAMwLAgxyqDBvAZW8DCBcH6EmNG",
      symbol: "RICH",
      name: "Rich Signal",
      receivedAtMs: Date.now() - 71_000,
      migrationCount: 1,
      capCount: 1,
      newestGoodCount: 1,
      historySize: 1,
      mode: "light3",
      url: "https://axiom.trade/meme/DemoSignalMint222222222222222222222222pump?chain=sol",
      history: [
        { mint: "j", symbol: "STACK", migrated: true, peakCapUsd: 32048 },
      ],
    },
  ],
};

globalThis.chrome = {
  runtime: {
    sendMessage: async (message) => {
      if (message.type === "CLEAR_SIGNALS") return { ...demoState, signals: [] };
      if (message.type === "SET_MODE") {
        demoState.mode = message.mode;
        return { ...demoState };
      }
      return demoState;
    },
  },
  storage: { onChanged: { addListener: () => undefined } },
};

await import("./sidepanel.js");

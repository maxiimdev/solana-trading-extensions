import test from "node:test";
import assert from "node:assert/strict";

import {
  DevRadarEngine,
  RADAR_MODE_LIGHT,
  modeOptions,
  marketCapUsd,
  qualifyHistory,
} from "../tracker-core.js";

function coin(index, { migrated = false, cap = 25_000 } = {}) {
  return {
    mint: `mint-${index}`,
    symbol: `C${index}`,
    birthNs: String(index),
    migrated,
    peakCapUsd: cap,
    supplyAtoms: "1000000000000000",
  };
}

test("rolling five qualifies with three good, two migrations and two fresh good coins", () => {
  const history = [
    coin(1, { cap: 5_000 }),
    coin(2, { cap: 7_000 }),
    coin(3, { migrated: true }),
    coin(4, { migrated: true }),
    coin(5),
  ];
  const result = qualifyHistory(history);
  assert.equal(result.qualified, true);
  assert.equal(result.migrationCount, 2);
  assert.equal(result.capCount, 3);
  assert.equal(result.newestGoodCount, 2);
});

test("one migration or a bad newest coin fails", () => {
  const oneMigration = [
    coin(1, { migrated: true }), coin(2), coin(3), coin(4), coin(5),
  ];
  assert.equal(qualifyHistory(oneMigration).qualified, false);
  const badNewest = [
    coin(1, { migrated: true }), coin(2, { migrated: true }),
    coin(3), coin(4), coin(5, { cap: 19_999 }),
  ];
  assert.equal(qualifyHistory(badNewest).qualified, false);
});

test("light mode requires all three newest launches to reach the good threshold", () => {
  const history = [
    coin(1, { cap: 2_000 }), coin(2, { cap: 3_000 }),
    coin(3), coin(4), coin(5),
  ];
  const light = qualifyHistory(history, modeOptions(RADAR_MODE_LIGHT));
  assert.equal(light.qualified, true);
  assert.equal(light.historyCount, 3);
  assert.equal(light.capCount, 3);
  history[4] = coin(5, { cap: 19_999 });
  assert.equal(qualifyHistory(history, modeOptions(RADAR_MODE_LIGHT)).qualified, false);
});

test("modes adapt to one or two known prior launches", () => {
  const migratedOnly = [coin(1, { migrated: true })];
  assert.equal(qualifyHistory(migratedOnly).qualified, true);
  assert.equal(
    qualifyHistory(migratedOnly, modeOptions(RADAR_MODE_LIGHT)).qualified,
    true,
  );

  const twoCapGood = [coin(1), coin(2)];
  assert.equal(
    qualifyHistory(twoCapGood, modeOptions(RADAR_MODE_LIGHT)).qualified,
    true,
  );
  assert.equal(qualifyHistory(twoCapGood).qualified, false);

  const twoGoodOneMigrated = [coin(1, { migrated: true }), coin(2)];
  assert.equal(qualifyHistory(twoGoodOneMigrated).qualified, true);
});

test("create evaluates prior history before appending the current coin", () => {
  const history = [
    coin(1, { migrated: true }), coin(2, { migrated: true }),
    coin(3), coin(4), coin(5),
  ];
  const engine = new DevRadarEngine({ creators: [{ creator: "dev-a", history }] });
  const result = engine.ingestCreate({
    creator: "dev-a",
    mint: "new-mint",
    name: "New Coin",
    symbol: "NEW",
    signature: "signature",
    receiveEpochNs: "100",
    tokenTotalSupplyAtoms: "1000000000000000",
    virtualSolLamports: "30000000000",
    virtualTokenAtoms: "1073000000000000",
  });
  assert.equal(result.signal?.mint, "new-mint");
  assert.deepEqual(result.signal?.history.map((row) => row.mint), ["mint-5", "mint-4", "mint-3", "mint-2", "mint-1"]);
  assert.equal(engine.historyFor("dev-a")[0].mint, "new-mint");
  assert.equal(engine.historyFor("dev-a").length, 5);
});

test("unknown creator is learned prospectively", () => {
  const engine = new DevRadarEngine({ creators: [] });
  for (let index = 1; index <= 5; index += 1) {
    const result = engine.ingestCreate({
      creator: "new-dev", mint: `new-${index}`, receiveEpochNs: String(index),
      tokenTotalSupplyAtoms: "1000000000000000",
      virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000",
    });
    assert.equal(result.signal, null);
  }
  assert.equal(engine.creatorCount(), 1);
  assert.equal(qualifyHistory(engine.historyFor("new-dev")).qualified, false);
});

test("five bad launches replace yesterday's good reputation", () => {
  const history = [
    coin(1, { migrated: true }), coin(2, { migrated: true }),
    coin(3), coin(4), coin(5),
  ];
  const engine = new DevRadarEngine({ creators: [{ creator: "rolling-dev", history }] });
  const emitted = [];
  for (let index = 6; index <= 11; index += 1) {
    const result = engine.ingestCreate({
      creator: "rolling-dev", mint: `bad-${index}`, receiveEpochNs: String(index),
      tokenTotalSupplyAtoms: "1000000000000000",
      virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000",
    });
    emitted.push(Boolean(result.signal));
  }
  assert.deepEqual(emitted, [true, false, false, false, false, false]);
  assert.deepEqual(
    engine.historyFor("rolling-dev").map((row) => row.mint),
    ["bad-11", "bad-10", "bad-9", "bad-8", "bad-7"],
  );
  assert.equal(qualifyHistory(engine.historyFor("rolling-dev")).qualified, false);
});

test("rolling update removes a dropped mint from the trade index", () => {
  const history = [coin(1), coin(2), coin(3), coin(4), coin(5)];
  const engine = new DevRadarEngine({ creators: [{ creator: "dev-a", history }] });
  engine.ingestCreate({
    creator: "dev-a", mint: "mint-6", receiveEpochNs: "6",
    tokenTotalSupplyAtoms: "1000000000000000",
    virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000",
  });
  assert.equal(engine.ingestTrade({ mint: "mint-1" }).tracked, false);
  assert.equal(engine.ingestTrade({ mint: "mint-6" }).tracked, true);
});

test("engine can switch between strict and light modes without losing history", () => {
  const history = [
    coin(1, { cap: 2_000 }), coin(2, { cap: 3_000 }),
    coin(3), coin(4), coin(5),
  ];
  const engine = new DevRadarEngine({ creators: [{ creator: "dev-a", history }] });
  assert.equal(qualifyHistory(engine.historyFor("dev-a"), engine.options).qualified, false);
  engine.setOptions(modeOptions(RADAR_MODE_LIGHT));
  assert.equal(qualifyHistory(engine.historyFor("dev-a"), engine.options).qualified, true);
});

test("light engine emits a mode-labelled signal from exactly three prior rows", () => {
  const history = [coin(1), coin(2), coin(3)];
  const engine = new DevRadarEngine(
    { creators: [{ creator: "dev-a", history }] },
    modeOptions(RADAR_MODE_LIGHT),
  );
  const result = engine.ingestCreate({
    creator: "dev-a", mint: "light-signal", receiveEpochNs: "4",
    tokenTotalSupplyAtoms: "1000000000000000",
    virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000",
  });
  assert.equal(result.signal?.mode, RADAR_MODE_LIGHT);
  assert.equal(result.signal?.historySize, 3);
  assert.deepEqual(result.signal?.history.map((row) => row.mint), ["mint-3", "mint-2", "mint-1"]);
});

test("engine reads compact v2 memory rows", () => {
  const engine = new DevRadarEngine({
    creators: [["compact-dev", [[
      "compact-mint", "CMP", "1", 1, 32_000, "1000000000000000",
    ]]]],
  });
  const history = engine.historyFor("compact-dev");
  assert.equal(history.length, 1);
  assert.equal(history[0].mint, "compact-mint");
  assert.equal(history[0].symbol, "CMP");
  assert.equal(history[0].migrated, true);
  assert.equal(qualifyHistory(history).qualified, true);
  const result = engine.ingestCreate({
    creator: "compact-dev", mint: "next-mint", receiveEpochNs: "2",
    tokenTotalSupplyAtoms: "1000000000000000",
    virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000",
  });
  assert.equal(result.signal?.mint, "next-mint");
  assert.equal(result.signal?.historySize, 1);
});

test("trade updates only a tracked history mint and marks migration", () => {
  const history = [coin(1), coin(2), coin(3), coin(4), coin(5)];
  const engine = new DevRadarEngine({ creators: [{ creator: "dev-a", history }] });
  const result = engine.ingestTrade({
    mint: "mint-5",
    postVirtualSolLamports: "40000000000",
    postVirtualTokenAtoms: "900000000000000",
    postRealTokenAtoms: "0",
  });
  assert.equal(result.tracked, true);
  assert.equal(engine.historyFor("dev-a")[0].migrated, true);
  assert.ok(engine.historyFor("dev-a")[0].peakCapUsd > 20_000);
  assert.equal(engine.ingestTrade({ mint: "unknown" }).tracked, false);
});

test("market cap uses exact reserve ratio and fixed research scale", () => {
  const cap = marketCapUsd(
    { virtualSolLamports: "30000000000", virtualTokenAtoms: "1073000000000000" },
    "1000000000000000",
  );
  assert.ok(Math.abs(cap - 2180.8014911463188) < 1e-9);
});

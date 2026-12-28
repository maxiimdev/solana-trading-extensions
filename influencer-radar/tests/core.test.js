import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  compileConfig,
  ConvergenceEngine,
  hasCompleteRelayCoverage,
  makeSignalHistoryItem,
  parseRosterCsv,
  prependSignalHistory,
} from "../tracker-core.js";

const root = new URL("..", import.meta.url);
const readJson = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));

test("ANY2 roster preserves 39 identities, 41 wallets and merged clusters", async () => {
  const raw = await readJson("config_any2_all39.json");
  const roster = await readFile(new URL("roster_any2_all39.csv", root), "utf8");
  const identities = parseRosterCsv(roster);
  const config = compileConfig(raw, roster);
  assert.equal(identities.length, 39);
  assert.equal(config.walletMap.size, 41);
  assert.equal(identities.find((item) => item.identity === "demo_025").addresses.length, 2);
  assert.equal(identities.find((item) => item.identity === "demo_024").addresses.length, 2);
});

test("deployed ANY2 roster preserves 73 identities and 74 fully relayed wallets", async () => {
  const raw = await readJson("config_any2_all73.json");
  const roster = await readFile(new URL("roster_any2_all73.csv", root), "utf8");
  const identities = parseRosterCsv(roster);
  const config = compileConfig(raw, roster);
  assert.equal(identities.length, 73);
  assert.equal(config.walletMap.size, 74);
  assert.equal(identities.find((item) => item.identity === "demo_025").addresses.length, 2);
});

test("unified ANY2 roster exactly matches the owner replacement and 30-second rule", async () => {
  const raw = await readJson("config_any2_unified.json");
  const roster = await readFile(new URL("roster_any2_unified.csv", root), "utf8");
  const identities = parseRosterCsv(roster);
  const config = compileConfig(raw, roster);
  assert.equal(identities.length, 152);
  assert.equal(config.walletMap.size, 159);
  assert.equal(config.windowMs, 30_000);
  assert.equal(raw.tiers[0].max_development_rank, 152);
  assert.equal(createHash("sha256").update(roster).digest("hex"), raw.roster.sha256);
  const multiWalletIdentity = identities.find((identity) => identity.addresses.length > 1);
  assert.ok(multiWalletIdentity);
  const engine = new ConvergenceEngine(config);
  const mint = "same-person";
  assert.equal(engine.ingest({ mint, wallet: multiWalletIdentity.addresses[0], signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  assert.equal(engine.ingest({ mint, wallet: multiWalletIdentity.addresses[1], signature: "b", slot: 2, receivedAtMs: 2000 }), null);
});

test("relay coverage fails closed when its subscription count differs from the configured roster", () => {
  assert.equal(hasCompleteRelayCoverage(159, 159, 159), true);
  assert.equal(hasCompleteRelayCoverage(159, 107, 107), false);
  assert.equal(hasCompleteRelayCoverage(159, 159, 107), false);
});

test("owner 30-second mode opens once for two distinct names at the boundary", async () => {
  const raw = await readJson("config_any2_unified.json");
  const roster = await readFile(new URL("roster_any2_unified.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const wallets = config.identities.slice(0, 2).map((identity) => identity.addresses[0]);
  const onTime = new ConvergenceEngine(config);
  onTime.ingest({ mint: "on-time", wallet: wallets[0], signature: "a", slot: 1, receivedAtMs: 1000 });
  const signal = onTime.ingest({ mint: "on-time", wallet: wallets[1], signature: "b", slot: 2, receivedAtMs: 31_000 });
  assert.equal(signal?.action, "OPEN");
  assert.equal(signal?.windowMs, 30_000);
  assert.equal(onTime.ingest({ mint: "on-time", wallet: wallets[1], signature: "c", slot: 3, receivedAtMs: 31_100 }), null);
  const late = new ConvergenceEngine(config);
  late.ingest({ mint: "late", wallet: wallets[0], signature: "d", slot: 1, receivedAtMs: 1000 });
  assert.equal(late.ingest({ mint: "late", wallet: wallets[1], signature: "e", slot: 2, receivedAtMs: 31_001 }), null);
});

test("ANY2 opens only after a second distinct identity inside five seconds", async () => {
  const raw = await readJson("config_any2_all39.json");
  const roster = await readFile(new URL("roster_any2_all39.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const engine = new ConvergenceEngine(config);
  const wallets = [...config.walletMap.keys()];
  const mint = "Mint111111111111111111111111111111111111";
  assert.equal(engine.ingest({ mint, wallet: wallets[0], signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  const signal = engine.ingest({ mint, wallet: wallets[1], signature: "b", slot: 2, receivedAtMs: 4100 });
  assert.equal(signal.action, "OPEN");
  assert.equal(signal.tier, "ANY2");
  assert.equal(signal.windowMs, 3100);
  assert.equal(engine.ingest({ mint, wallet: wallets[2], signature: "c", slot: 3, receivedAtMs: 4200 }), null);
});

test("two CLUSTER_A wallets remain one identity", async () => {
  const raw = await readJson("config_any2_all39.json");
  const roster = await readFile(new URL("roster_any2_all39.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const engine = new ConvergenceEngine(config);
  const CLUSTER_A = config.identities.find((item) => item.identity === "demo_025");
  const mint = "CupseyMint111111111111111111111111111111";
  assert.equal(engine.ingest({ mint, wallet: CLUSTER_A.addresses[0], signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  assert.equal(engine.ingest({ mint, wallet: CLUSTER_A.addresses[1], signature: "b", slot: 2, receivedAtMs: 1200 }), null);
});

test("two CLUSTER_B wallets remain one identity", async () => {
  const raw = await readJson("config_any2_all39.json");
  const roster = await readFile(new URL("roster_any2_all39.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const engine = new ConvergenceEngine(config);
  const CLUSTER_B = config.identities.find((item) => item.identity === "demo_024");
  const mint = "KoreanMint111111111111111111111111111111";
  assert.equal(engine.ingest({ mint, wallet: CLUSTER_B.addresses[0], signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  assert.equal(engine.ingest({ mint, wallet: CLUSTER_B.addresses[1], signature: "b", slot: 2, receivedAtMs: 1200 }), null);
});

test("TOP10 single opens once on first tracked buy", async () => {
  const raw = await readJson("config_top10_single.json");
  const config = compileConfig(raw);
  const engine = new ConvergenceEngine(config);
  const wallet = [...config.walletMap.keys()][0];
  const mint = "TopMint1111111111111111111111111111111111";
  const signal = engine.ingest({ mint, wallet, signature: "a", slot: 1, receivedAtMs: 1000 });
  assert.equal(signal.action, "OPEN");
  assert.equal(signal.tier, "TOP10_SINGLE");
  assert.equal(engine.ingest({ mint, wallet, signature: "b", slot: 2, receivedAtMs: 1500 }), null);
});

test("ALL_TOPS emits an upgrade without a second OPEN", async () => {
  const raw = await readJson("config_all_tops.json");
  const config = compileConfig(raw);
  const engine = new ConvergenceEngine(config);
  const rank11 = config.identities.find((item) => item.development_rank === 11).addresses[0];
  const rank12 = config.identities.find((item) => item.development_rank === 12).addresses[0];
  const rank1 = config.identities.find((item) => item.development_rank === 1).addresses[0];
  const rank2 = config.identities.find((item) => item.development_rank === 2).addresses[0];
  const mint = "TierMint111111111111111111111111111111111";
  assert.equal(engine.ingest({ mint, wallet: rank11, signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  const balanced = engine.ingest({ mint, wallet: rank12, signature: "b", slot: 2, receivedAtMs: 1300 });
  assert.equal(balanced.action, "OPEN");
  assert.equal(balanced.tier, "BALANCED");
  assert.equal(engine.ingest({ mint, wallet: rank1, signature: "c", slot: 3, receivedAtMs: 1600 }), null);
  const quality = engine.ingest({ mint, wallet: rank2, signature: "d", slot: 4, receivedAtMs: 1800 });
  assert.equal(quality.action, "UPGRADE");
  assert.equal(quality.tier, "QUALITY");
  assert.equal(engine.stats.tabs, 1);
});

test("ANY2 accepts the exact five-second boundary and rejects a later second identity", async () => {
  const raw = await readJson("config_any2_all73.json");
  const roster = await readFile(new URL("roster_any2_all73.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const wallets = [...config.walletMap.keys()];

  const boundary = new ConvergenceEngine(config);
  boundary.ingest({ mint: "boundary", wallet: wallets[0], signature: "a", slot: 1, receivedAtMs: 1000 });
  assert.equal(
    boundary.ingest({ mint: "boundary", wallet: wallets[1], signature: "b", slot: 2, receivedAtMs: 6000 }).windowMs,
    5000,
  );

  const late = new ConvergenceEngine(config);
  late.ingest({ mint: "late", wallet: wallets[0], signature: "c", slot: 1, receivedAtMs: 1000 });
  assert.equal(late.ingest({ mint: "late", wallet: wallets[1], signature: "d", slot: 2, receivedAtMs: 6001 }), null);
});

test("ANY2 accepts a later fast pair after an earlier stale identity", async () => {
  const raw = await readJson("config_any2_unified.json");
  const roster = await readFile(new URL("roster_any2_unified.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const engine = new ConvergenceEngine(config);
  const wallets = config.identities.slice(0, 3).map((identity) => identity.addresses[0]);
  assert.equal(engine.ingest({ mint: "sliding", wallet: wallets[0], signature: "a", slot: 1, receivedAtMs: 1000 }), null);
  assert.equal(engine.ingest({ mint: "sliding", wallet: wallets[1], signature: "b", slot: 2, receivedAtMs: 40000 }), null);
  const signal = engine.ingest({ mint: "sliding", wallet: wallets[2], signature: "c", slot: 3, receivedAtMs: 41000 });
  assert.equal(signal.action, "OPEN");
  assert.equal(signal.windowMs, 1000);
});

test("ANY2 preserves a valid source-time pair when LaunchLab receipt resolution returns out of order", async () => {
  const raw = await readJson("config_any2_unified.json");
  const roster = await readFile(new URL("roster_any2_unified.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  const engine = new ConvergenceEngine(config);
  const wallets = config.identities.slice(0, 2).map((identity) => identity.addresses[0]);
  assert.equal(engine.ingest({ mint: "out-of-order", wallet: wallets[1], signature: "later", slot: 2, receivedAtMs: 2400 }), null);
  const signal = engine.ingest({ mint: "out-of-order", wallet: wallets[0], signature: "earlier", slot: 1, receivedAtMs: 1000 });
  assert.equal(signal.action, "OPEN");
  assert.equal(signal.windowMs, 1400);
});

test("unlimited ANY2 keeps a mint state for the tracker session and accepts a later second identity", async () => {
  const raw = await readJson("config_any2_unlimited.json");
  const roster = await readFile(new URL("roster_any2_unified.csv", root), "utf8");
  const config = compileConfig(raw, roster);
  assert.equal(config.windowMs, null);
  assert.equal(config.stateTtlMs, null);
  assert.equal(config.walletMap.size, 159);

  const engine = new ConvergenceEngine(config);
  const firstWallet = config.identities[0].addresses[0];
  const secondWallet = config.identities[1].addresses[0];
  engine.ingest({ mint: "unlimited", wallet: firstWallet, signature: "a", slot: 1, receivedAtMs: 1000 });
  engine.prune(1000 + (90 * 60 * 1000));
  const signal = engine.ingest({ mint: "unlimited", wallet: secondWallet, signature: "b", slot: 2, receivedAtMs: 1000 + (90 * 60 * 1000) });
  assert.equal(signal.action, "OPEN");
  assert.equal(signal.tier, "ANY2_UNLIMITED");
  assert.equal(signal.windowMs, 90 * 60 * 1000);
});

test("signal history keeps multiple newest signals and applies a hard limit", () => {
  const sample = (mint, at) => makeSignalHistoryItem({
    action: "OPEN",
    mint,
    tier: "ANY2",
    tierLabel: "ANY 2 OF 73",
    labels: ["Alpha", "Beta"],
    identities: ["alpha", "beta"],
    windowMs: 1234.4,
    sameSlot: false,
    url: `https://axiom.trade/t/${mint}`,
  }, "ANY2_ALL73", at);
  let history = prependSignalHistory([], sample("mint-a", 1000), 2);
  history = prependSignalHistory(history, sample("mint-b", 2000), 2);
  history = prependSignalHistory(history, sample("mint-c", 3000), 2);
  assert.deepEqual(history.map((item) => item.mint), ["mint-c", "mint-b"]);
  assert.equal(history[0].windowMs, 1234);
});

test("navigation selector exposes adjacent-tab and current-tab modes", async () => {
  const popup = await readFile(new URL("popup.html", root), "utf8");
  assert.match(popup, /name="navigationMode" value="ADJACENT_TAB"/);
  assert.match(popup, /name="navigationMode" value="CURRENT_TAB"/);
  assert.match(popup, /Откроет Axiom справа от активной/);
  assert.match(popup, /Поменяет ссылку в активной вкладке/);
});

test("adjacent-tab navigation creates Axiom immediately to the right of the active tab", async () => {
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  assert.match(worker, /chrome\.tabs\.query\(\{ active: true, currentWindow: true \}\)/);
  assert.match(worker, /properties\.index = activeTab\.index \+ 1/);
  assert.match(worker, /chrome\.tabs\.create\(properties\)/);
  assert.match(worker, /async function openSignal\(signal, navigationMode\)[\s\S]*?return openSignalInAdjacentTab\(signal\)/);
  assert.match(worker, /if \(signal\.action === "OPEN"\)[\s\S]*?await openSignal\(signal, state\.navigationMode\)/);
});

test("current-tab navigation replaces only the active tab with an allowlisted Axiom URL", async () => {
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  assert.match(worker, /async function openSignalInCurrentTab\(signal\)[\s\S]*?SIGNAL_URL_REJECTED/);
  assert.match(worker, /if \(!Number\.isInteger\(activeTab\?\.id\)\) throw new Error\("ACTIVE_TAB_UNAVAILABLE"\)/);
  assert.match(worker, /chrome\.tabs\.update\(activeTab\.id, \{ url: signal\.url \}\)/);
  assert.match(worker, /if \(navigationMode === "CURRENT_TAB"\) return openSignalInCurrentTab\(signal\)/);
});

test("signal sound is the original two-note triangle chime", async () => {
  const offscreen = await readFile(new URL("offscreen.js", root), "utf8");
  assert.match(offscreen, /\[\[740, 0\], \[988, 0\.11\]\]/);
  assert.match(offscreen, /oscillator\.type = "triangle"/);
  assert.doesNotMatch(offscreen, /Two short low kicks|initialHz: 108|initialHz: 156/);
});

test("toolbar icon opens the native full-height Side Panel instead of a popup", async () => {
  const manifest = await readJson("manifest.json");
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  const styles = await readFile(new URL("popup.css", root), "utf8");
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.deepEqual(manifest.side_panel, { default_path: "popup.html" });
  assert.equal(manifest.action.default_popup, undefined);
  assert.match(worker, /chrome\.sidePanel\.setPanelBehavior\(\{ openPanelOnActionClick: true \}\)/);
  assert.match(styles, /body\s*\{[\s\S]*?height: 100vh;/);
  assert.match(styles, /\.signal-section\s*\{[\s\S]*?flex: 1 1 auto;/);
});

test("an extension reload preserves the retained signal history", async () => {
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  assert.match(worker, /async function restoreState\(\)[\s\S]*?signalHistory/);
  assert.match(worker, /chrome\.runtime\.onInstalled\.addListener\(async \(\) => \{[\s\S]*?await restoreState\(\);/);
});

test("unified mode blocks incoming buys until the relay reports full roster coverage", async () => {
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  assert.match(worker, /hasCompleteRelayCoverage\(/);
  assert.match(worker, /Relay покрывает \$\{subscriptions\}\/\$\{state\.trackedWallets\} адресов/);
  assert.match(worker, /if \(state\.connection !== "connected"\) return;/);
});

test("relay scope is visible as Pump custom pairs plus Stonk LaunchLab", async () => {
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  const popup = await readFile(new URL("popup.js", root), "utf8");
  assert.match(worker, /markets: Array\.isArray\(message\.markets\)/);
  assert.match(popup, /PUMP_AND_CUSTOM_PAIRS: "Pump \+ пары"/);
  assert.match(popup, /RAYDIUM_LAUNCHLAB_STONK: "Stonk \/ LaunchLab"/);
});

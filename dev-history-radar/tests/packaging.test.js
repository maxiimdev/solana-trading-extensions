import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

test("package uses browser-origin-compatible websocket endpoints", async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  const worker = await readFile(new URL("service-worker.js", root), "utf8");
  const csp = manifest.content_security_policy.extension_pages;

  for (const endpoint of [
    "wss://solana-rpc.publicnode.com",
    "wss://solana.publicnode.com",
  ]) {
    assert.ok(worker.includes(endpoint));
    assert.ok(csp.includes(endpoint));
  }
  assert.equal(worker.includes("wss://api.mainnet-beta.solana.com"), false);
  assert.equal(csp.includes("wss://api.mainnet-beta.solana.com"), false);
});

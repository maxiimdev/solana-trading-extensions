import test from "node:test";
import assert from "node:assert/strict";

import { decodeCreateEvent, decodeTradeEvent } from "../pump-decoder.js";

const fromHex = (value) => Uint8Array.from(value.match(/../g).map((item) => Number.parseInt(item, 16)));

function u32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function u64(value) {
  let number = BigInt(value);
  const bytes = new Uint8Array(8);
  for (let index = 0; index < 8; index += 1) {
    bytes[index] = Number(number & 255n);
    number >>= 8n;
  }
  return bytes;
}

function text(value) {
  const bytes = new TextEncoder().encode(value);
  return Uint8Array.from([...u32(bytes.length), ...bytes]);
}

function join(...parts) {
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

test("create decoder reads name symbol identities and reserves", () => {
  const zeroKey = new Uint8Array(32);
  const payload = join(
    fromHex("1b72a94ddeeb6376"),
    text("Signal Coin"), text("SIG"), text("https://ignored.example"),
    zeroKey, zeroKey, zeroKey, zeroKey,
    u64(1), u64(1_073_000_000_000_000n), u64(30_000_000_000n),
    u64(793_100_000_000_000n), u64(1_000_000_000_000_000n),
  );
  const event = decodeCreateEvent(payload);
  assert.equal(event?.name, "Signal Coin");
  assert.equal(event?.symbol, "SIG");
  assert.equal(event?.mint, "1".repeat(32));
  assert.equal(event?.creator, "1".repeat(32));
  assert.equal(event?.virtualSolLamports, "30000000000");
});

test("trade decoder reads post-state and migration boundary", () => {
  const zeroKey = new Uint8Array(32);
  const payload = join(
    fromHex("bddb7fd34ee661ee"), zeroKey,
    u64(20_000_000), u64(10_000_000), Uint8Array.of(1), zeroKey,
    u64(1), u64(40_000_000_000n), u64(900_000_000_000_000n),
    u64(1), u64(0),
  );
  const event = decodeTradeEvent(payload);
  assert.equal(event?.side, "buy");
  assert.equal(event?.postVirtualSolLamports, "40000000000");
  assert.equal(event?.postRealTokenAtoms, "0");
});

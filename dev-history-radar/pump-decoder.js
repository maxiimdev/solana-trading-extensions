const EVENT_CPI_DISC = "e445a52e51cb9a1d";
const CREATE_DISC = "1b72a94ddeeb6376";
const TRADE_DISC = "bddb7fd34ee661ee";
export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const NATIVE_SOL_MINT = "11111111111111111111111111111111";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const decoder = new TextDecoder("utf-8", { fatal: true });

function hex(bytes, start = 0, end = bytes.length) {
  return [...bytes.slice(start, end)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function base58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let encoded = "";
  while (number > 0n) {
    const remainder = Number(number % 58n);
    number /= 58n;
    encoded = BASE58[remainder] + encoded;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  return "1".repeat(zeros) + encoded;
}

function bytesFromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function stripEventCpi(bytes) {
  if (hex(bytes, 0, 8) === EVENT_CPI_DISC) return bytes.slice(8);
  return bytes;
}

class Reader {
  constructor(bytes, offset = 0) {
    this.bytes = bytes;
    this.offset = offset;
  }

  take(size) {
    const end = this.offset + size;
    if (end > this.bytes.length) throw new Error("TRUNCATED_BORSH");
    const result = this.bytes.slice(this.offset, end);
    this.offset = end;
    return result;
  }

  u32() {
    const bytes = this.take(4);
    return bytes[0] + bytes[1] * 256 + bytes[2] * 65_536 + bytes[3] * 16_777_216;
  }

  u64() {
    const bytes = this.take(8);
    let value = 0n;
    for (let index = 7; index >= 0; index -= 1) value = value * 256n + BigInt(bytes[index]);
    return value;
  }

  i64() {
    const unsigned = this.u64();
    return unsigned >= (1n << 63n) ? unsigned - (1n << 64n) : unsigned;
  }

  boolean() {
    const value = this.take(1)[0];
    if (value !== 0 && value !== 1) throw new Error("INVALID_BOOL");
    return value === 1;
  }

  string() {
    const size = this.u32();
    if (size > 16_384) throw new Error("STRING_TOO_LONG");
    return decoder.decode(this.take(size));
  }

  pubkey() {
    return base58(this.take(32));
  }
}

export function decodeCreateEvent(rawBytes) {
  const bytes = stripEventCpi(rawBytes);
  if (hex(bytes, 0, 8) !== CREATE_DISC) return null;
  try {
    const reader = new Reader(bytes, 8);
    const result = {
      eventKind: "create",
      name: reader.string().trim(),
      symbol: reader.string().trim(),
      uri: reader.string(),
      mint: reader.pubkey(),
      bondingCurve: reader.pubkey(),
      user: reader.pubkey(),
      creator: reader.pubkey(),
      chainTimestamp: reader.i64().toString(),
      virtualTokenAtoms: reader.u64().toString(),
      virtualSolLamports: reader.u64().toString(),
      realTokenAtoms: reader.u64().toString(),
      tokenTotalSupplyAtoms: reader.u64().toString(),
      tokenProgram: "",
      mayhemMode: null,
      cashbackEnabled: null,
      quoteMint: NATIVE_SOL_MINT,
    };
    if (bytes.length - reader.offset >= 74) {
      result.tokenProgram = reader.pubkey();
      result.mayhemMode = reader.boolean();
      result.cashbackEnabled = reader.boolean();
      result.quoteMint = reader.pubkey();
      result.virtualSolLamports = reader.u64().toString();
    }
    return result;
  } catch {
    return null;
  }
}

export function decodeTradeEvent(rawBytes) {
  const bytes = stripEventCpi(rawBytes);
  if (bytes.length < 129 || hex(bytes, 0, 8) !== TRADE_DISC) return null;
  try {
    const reader = new Reader(bytes, 8);
    return {
      eventKind: "trade",
      mint: reader.pubkey(),
      solAmountLamports: reader.u64().toString(),
      tokenAmountAtoms: reader.u64().toString(),
      side: reader.boolean() ? "buy" : "sell",
      wallet: reader.pubkey(),
      chainTimestamp: reader.i64().toString(),
      postVirtualSolLamports: reader.u64().toString(),
      postVirtualTokenAtoms: reader.u64().toString(),
      postRealSolLamports: reader.u64().toString(),
      postRealTokenAtoms: reader.u64().toString(),
    };
  } catch {
    return null;
  }
}

export function decodedPumpEvents(message, receivedAtMs = Date.now()) {
  if (message?.method !== "logsNotification") return [];
  const result = message.params?.result ?? {};
  const value = result.value ?? {};
  if (value.err != null) return [];
  const signature = String(value.signature ?? "");
  const slot = Number(result.context?.slot ?? 0);
  const stack = [];
  const events = [];
  const invoke = /^Program (\S+) invoke \[(\d+)]$/;
  const finish = /^Program (\S+) (?:success|failed:.*)$/;
  for (const [logIndex, rawLine] of (value.logs ?? []).entries()) {
    const line = String(rawLine);
    const enter = line.match(invoke);
    if (enter) {
      const depth = Number(enter[2]);
      stack.splice(Math.max(0, depth - 1));
      stack.push(enter[1]);
      continue;
    }
    const leave = line.match(finish);
    if (leave) {
      const index = stack.lastIndexOf(leave[1]);
      if (index >= 0) stack.splice(index);
      continue;
    }
    if (!line.includes("Program data:") || stack.at(-1) !== PUMP_PROGRAM) continue;
    try {
      const payload = line.split("Program data:", 2)[1].trim();
      const bytes = bytesFromBase64(payload);
      const event = decodeCreateEvent(bytes) ?? decodeTradeEvent(bytes);
      if (event) {
        events.push({
          ...event,
          signature,
          slot,
          logIndex,
          receivedAtMs,
          receiveEpochNs: String(BigInt(receivedAtMs) * 1_000_000n),
        });
      }
    } catch {
      // Unknown or malformed program data is ignored fail-closed.
    }
  }
  return events;
}

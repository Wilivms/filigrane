/**
 * Smaller messages for the private connection, which carries a few kilobytes a second. A question to the chain is mostly zeros
 * and repeated addresses. contracts/src/tools/PackedCall.sol, which is never deployed, unpacks it inside the node: `eth_call`
 * can run a code that is not on the chain, and the answer is the same.
 */
import { bytesToHex, concat, hexToBytes, type Address, type Hex } from "viem";
import unpacker from "../../deployments/abi/PackedCall.json" with { type: "json" };

const LEAST = 4, MOST = 131, REACH = 65_535;
/** Repeated parts become "copy so many bytes from so far back". The format is written in PackedCall.sol. */
export function pack(data: Uint8Array): Uint8Array {
  const out: number[] = [], seen = new Map<number, number>();
  let kept = 0;
  const flush = (end: number) => { for (; kept < end; kept = Math.min(end, kept + 128)) { const part = data.subarray(kept, Math.min(end, kept + 128)); out.push(part.length - 1, ...part); } };
  for (let at = 0; at + LEAST <= data.length; ) {
    const word = (data[at]! << 24) | (data[at + 1]! << 16) | (data[at + 2]! << 8) | data[at + 3]!, from = seen.get(word);
    seen.set(word, at);
    if (from === undefined || at - from > REACH) { at++; continue; }
    let size = LEAST;
    while (size < MOST && at + size < data.length && data[from + size] === data[at + size]) size++;
    flush(at);
    out.push(size + 124, (at - from) >> 8, (at - from) & 255);
    at += size;
    kept = at;
  }
  flush(data.length);
  return new Uint8Array(out);
}

/** Nothing lives there. The node believes that it does, for one question. */
const TOOL = "0x00000000000000000000000000000000f1116a4e";
/** The parameters of the same `eth_call`, packed, or null if that would not make it smaller. */
export function packedCall(to: Address, data: Hex, block: unknown = "latest"): unknown[] | null {
  if (data.length < 5_000) return null;
  const packed = concat([to, bytesToHex(pack(hexToBytes(data)))]);
  return packed.length + unpacker.code.length < data.length ? [{ to: TOOL, data: packed }, block, { [TOOL]: { code: unpacker.code } }] : null;
}

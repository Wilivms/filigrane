import assert from "node:assert/strict";
import { test } from "node:test";
import { pack } from "../src/pack.ts";

/** The unpacker of PackedCall.sol, in plain words. The real one is tried in contracts/test/PackedCall.t.sol and by the site. */
function unpack(packed: Uint8Array) {
  const out: number[] = [];
  for (let at = 0; at < packed.length; ) {
    const token = packed[at++]!;
    if (token < 128) { out.push(...packed.subarray(at, at + token + 1)); at += token + 1; }
    else { const back = packed[at]! * 256 + packed[at + 1]!; at += 2; for (let i = 0; i < token - 124; i++) out.push(out[out.length - back]!); }
  }
  return new Uint8Array(out);
}
const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

test("whatever is packed comes back the same", () => {
  const r = random(7), same = (data: Uint8Array) => assert.deepEqual(unpack(pack(data)), data);
  for (const size of [0, 1, 3, 4, 5, 127, 128, 129, 131, 132, 5_000]) for (const kinds of [1, 2, 256]) same(Uint8Array.from({ length: size }, () => Math.floor(r() * kinds)));
  for (let n = 0; n < 200; n++) { const block = Uint8Array.from({ length: 1 + Math.floor(r() * 200) }, () => Math.floor(r() * 256)); same(Uint8Array.from({ length: Math.floor(r() * 4_000) }, (_, i) => (r() < 0.02 ? 0 : block[i % block.length]!))); }
  same(new Uint8Array(150_000));
});
test("zeros and repeated words take little room", () => {
  const word = Uint8Array.from({ length: 32 }, (_, i) => (i < 12 ? 0 : i)), many = Uint8Array.from({ length: 32 * 500 }, (_, i) => word[i % 32]!);
  assert.ok(pack(many).length < many.length / 30);
});

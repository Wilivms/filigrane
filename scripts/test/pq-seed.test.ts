/** The key of a post-quantum account must not follow from the ordinary key that carries its orders. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, keccak256, stringToHex, toHex, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { seedOf } from "../src/pq-seed.js";

const phrase = "test test test test test test test test test test test junk";

test("the ordinary key of a carrier does not give the seed of its account", () => {
  for (const index of [5_000, 5_001]) {
    const ordinary = toHex(mnemonicToAccount(phrase, { addressIndex: index }).getHdKey().privateKey!);
    // The way it was made at first: anyone with the key of the carrier could make it too.
    const before: Hex = keccak256(concat([ordinary, stringToHex("filigrane/ml-dsa-65")]));
    assert.notEqual(seedOf(phrase, index), before);
  }
});
test("each seat has its own seed, always the same", () => {
  assert.equal(seedOf(phrase, 5_000), seedOf(phrase, 5_000));
  assert.notEqual(seedOf(phrase, 5_000), seedOf(phrase, 5_001));
  assert.notEqual(seedOf(phrase, 5_000), seedOf(`${phrase} `, 5_000));
});

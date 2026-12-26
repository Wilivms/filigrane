/** The server and the recorded story: whatever the secret need, what is minted and wrapped in public is the same. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/chain.js";

process.env.TESTNET_MNEMONIC = "test test test test test test test test test test test junk"; // public, and nothing is signed here
const { client } = await import("../src/chain.js");
const { giveAsset, giveCash, ROUND_ASSET, ROUND_CASH } = await import("../src/supply.js");

const token = "0x00000000000000000000000000000000000000Aa";
client.readContract = (async () => token) as never; // no network here
async function sums(give: (actor: Actor) => Promise<void>) {
  const calls: string[] = [];
  await give({ address: token, name: "lender", send: async (_to: string, _abi: unknown, name: string, args: unknown[]) => (calls.push(`${name} ${args.at(-1)}`), { transactionHash: "0x" }) } as unknown as Actor);
  return calls;
}

test("the dollars wrapped do not depend on the loan", async () => {
  const calls = await sums((a) => giveCash(a, 48_408_402_965n));
  assert.deepEqual(calls.at(-1)?.split(" ")[1], String(ROUND_CASH));
  for (const need of [1n, 1_000_000n, ROUND_CASH - 1n]) assert.deepEqual(await sums((a) => giveCash(a, need)), calls);
});
test("the collateral minted does not depend on the deposit", async () => {
  for (const need of [1n, 4n * 10n ** 8n, ROUND_ASSET - 1n]) assert.deepEqual(await sums((a) => giveAsset(a, token, need)), [`mint ${ROUND_ASSET}`]);
});
test("a need as large as the round sum stops before anything is sent, instead of being shown", async () => {
  for (const need of [ROUND_CASH, ROUND_CASH + 1n]) await assert.rejects(sums((a) => giveCash(a, need)), /not less than one million/);
  await assert.rejects(sums((a) => giveAsset(a, token, ROUND_ASSET)), /round sum/);
});

/** Run with `npm test`. The first error is the one of anvil under load, on 31 December 2026: it stopped the Play page. The others are those of geth. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { patient } from "../src/late.ts";

const node = (...says: (string | null)[]) => { let n = 0; return { ask: async () => { const message = says[n++]; return new Response(JSON.stringify(message ? { id: 1, error: { code: -32000, message } } : { id: 1, result: "0x1" })); }, asked: () => n }; };
const question = '{"id":1,"method":"eth_call"}';

test("a node that is a block late is asked again", async () => {
  const late = node("BlockOutOfRangeError: block height is 138 but requested was 137", "header not found", "missing trie node 6a1f", null);
  assert.match(await (await patient(late.ask, question, 6, 1)).text(), /result/);
  assert.equal(late.asked(), 4);
});
test("a refusal is an answer", async () => {
  const refused = node("execution reverted", null);
  assert.match(await (await patient(refused.ask, question, 6, 1)).text(), /reverted/);
  assert.equal(refused.asked(), 1);
});
test("a transaction is never sent again from here, even next to a question", async () => {
  const sent = node("header not found", null);
  await patient(sent.ask, '[{"method":"eth_call"},{"method":"eth_sendRawTransaction"}]', 6, 1);
  assert.equal(sent.asked(), 1);
});
test("a node that stays late is not asked for ever", async () => {
  const dead = node(...Array(20).fill("header not found"));
  assert.match(await (await patient(dead.ask, question, 3, 1)).text(), /header not found/);
  assert.equal(dead.asked(), 3);
});

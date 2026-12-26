/** Run with `npm test`. "txpool is full" is the answer of the public node seen on chain 97 on 26 December 2026. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { toBoth } from "../src/send.ts";

const node = (answer: string | Error) => { const asked: string[] = []; return { asked, request: async ({ method }: { method: string }) => { asked.push(method); if (answer instanceof Error) throw answer; return answer; } }; };
const full = new Error("txpool is full"), send = { method: "eth_sendRawTransaction", params: ["0x02"] };

test("a full node does not stop a transaction that the other one takes", async () => {
  assert.equal(await toBoth(node(full), node("0xhash")).request(send), "0xhash");
  assert.equal(await toBoth(node("0xhash"), node(full)).request(send), "0xhash");
});
test("if both refuse, the reason of the first one is given", async () => {
  await assert.rejects(toBoth(node(full), node(new Error("other"))).request(send), /txpool is full/);
});
test("only a signed transaction goes to both", async () => {
  const main = node("1"), spare = node("2");
  assert.equal(await toBoth(main, spare).request({ method: "eth_call" }), "1");
  assert.deepEqual(spare.asked, []);
});

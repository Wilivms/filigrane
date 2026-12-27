/** Run with `npm test`. "txpool is full" is the answer of the public node seen on chain 97 on 26 December 2026. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { insist, toBoth } from "../src/send.ts";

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

/** On 27 December 2026 a public node answered with the hash of a transaction that never reached a block. The page waited three minutes for nothing. */
test("a transaction that a node accepts and loses is sent again until it is mined", async () => {
  let given = 0, mined: (() => void) | undefined;
  const loses = { request: async () => { if (++given === 3) mined?.(); return "0xhash"; } }, down = node(new Error("down"));
  const nodes = toBoth(loses, down);
  assert.equal(await nodes.request(send), "0xhash");
  const receipt = new Promise<string>((r) => (mined = () => r("in a block")));
  assert.equal(await insist(receipt, () => nodes.again("0xhash"), 5), "in a block");
  assert.equal(given, 3);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(given, 3, "nothing is sent once it is mined");
});
test("only the same signed transaction is sent again, never a new one", async () => {
  const asked: unknown[] = [], main = { request: async (q: { method: string; params?: unknown }) => { asked.push(q); return "0xhash"; } }, nodes = toBoth(main, node(full));
  await nodes.request(send);
  await nodes.again("0xhash");
  assert.deepEqual(asked, [send, send]);
  await nodes.again("0xother"); // sent by a wallet: it insists by itself
  assert.equal(asked.length, 2);
});
test("a transaction made elsewhere can be given to the nodes too", async () => {
  const main = node("0xgift"), nodes = toBoth(main, node(full));
  nodes.remember("0xgift", "0x02");
  await nodes.again("0xgift");
  assert.deepEqual(main.asked, ["eth_sendRawTransaction"]);
});
test("a wait that fails still fails, and a node that refuses changes nothing", async () => {
  await assert.rejects(insist(new Promise((_, no) => setTimeout(() => no(new Error("too late")), 20)), () => Promise.reject(full), 5), /too late/);
});

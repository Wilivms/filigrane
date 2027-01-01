/** Run with `npm test`. The answers of eth_sendRawTransactionSync are the ones of the two nodes of chain 97 on 1 January 2027, to real transactions. "txpool is full" is the answer of the public node seen on chain 97 on 26 December 2026. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256 } from "viem";
import { insist, toBoth } from "../src/send.ts";

const RAW = "0x02", HASH = keccak256(RAW), OTHER = "0xother", send = { method: "eth_sendRawTransaction", params: [RAW] };
const refusal = (message: string, code = -32000) => Object.assign(new Error(message), { code }), full = refusal("txpool is full");
const receipt = { transactionHash: HASH, status: "0x1", blockHash: "0xb", blockNumber: "0x10" };
const LOW = refusal("nonce too low: next nonce 65, tx nonce 64"), ADDED = refusal(`Transaction ${HASH} was added to the mempool but wasn't confirmed within 4s.`, 4), LOST = new Error("the network is down");
type Q = { method: string; params?: any };
/** A node: what it answers to a transaction that waits for its block, and to a question about one. */
const node = (sync: unknown, known: unknown = null, plain: unknown = sync instanceof Error ? sync : HASH) => {
  const asked: string[] = [], tell = (x: unknown) => { if (x instanceof Error) throw x; return x; };
  return { asked, request: async (q: Q) => { asked.push(q.method); return tell(q.method === "eth_sendRawTransactionSync" ? sync : q.method === "eth_sendRawTransaction" ? plain : q.method === "eth_getTransactionReceipt" ? known : "1"); } };
};

test("a full node does not stop a transaction that the other one takes, and the receipt comes with the answer", async () => {
  const nodes = toBoth(node(full), node(receipt));
  assert.equal(await nodes.request(send), HASH);
  assert.deepEqual(await nodes.receipt(HASH), receipt);
  const other = toBoth(node(receipt), node(full));
  assert.equal(await other.request(send), HASH);
  assert.equal(await other.receipt(HASH), undefined, "only the second node sends receipts");
});
test("the yes of the first node does not wait for the receipt of the second, which still comes", async () => {
  let arrive!: (x: unknown) => void;
  const nodes = toBoth(node(receipt), { request: () => new Promise((r) => (arrive = r)) });
  assert.equal(await nodes.request(send), HASH);
  const coming = nodes.receipt(HASH);
  arrive(receipt);
  assert.deepEqual(await coming, receipt);
});
test("if both refuse, the reason of the first one is given, and nothing is kept to be sent again", async () => {
  const main = node(full), nodes = toBoth(main, node(refusal("other")));
  await assert.rejects(nodes.request(send), /txpool is full/);
  const before = main.asked.length;
  await nodes.again(HASH);
  assert.equal(main.asked.length, before);
});
test("only a signed transaction goes to both", async () => {
  const main = node(receipt), spare = node(receipt);
  assert.equal(await toBoth(main, spare).request({ method: "eth_call" }), "1");
  assert.deepEqual(spare.asked, []);
});
test("a transaction that waits for its block is sent, without a receipt yet", async () => {
  const nodes = toBoth(node(ADDED), node(full));
  assert.equal(await nodes.request(send), HASH);
  assert.equal(await nodes.receipt(HASH), undefined);
  assert.equal(await toBoth(node(refusal("already known")), node(full)).request(send), HASH);
});
test("a transaction with a heavy receipt is given to both without asking for it, unless it has to be sent again", async () => {
  const spare = node(receipt), nodes = toBoth(node(receipt), spare, (raw) => raw === RAW);
  assert.equal(await nodes.request(send), HASH);
  assert.deepEqual([spare.asked, await nodes.receipt(HASH)], [["eth_sendRawTransaction"], undefined]);
  await nodes.again(HASH);
  assert.deepEqual(await nodes.receipt(HASH), receipt);
});
test("a node without the method gets the transaction as before", async () => {
  const main = node(refusal("the method eth_sendRawTransactionSync does not exist/is not available", -32601), null, HASH), nodes = toBoth(node(full), main);
  assert.equal(await nodes.request(send), HASH);
  await nodes.again(HASH);
  assert.deepEqual(main.asked, ["eth_sendRawTransactionSync", "eth_sendRawTransaction", "eth_sendRawTransaction"]);
});

/** The page signs a new transaction when its number was taken. It did so also when the number was taken by the same transaction, whose answer was lost: a loan could be made twice. */
test("a transaction that was mined while its answer was lost is not called refused", async () => {
  const nodes = toBoth(node(LOW, receipt), node(LOST));
  assert.equal(await nodes.request(send), HASH);
  assert.deepEqual(await nodes.receipt(HASH), receipt);
  assert.equal(await toBoth(node(LOW, null), node(LOW, receipt)).request(send), HASH, "the first node may be late");
});
test("a number taken by another transaction is a refusal", async () => {
  await assert.rejects(toBoth(node(LOW), node(LOW)).request(send), /nonce too low/);
});
test("when no node answers, the transaction may have left: it is followed, not made again", async () => {
  const main = node(LOST), nodes = toBoth(main, node(LOST));
  assert.equal(await nodes.request(send), HASH);
  const before = main.asked.length;
  await nodes.again(HASH).catch(() => {});
  assert.ok(main.asked.length > before);
});
test("without a private connection nothing left, and it says so at once", async () => {
  const closed = new Error("HTTP request failed. Details: The private connection is not available. Nothing was sent.");
  await assert.rejects(toBoth(node(closed), node(closed)).request(send), /Nothing was sent/);
});

/** On 27 December 2026 a public node answered with the hash of a transaction that never reached a block. The page waited three minutes for nothing. */
test("a transaction that a node accepts and loses is sent again until it is mined", async () => {
  let given = 0, done: (() => void) | undefined;
  const loses = { request: async () => { if (++given === 3) done?.(); throw ADDED; } }, nodes = toBoth(loses, node(full));
  assert.equal(await nodes.request(send), HASH);
  const block = new Promise<string>((r) => (done = () => r("in a block")));
  assert.equal(await insist(block, () => nodes.again(HASH), 5), "in a block");
  assert.equal(given, 3);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(given, 3, "nothing is sent once it is mined");
});
test("only the same signed transaction is sent again, never a new one", async () => {
  const given: unknown[] = [], main = { request: async (q: Q) => { given.push(q.params[0]); return receipt; } }, nodes = toBoth(main, node(full));
  await nodes.request(send);
  await nodes.again(HASH);
  assert.deepEqual(given, [RAW, RAW]);
  await nodes.again(OTHER); // sent by a wallet: it insists by itself
  assert.equal(given.length, 2);
});
test("a transaction made elsewhere can be given to the nodes too, and brings its receipt", async () => {
  const nodes = toBoth(node(full), node(receipt));
  nodes.remember(HASH, RAW);
  await nodes.again(HASH);
  assert.deepEqual(await nodes.receipt(HASH), receipt);
  nodes.forget(HASH);
  assert.equal(await nodes.receipt(HASH), undefined);
});
test("a wait that fails still fails, and a node that refuses changes nothing", async () => {
  await assert.rejects(insist(new Promise((_, no) => setTimeout(() => no(new Error("too late")), 20)), () => Promise.reject(full), 5), /too late/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { gather, WHILE, type Question } from "../src/gather.ts";

const NODE = new URL("https://node.example/"), ELSE = new URL("https://other.example/");
const call = (to: string, id = 1, data = "0x01") => JSON.stringify({ jsonrpc: "2.0", id, method: "eth_call", params: [{ to, data }, "latest"] });
function world(answer: (q: Question) => object = (q) => ({ result: `about ${q.params?.[0]?.to}` }), steady: "for good" | "for a while" | false = false) {
  const sent: any[] = [], clock = { t: 0 };
  const ask = async (_: string, body: string) => { const q = JSON.parse(body); sent.push(q); const one = (x: Question) => ({ jsonrpc: "2.0", id: x.id, ...answer(x) }); return new Response(JSON.stringify(Array.isArray(q) ? q.map(one).reverse() : one(q))); };
  return { sent, clock, door: gather(ask, { hosts: ["node.example"], steady: () => steady }, () => clock.t) };
}
const read = async (r: Promise<Response> | null) => (await r!).json();

test("questions that leave together travel in one request, and each gets its own answer under its own number", async () => {
  const { sent, door } = world(), got = await Promise.all(["a", "b", "c"].map((to, i) => read(door(NODE, call(to, 70 + i)))));
  assert.equal(sent.length, 1);
  assert.deepEqual(got.map((g) => [g.id, g.result]), [[70, "about a"], [71, "about b"], [72, "about c"]]);
});
test("one question alone leaves as it is", async () => {
  const { sent, door } = world();
  assert.equal((await read(door(NODE, call("a", 9)))).result, "about a");
  assert.equal(Array.isArray(sent[0]), false);
});
test("two equal questions on their way are asked once, and asked again later", async () => {
  const { sent, door } = world(), two = await Promise.all([read(door(NODE, call("a", 1))), read(door(NODE, call("A", 2)))]);
  assert.deepEqual(two.map((g) => g.id), [1, 2]);
  assert.equal(sent.length, 1);
  await read(door(NODE, call("a")));
  assert.equal(sent.length, 2, "a right or a balance can change");
});
test("what does not change is remembered, for good or for ten minutes", async () => {
  for (const [kind, later] of [["for good", 1], ["for a while", 2]] as const) {
    const { sent, door, clock } = world(undefined, kind);
    await read(door(NODE, call("a")));
    clock.t = WHILE - 1; await read(door(NODE, call("a")));
    assert.equal(sent.length, 1);
    clock.t = WHILE + 1; await read(door(NODE, call("a")));
    assert.equal(sent.length, later);
  }
});
test("an error belongs to its question, and is not remembered", async () => {
  const { sent, door } = world((q) => (q.params![0].to === "bad" ? { error: { code: 3, message: "execution reverted" } } : { result: "0x1" }), "for good");
  const [good, bad] = await Promise.all([read(door(NODE, call("a"))), read(door(NODE, call("bad")))]);
  assert.equal(good.result, "0x1");
  assert.equal(bad.error.message, "execution reverted");
  await read(door(NODE, call("bad")));
  assert.equal(sent.length, 2);
});
test("when the node or the network fails, each question fails, and can be asked again", async () => {
  let down = true;
  const door = gather(async () => { if (down) throw new Error("the network is down"); return new Response('{"id":0,"result":"0x1"}'); }, { hosts: ["node.example"], steady: () => "for good" });
  await Promise.all(["a", "b"].map((to) => assert.rejects(door(NODE, call(to))!, /down/)));
  down = false;
  assert.equal((await read(door(NODE, call("a")))).result, "0x1");
  const busy = gather(async () => new Response("slow down", { status: 429 }), { hosts: ["node.example"], steady: () => "for good" });
  for (const r of await Promise.all(["a", "b"].map((to) => busy(NODE, call(to))!))) { assert.equal(r.status, 429); assert.equal(await r.text(), "slow down"); }
});
test("a list, or a question written as bytes, is answered in its own form", async () => {
  const { sent, door } = world(undefined, "for good"), list = `[${call("a", 4)},${call("b", 5)}]`;
  const [two, one] = await Promise.all([read(door(NODE, list)), read(door(NODE, new TextEncoder().encode(call("a", 6))))]);
  assert.deepEqual([two.map((g: any) => [g.id, g.result]), one.id, one.result], [[[4, "about a"], [5, "about b"]], 6, "about a"]);
  assert.deepEqual(sent[0].map((q: any) => q.params[0].to), ["a", "b"]);
  await read(door(NODE, list));
  assert.equal(sent.length, 1);
});
test("what is known in a list is not asked again, and the rest leaves as it came", async () => {
  const { sent, door } = world((q) => ({ result: q.method }), "for good"), chain = '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}', block = '{"jsonrpc":"2.0","id":2,"method":"eth_getBlockByNumber","params":["latest",false]}';
  await read(door(NODE, chain));
  assert.deepEqual((await read(door(NODE, `[${chain},${block}]`))).map((r: any) => [r.id, r.result]), [[1, "eth_chainId"], [2, "eth_getBlockByNumber"]]);
  assert.deepEqual(sent.slice(1), [[JSON.parse(block)]]);
});
test("transactions, other servers and pretended codes pass by", () => {
  const { door } = world(), q = (method: string, params: unknown[]) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  assert.equal(door(ELSE, call("a")), null);
  for (const body of [q("eth_sendRawTransaction", ["0x02"]), q("eth_sendRawTransactionSync", ["0x02", 4000]), q("eth_getTransactionReceipt", ["0x02"]), q("eth_call", [{}, "latest", { x: { code: "0x" } }]), `[${q("eth_getBlockByNumber", ["latest", false])}]`, "[]", "not json", undefined]) assert.equal(door(NODE, body), null);
});

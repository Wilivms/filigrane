/** A guardian that starts again must not say when it stopped: a node would link the two runs by the block where the questions resume. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { fair, Watcher, type Memory } from "../src/guardian/beat.js";
import { place } from "../src/guardian/place.js";
import { settingsFrom } from "../src/guardian/rules.js";

const vault = `0x${"11".repeat(20)}` as const, account = `0x${"22".repeat(20)}` as const;
const keys = { reader: privateKeyToAccount(`0x${"01".repeat(32)}`), guard: privateKeyToAccount(`0x${"02".repeat(32)}`) };

/** The bodies that leave during the first look, when the chain is at `head`. */
async function asked(head: number, memory?: Partial<Memory>): Promise<string[]> {
  const native = globalThis.fetch, out: string[] = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => { out.push(String(init.body)); const calls = JSON.parse(String(init.body)) as { id: number; method: string }[]; return new Response(JSON.stringify(calls.map(({ id, method }) => ({ jsonrpc: "2.0", id, ...(method === "eth_blockNumber" ? { result: `0x${head.toString(16)}` } : { error: { code: 1, message: "stop here" } }) })))); }) as typeof fetch;
  try {
    const watcher = new Watcher(settingsFrom({ vault, account }), keys, await place(97, "http://node.example", 300));
    if (memory) watcher.memory = { vault, knownFrom: 1, lastBlock: 0, checks: [], ...memory };
    await watcher.look().catch(() => {});
  } finally { globalThis.fetch = native; }
  return out;
}

test("the first questions are the same, whatever the guardian remembers", async () => {
  const head = 151_762_345, fresh = await asked(head);
  assert.equal(fresh.length, 2);
  for (const lastBlock of [head - 20, head - 700, head - 5_000, head - 50_000]) assert.deepEqual(await asked(head, { lastBlock }), fresh, `stopped ${head - lastBlock} blocks ago`);
});

test("the range fits in what a public node serves, wherever the chain is", async () => {
  for (const head of [151_762_000, 151_762_499, 151_762_500, 5_000, 0]) {
    const [, body] = await asked(head), [{ fromBlock }] = JSON.parse(body!).find((c: { method: string }) => c.method === "eth_getLogs").params, from = Number(fromBlock);
    assert.ok(from >= 0 && head - from <= 9_000 && (from === 0 || head - from >= 8_000), `${head} asks from ${from}`);
  }
});

test("an order is never offered at a price that most validators refuse", async () => {
  const { lowest } = await place(97, "http://node.example", 300);
  assert.equal(fair(60_000_000n, lowest), 100_000_000n);
  assert.equal(fair(3_000_000_000n, lowest), 3_000_000_000n);
  assert.equal(fair(900_000_000_000n, lowest), 5_000_000_000n, "a node that lies cannot empty the account of the guardian in one order");
  assert.equal(fair(900_000_000_000n, 0n), 900_000_000_000n, "a local node has its own prices");
});

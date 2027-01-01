/** The race for a tunnel, with false tunnels and a false clock. test/cut.mjs and test/blocked.mjs do it with the real network. */
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { LIMIT, Tunnels, type State, type Tunnel } from "../src/tunnels.ts";

type Plan = { after?: number; refuses?: boolean } | null; // null: a dead exit, which never says anything
let said: [State, string][], closed: number[], ends: (() => void)[], n: number;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const pass = async (ms: number) => { for (let t = 0; t < ms; t += 250) { mock.timers.tick(250); await settle(); } };
const world = (...plans: Plan[]) => new Tunnels(() => {
  const id = n++, plan = plans[id] === undefined ? plans.at(-1)! : plans[id]!;
  return new Promise<Tunnel>((yes, no) => { if (plan) setTimeout(() => (plan.refuses ? no(new Error("refused")) : yes({ fetch: (() => id) as never, close: () => void closed.push(id), over: new Promise<void>((r) => (ends[id] = r)) })), plan.after ?? 0); });
}, (state, why) => said.push([state, why]));
const idOf = (t: Tunnel) => (t.fetch as never as () => number)();
beforeEach(() => { mock.timers.reset(); mock.timers.enable({ apis: ["setTimeout"] }); said = []; closed = []; ends = []; n = 0; });

test("the first tunnel that brings an answer wins, and a later one is closed", async () => {
  const t = world({ after: 12_000 }, { after: 5_000 }, null), got = t.get(), same = t.get();
  await pass(7_250);
  assert.equal(idOf(await got), 1); assert.equal(idOf(await same), 1);
  assert.deepEqual(said.map(([s]) => s), ["connecting", "ready"]);
  await pass(10_000);
  assert.deepEqual(closed, [0]);
  assert.equal(n, 3, "no more tries after that");
});
test("two dead exits cost some seconds, not the page", async () => {
  const t = world(null, null, { after: 9_000 }), got = t.get();
  await pass(21_500);
  assert.equal(idOf(await got), 2);
  assert.ok(!said.some(([s]) => s === "failed"));
});
test("a network that never answers is said after 35 seconds, what waits fails, and a tunnel that comes later is taken", async () => {
  const t = world(null, null, null, { after: 1_000 }), got = t.get().then(() => "sent", (e) => e.message);
  await pass(LIMIT - 250); assert.ok(!said.some(([s]) => s === "failed"));
  await pass(500);
  assert.equal(await got, "The private connection is not available. Nothing was sent.");
  assert.equal(said.at(-1)![0], "failed");
  assert.equal(await t.get().then(() => "sent", () => "refused at once"), "refused at once");
});
test("a network that refuses is said in seconds, and comes back by itself", async () => {
  const no = { refuses: true }, t = world(no, no, no, no, { after: 1_000 }), got = t.get().catch(() => "none");
  await pass(3_000);
  assert.equal(await got, "none"); assert.deepEqual(said.at(-1), ["failed", "refused"]);
  await pass(22_000);
  assert.equal(said.at(-1)![0], "ready"); assert.equal(idOf(await t.get()), 4);
});
test("when the tunnel in use ends, requests wait for the next one", async () => {
  const t = world({ after: 100 }); t.get(); await pass(500);
  ends[0]!(); await settle();
  assert.deepEqual(said.at(-1), ["connecting", "stopped"]); assert.deepEqual(closed, [0]);
  const got = t.get(); await pass(500);
  assert.equal(idOf(await got), 1);
});
test("another account gets another tunnel, and the race of the first one cannot win any more", async () => {
  const t = world({ after: 2_000 }, { after: 5_000 }, { after: 5_000 }); const early = t.get(); await pass(1_000);
  t.leave(); await pass(6_000);
  assert.notEqual(idOf(await t.get()), 0); assert.equal(idOf(await early), idOf(await t.get()), "what waited goes through the new one");
  assert.ok(closed.includes(0));
  const old = await t.get(); t.leave(); t.leave(old, "stopped"); await pass(6_000);
  assert.notEqual(idOf(await t.get()), idOf(old));
});
test("after a failure, a new account waits for its own race", async () => {
  const t = world(null, null, null, null, { after: 1_000 }); void t.get().catch(() => {}); await pass(LIMIT + 500);
  assert.equal(said.at(-1)![0], "failed");
  n = 4; t.leave(); const got = t.get(); await pass(2_000);
  assert.equal(idOf(await got), 4);
});

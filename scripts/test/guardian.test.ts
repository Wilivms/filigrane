/** What the guardian decides, and that nothing leaves it except through Nym. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decide, DEFAULTS, Patience, Power, settingsFrom, State, usable, type Settings, type View } from "../src/guardian/rules.js";
import { afterExit, install, LEAK, nodeIsRecentEnough } from "../src/guardian/nym.js";

const vault = `0x${"11".repeat(20)}` as const, account = `0x${"22".repeat(20)}` as const, T = 1_800_000_000, H = 3_600, DAY = 24 * H;
const settings = (more: Partial<Settings> = {}) => settingsFrom({ vault, account, trial: false, ...more });
const view = (more: Partial<View> = {}): View => ({
  now: T, state: State.Open, grace: DAY, alarmWindow: 2 * DAY, admitted: true, claims: { 0: 1_000, 1: 0, 2: 0 }, due: { 0: T + 30 * DAY, 2: 0 }, overdueFrom: { 0: T + 31 * DAY, 2: 0 },
  refusedAt: 0, kept: [T - 60, T - 25 * H, 0, 0], answers: [{ at: T - 25 * H, covered: true }, { at: T - 60, covered: true }], knownFrom: T - 3 * DAY,
  paid: {}, owed: {}, collected: {}, guard: { until: T + DAY, powers: 7 }, ...more,
});
const short = (...at: number[]) => at.map((ago) => ({ at: T - ago, covered: false }));

test("nothing to do while the loan is covered and the last check is recent", () => {
  assert.deepEqual(decide(view(), settings()), { action: null, notes: [] });
});

test("it asks for the verdict only if the contract can accept it", () => {
  const s = settings(), ask = (more: Partial<View>) => decide(view(more), s).action;
  const bad = { answers: short(25 * H, 60) };
  assert.equal((ask(bad) as { power: number }).power, Power.ConfirmShortfall);
  assert.equal(ask({ ...bad, answers: [...short(25 * H), { at: T - 5 * H, covered: true }, ...short(60)] }), null, "covered once since then: the verdict would be refused");
  assert.equal(ask({ ...bad, answers: [...short(25 * H), { at: T - 5 * H, covered: null }, ...short(60)] }), null, "one check is not read");
  assert.equal(ask({ ...bad, knownFrom: T - 2 * H }), null, "some checks may have been missed");
  assert.equal(ask({ answers: short(3 * H, 60), kept: [T - 60, T - 3 * H, 0, 0] }), null, "no answer is a grace period old");
  assert.equal(ask({ ...bad, refusedAt: T - H }), null, "a refusal makes this lender wait");
  assert.equal(ask({ ...bad, admitted: false }), null);
  assert.equal(ask({ ...bad, claims: { 0: 0, 1: 0, 2: 0 } }), null, "it lent nothing");
});

test("the answer that counts is the most recent one that is old enough, as in the contract", () => {
  const at = (...kept: number[]) => usable({ now: T, grace: DAY, alarmWindow: 2 * DAY, kept });
  assert.equal(at(T - 60, T - DAY, T - 2 * DAY, 0), T - DAY);
  assert.equal(at(T - 60, T - 4 * DAY, 0, 0), null, "too old");
  assert.equal(at(0, 0, 0, 0), null);
});

test("a late loan: the verdict when the grace period is over, by rank", () => {
  const late = (more: Partial<View>, s = settings()) => decide(view({ due: { 0: T - 2 * DAY, 2: 0 }, overdueFrom: { 0: T - DAY, 2: 0 }, ...more }), s).action;
  assert.deepEqual({ ...late({}), why: "" }, { kind: "guard", power: Power.ConfirmOverdue, rank: 0, why: "" });
  assert.equal(late({ overdueFrom: { 0: T + H, 2: 0 } }), null);
  assert.equal(late({}, settings({ overdue: { act: true, minimumLoan: 0, extraHours: 48 } })), null, "the lender wants to wait longer");
  assert.equal(late({}, settings({ overdue: { act: true, minimumLoan: 5_000, extraHours: 0 } })), null, "under the threshold");
  assert.equal(late({}, settings({ overdue: { act: false, minimumLoan: 0, extraHours: 0 } })), null, "turned off");
});

test("after the sale, it collects each rank once", () => {
  const sold = { state: State.Settled, paid: { 0: 900, 1: 0, 2: 0 }, owed: { 0: 1_000, 1: 0, 2: 0 } };
  assert.equal((decide(view(sold), settings()).action as { power: number }).power, Power.Collect);
  assert.equal(decide(view({ ...sold, collected: { 0: true } }), settings()).action, null);
  assert.equal(decide(view(sold), settings({ collect: { act: true, minimum: 901 } })).action, null);
});

test("without the right of the guard key it says why, and does nothing", () => {
  const bad = { answers: short(25 * H, 60) };
  for (const guard of [null, { until: T - 1, powers: 7 }, { until: T + DAY, powers: 6 }]) {
    const { action, notes } = decide(view({ ...bad, guard }), settings({ checkEveryMinutes: 0 }));
    assert.equal(action, null);
    assert.match(notes.join(" "), /It would act now/);
  }
});

test("a check is asked on its age, never because of what the last one said", () => {
  const old = (covered: boolean) => decide(view({ answers: [{ at: T - 2 * H, covered }], kept: [T - 2 * H, 0, 0, 0] }), settings()).action?.kind;
  const recent = (covered: boolean) => decide(view({ answers: [{ at: T - 60, covered }], kept: [T - 60, 0, 0, 0] }), settings()).action;
  assert.equal(old(true), "check");
  assert.equal(old(false), "check");
  assert.equal(recent(true), null);
  assert.equal(recent(false), null);
});

test("one beat is not enough: the same decision must come back", () => {
  const p = new Patience(), a = { kind: "guard", power: 0, rank: 0, why: "a" } as const;
  assert.equal(p.ready(a, 2), false);
  assert.equal(p.ready(null, 2), false);
  assert.equal(p.ready(a, 2), false);
  assert.equal(p.ready({ ...a, why: "the text can change" }, 2), true);
});

test("the settings start in trial mode, and a wrong one stops the program", () => {
  assert.equal(settingsFrom({ vault, account }).trial, true);
  assert.equal(DEFAULTS.trial, true);
  for (const bad of [{ every: 5 }, { every: 7_200 }, { vault: "0x12" }, { trial: "no" }, { beatsInARow: 0 }, { evry: 300 }, { collect: { act: true, minimum: -1 } }]) assert.throws(() => settingsFrom({ vault, account, ...(bad as object) }));
});

test("versions of Node that can miss a connection are refused", () => {
  assert.deepEqual(["20.19.0", "22.16.0", "22.17.0", "23.11.0", "24.1.0", "24.2.0", "25.0.0"].map(nodeIsRecentEnough), [false, false, true, false, false, true, true]);
});

test("a crash of the tunnel starts another one, and only a leak stops the guardian for good", () => {
  assert.equal(afterExit(1), "again", "Nym's library once stopped the process with an error of its own: url parse");
  assert.equal(afterExit(4), "again");
  assert.equal(afterExit(null), "again", "stopped by the system");
  assert.equal(afterExit(LEAK), "stop");
  assert.equal(afterExit(0), "stop");
});

test("the list of Nym's nodes is read directly, everything else goes through the tunnel", async () => {
  // Nym's library refreshes that list every five minutes with the fetch of the program. Sent into its own tunnel, it stopped it.
  const before = globalThis.fetch, seen: string[] = [], as = (route: string) => (async (u: RequestInfo | URL) => { seen.push(`${route} ${u instanceof Request ? u.url : u}`); return new Response("{}"); }) as typeof fetch;
  globalThis.fetch = as("direct");
  try {
    install(as("nym"));
    await fetch(new Request("https://validator.nymtech.net/api/v1/nodes"));
    await fetch("https://bsc-testnet-rpc.publicnode.com/", { method: "POST", body: "x" });
    await fetch("https://validator.nymtech.net.example.com/");
  } finally { globalThis.fetch = before; }
  assert.deepEqual(seen, ["direct https://validator.nymtech.net/api/v1/nodes", "nym https://bsc-testnet-rpc.publicnode.com/", "nym https://validator.nymtech.net.example.com/"]);
});

/** Runs `code` in a new process that watches its connections. The address belongs to nobody, and nothing answers there. */
function leak(code: string, block = true) {
  const nym = fileURLToPath(new URL("../src/guardian/nym.ts", import.meta.url));
  const text = `const { watchSockets } = await import(${JSON.stringify(nym)}); watchSockets((what) => { console.log("caught " + what); process.exit(3); }, undefined, ${block}); ${code}; setTimeout(() => process.exit(0), 1500);`;
  const { stdout, status } = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", text], { encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, ESBUILD_WORKER_THREADS: "0" } });
  return { said: stdout.trim(), status };
}
test("a connection that goes around Nym stops the program", () => {
  const ways: [string, string, string][] = [
    ["fetch", `fetch("https://203.0.113.9/").catch(() => {})`, "caught 203.0.113.9:443"],
    ["https", `(await import("node:https")).get("https://203.0.113.9/").on("error", () => {})`, "caught 203.0.113.9:443"],
    ["net", `(await import("node:net")).connect(8443, "203.0.113.9").on("error", () => {})`, "caught 203.0.113.9:8443"],
    ["tls", `(await import("node:tls")).connect({ host: "203.0.113.9", port: 443 }).on("error", () => {})`, "caught 203.0.113.9:443"],
    ["WebSocket", `new WebSocket("wss://203.0.113.9/")`, "caught 203.0.113.9:443"],
    ["a worker", `const { Worker } = await import("node:worker_threads"); new Worker("0", { eval: true })`, "caught something in a worker, which cannot be watched"],
  ];
  for (const [way, code, said] of ways) assert.deepEqual(leak(code), { said, status: 3 }, way);
  assert.deepEqual(leak(`(await import("node:net")).connect(8443, "203.0.113.9").on("error", () => {})`, false), { said: "caught 203.0.113.9:8443", status: 3 }, "the announcement of Node alone catches it too");
  assert.deepEqual(leak(`(await import("node:net")).connect(9001, "203.0.113.9").on("error", () => {})`), { said: "", status: 0 }, "a gateway of Nym");
});

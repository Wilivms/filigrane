/**
 * The program that runs on the server. It cranks every vault, keeps the demo alive (see demo.ts), and answers
 * three addresses:
 *   /         200 while the program works
 *   /wake     called by the site when somebody visits it: votes and rounds of the sale open only then (see wake.ts)
 *   /status   200 if a visitor finds everything and the money lasts a day, 503 otherwise, with the reasons.
 *             A demo that sleeps is fine, as long as a vote and a sale can open
 *
 *   npm run keep
 *
 * If it stops at any point, starting it again is enough. docs/OPERATIONS.md explains how to run it.
 *
 * Who is served first when money is short: the demo, then the vaults of visitors and their test gas.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { formatEther, parseEther, type Address } from "viem";
import { Budget, visitorLimits } from "./budget.js";
import { chainId, client, count, network, sleep, spent } from "./chain.js";
import { allVaults, crankActor, crankAll, log } from "./crank.js";
import { auctioneer, Demo, demoCrank, operator, type Check } from "./demo.js";
import { path } from "./paths.js";
import { giveGas } from "./supply.js";
import { sinceMidnight, Sleep } from "./wake.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Kept for 24 hours of demo. Visitors only get what is above. */
const DEMO_COST = parseEther("0.034");
/** Once the demo has spent this since midnight UTC, no new vote or round opens. Its loans and offers are still renewed. */
const DEMO_LIMIT = parseEther(process.env.DEMO_LIMIT ?? "0.02");
/** Votes cost more than the sale. Under this balance they stop, so that the rest of the demo lives on. */
const VOTES_FLOOR = parseEther(process.env.VOTES_FLOOR ?? "0.004");
/** Something missing for less than this is normal: a proof on its way, a loan being renewed. */
const TOLERATED = 10 * MINUTE;
/** With no successful crank pass for this long, the program exits and the host starts it again. */
const STUCK = 15 * MINUTE;

/** Vaults of visitors. */
const limits = () => visitorLimits(balance, DEMO_COST, budget.spent, tap.given);
const budget: Budget = new Budget(limits, 3, () => balance > DEMO_COST);

/** The account that gives test gas to passkey accounts (app/api/gas.js). Its key is on the site's host, not here. */
const TAP: Address = "0xCA08454bF445905FDbf5e8F28cca20f8F420dDaC";
const TAP_LEVEL = parseEther("0.044"); // 20 stories of the Play page, one gift each
/** Under this, app/api/gas.js refuses to give. */
const TAP_EMPTY = parseEther("0.0022");

const started = Date.now();
const crank = crankActor();
const ours = [...new Map([operator, crank, demoCrank, auctioneer].map((a) => [a.address, a])).values()];
const lastSuccess: Record<string, number> = {};
const okAt = new Map<string, number>();
/** Time during which each thing was there, among the time it was watched. */
const seen = new Map<string, { at: number; ok: number; all: number }>();
/** Longest time during which the whole program did nothing. */
const pauses = monitorEventLoopDelay({ resolution: 50 });
pauses.enable();
let checks: Check[] = [];
let balance = 0n;
let tap = { balance: 0n, day: 0, given: 0n };
let visitorVaults = 0;

/** What the demo itself spent today: everything but the vaults of visitors and their test gas. */
const demoSpent = () => sinceMidnight(spent.recent) - budget.spent - (tap.day === Math.floor(Date.now() / DAY) ? tap.given : 0n);
const sleeping = new Sleep(demoSpent, DEMO_LIMIT, process.env.STAYS_AWAKE_MS ? Number(process.env.STAYS_AWAKE_MS) : undefined);
const awake = () => sleeping.mood === "awake";

const storyFile = path(`deployments/story-${chainId}.json`);
const steps: { step: string; hash: `0x${string}` }[] = existsSync(storyFile) ? JSON.parse(readFileSync(storyFile, "utf8")).transactions : [];
const attacked = steps.filter((t) => ["lend above the limit", "same loan, now accepted"].includes(t.step)).map((t) => t.hash);

/** Each pass brings the whole list of its checks, so that those of a sleeping demo replace those of a demo awake. */
const setAll = (old: string[], list: Check[]) => {
  for (const name of old) if (!list.some((c) => c.name === name)) {
    checks = checks.filter((c) => c.name !== name);
    okAt.delete(name);
    seen.delete(name);
  }
  list.forEach(set);
  return list.map((c) => c.name);
};
let demoChecks: string[] = [];
function set(check: Check) {
  checks = [...checks.filter((c) => c.name !== check.name), check];
  const now = Date.now();
  if (check.ok || !okAt.has(check.name)) okAt.set(check.name, now);
  const s = seen.get(check.name) ?? { at: now, ok: 0, all: 0 };
  seen.set(check.name, { at: now, ok: s.ok + (check.ok ? now - s.at : 0), all: s.all + now - s.at });
}

async function repeat(name: string, pause: number, job: () => Promise<unknown>) {
  for (;;) {
    try {
      await job();
      lastSuccess[name] = Date.now();
    } catch (error) {
      log(name, "failed:", (error as Error).message.split("\n")[0]!);
    }
    await sleep(pause);
  }
}


function status() {
  const missing = checks.filter((c) => !c.ok && Date.now() - okAt.get(c.name)! > TOLERATED).map((c) => c.name);
  const low = lastSuccess.balance !== undefined && balance < DEMO_LIMIT; // the most that a day of demo can cost
  return {
    ok: missing.length === 0 && !low,
    problems: [
      ...missing.map((name) => `not true: ${name}`),
      ...(low ? [`the balance does not cover the next 24 hours: send tBNB to ${operator.address}`] : []),
    ],
    demo: {
      state: sleeping.mood,
      meaning: { awake: "somebody visits the site: a vote and a sale are open", asleep: "nobody visits the site: a vote and a sale open within seconds of a visit", resting: "the limit of the day is reached: no new vote or sale before midnight UTC" }[sleeping.mood],
      lastVisit: sleeping.lastVisit,
      spentToday: formatEther(demoSpent()),
      dayLimit: formatEther(DEMO_LIMIT),
    },
    checks: Object.fromEntries(checks.map((c) => [c.name, c.ok])),
    presentPercent: Object.fromEntries([...seen].filter(([, s]) => s.all > 0).map(([name, s]) => [name, Math.round((1000 * s.ok) / s.all) / 10])),
    balance: { address: operator.address, tBNB: formatEther(balance), nextDayNeeds: formatEther(DEMO_LIMIT) },
    visitors: {
      vaults: visitorVaults,
      spentToday: formatEther(budget.spent),
      dayLimit: formatEther(limits().vaults),
      testGas: { address: TAP, tBNB: formatEther(tap.balance), givenToday: formatEther(tap.given), dayLimit: formatEther(limits().gas) },
    },
    cost: { hours: Math.round(((Date.now() - started) / HOUR) * 100) / 100, tBNB: formatEther(spent.wei), transactions: spent.transactions },
    node: { ...network, memoryMB: Math.round(process.memoryUsage().rss / 1e6), longestPauseSeconds: Math.round(pauses.max / 1e8) / 10 },
    lastSuccess: Object.fromEntries(Object.entries(lastSuccess).map(([k, t]) => [k, new Date(t).toISOString()])),
  };
}

createServer((request, response) => {
  const answer = (code: number, body: unknown) =>
    response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body, null, 2));
  if (request.url === "/") answer(200, { running: true });
  else if (request.url === "/wake") {
    sleeping.visit();
    answer(200, { state: sleeping.mood });
  } else if (request.url === "/status") {
    const now = status();
    answer(now.ok ? 200 : 503, now);
  } else answer(404, {});
}).listen(Number(process.env.PORT ?? 8080));

async function readBalance() {
  const list = await Promise.all(ours.map((a) => client.getBalance({ address: a.address })));
  balance = list.reduce((sum, b) => sum + b, 0n);
}

/** Only with what the demo does not need today, and never more than the limit of the day. */
async function fillTap() {
  const day = Math.floor(Date.now() / DAY);
  if (tap.day !== day) tap = { ...tap, day, given: 0n };
  tap.balance = await client.getBalance({ address: TAP });
  if (tap.balance < TAP_LEVEL / 2n) {
    const most = [TAP_LEVEL - tap.balance, limits().gas - tap.given, balance - DEMO_COST];
    const amount = most.reduce((a, b) => (a < b ? a : b));
    if (amount >= parseEther("0.002")) {
      await operator.transfer(TAP, amount);
      count(amount);
      tap.given += amount;
      tap.balance += amount;
      log("test gas for visitors:", formatEther(amount));
    }
  }
  set({ name: "visitors can get test gas", ok: tap.balance >= TAP_EMPTY });
}

log("starting", `crank ${crank.address}`, `funds ${operator.address}`);
setInterval(() => {
  if (Date.now() - (lastSuccess.crank ?? started) < STUCK) return;
  log("no successful pass for 15 minutes: restarting");
  process.exit(1);
}, MINUTE);
void repeat("balance", 2 * MINUTE, async () => {
  await readBalance();
  for (const account of ours) if (account.address !== operator.address) await giveGas(operator, account, chainId === 97 ? "0.002" : "1"); // gas costs far more on a local node
  if (chainId === 97) await fillTap();
});

let demo: Demo | undefined;
while (!demo) {
  demo = await Demo.load().catch((error: Error) => (log("load failed:", error.message.split("\n")[0]!), undefined));
  if (!demo) await sleep(10_000);
}
const found = demo;
log("demo", JSON.stringify(found.addresses()));
void repeat("crank", 8_000, () =>
  crankAll(demoCrank, found.vaults(), (vault) => {
    const quiet = !awake();
    // The vault that everyone reads is still checked every hour, so that one more check says nothing.
    return { spare: vault === found.addresses().sale ? 60 : 0, quiet, routine: !quiet || vault === found.addresses().open };
  }),
);
void repeat("visitors", 15_000, async () => {
  const mine = new Set(found.vaults());
  const vaults = (await allVaults()).filter((v) => !mine.has(v));
  visitorVaults = vaults.length;
  await crankAll(crank, vaults, () => ({ budget }));
});
void repeat("vote", 4_000, async () => {
  if (awake() && balance > VOTES_FLOOR) await found.keepVote();
});
void repeat("round", 2_000, async () => {
  if (awake()) await found.keepRound();
});
void repeat("upkeep", 20_000, () => found.upkeep());
void repeat("cover", HOUR, () => found.cover());
void repeat("checks", 15_000, async () => {
  demoChecks = setAll(demoChecks, await found.checks(awake()));
});
void repeat("slow checks", 30 * MINUTE, async () => {
  set({ name: "the attacked vault is covered", ok: await found.covered() });
  if (attacked.length > 0) set({ name: "the Attack page can read its two loans", ok: await found.storyIsReadable(attacked) });
});

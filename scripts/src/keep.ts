/**
 * The program that runs on the server. It cranks every vault, keeps the demo alive (see demo.ts), and answers
 * two addresses:
 *   /         200 while the program works
 *   /status   200 if a visitor finds everything and the balance is enough, 503 otherwise, with the reasons
 *
 *   npm run keep
 *
 * If it stops at any point, starting it again is enough.
 */
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { formatEther, parseEther } from "viem";
import { chainId, client, sleep, spent } from "./chain.js";
import { crankActor, crankAll, log } from "./crank.js";
import { Demo, operator, type Check } from "./demo.js";
import { path } from "./paths.js";
import { giveGas } from "./supply.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Measured on BSC testnet, see docs/OPERATIONS.md. Used until this process has run for a day. */
const USUAL_COST = parseEther("0.03");
/** The alert is raised this many days before the money ends. */
const ALERT_DAYS = 4;
/** Votes are almost the whole cost. Under this balance they stop, so that the rest of the demo lives on. */
const VOTES_FLOOR = parseEther(process.env.VOTES_FLOOR ?? "0.01");
/** Something missing for less than this is normal: a proof on its way, a loan being renewed. */
const TOLERATED = 10 * MINUTE;
/** With no successful crank pass for this long, the program exits and the host starts it again. */
const STUCK = 15 * MINUTE;

const started = Date.now();
const crank = crankActor();
const lastSuccess: Record<string, number> = {};
const okAt = new Map<string, number>();
let checks: Check[] = [];
let balance = 0n;

const storyFile = path(`deployments/story-${chainId}.json`);
const steps: { step: string; hash: `0x${string}` }[] = existsSync(storyFile) ? JSON.parse(readFileSync(storyFile, "utf8")).transactions : [];
const attacked = steps.filter((t) => ["lend above the limit", "same loan, now accepted"].includes(t.step)).map((t) => t.hash);

function set(check: Check) {
  checks = [...checks.filter((c) => c.name !== check.name), check];
  if (check.ok || !okAt.has(check.name)) okAt.set(check.name, Date.now());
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
  const age = Date.now() - started;
  const daily = age > DAY ? (spent.wei * BigInt(DAY)) / BigInt(age) : USUAL_COST;
  const daysLeft = daily === 0n ? null : Number((balance * 100n) / daily) / 100;
  const missing = checks.filter((c) => !c.ok && Date.now() - okAt.get(c.name)! > TOLERATED).map((c) => c.name);
  const low = balance > 0n && daysLeft !== null && daysLeft < ALERT_DAYS;
  return {
    ok: missing.length === 0 && !low,
    problems: [...missing.map((name) => `not true: ${name}`), ...(low ? [`low balance: send tBNB to ${operator.address}`] : [])],
    checks: Object.fromEntries(checks.map((c) => [c.name, c.ok])),
    balance: { address: operator.address, tBNB: formatEther(balance), daysLeft },
    cost: { hours: Math.round((age / HOUR) * 100) / 100, tBNB: formatEther(spent.wei), transactions: spent.transactions },
    lastSuccess: Object.fromEntries(Object.entries(lastSuccess).map(([k, t]) => [k, new Date(t).toISOString()])),
  };
}

createServer((request, response) => {
  const answer = (code: number, body: unknown) =>
    response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body, null, 2));
  if (request.url === "/") answer(200, { running: true });
  else if (request.url === "/status") {
    const now = status();
    answer(now.ok ? 200 : 503, now);
  } else answer(404, {});
}).listen(Number(process.env.PORT ?? 8080));

async function readBalance() {
  const [main, own] = await Promise.all([operator, crank].map((a) => client.getBalance({ address: a.address })));
  balance = crank.address === operator.address ? main! : main! + own!;
}

log("starting", `crank ${crank.address}`, `funds ${operator.address}`);
void repeat("balance", 5 * MINUTE, async () => {
  await readBalance();
  if (crank.address !== operator.address) await giveGas(operator, crank, "0.01");
});
let demo: Demo | undefined;
void repeat("crank", 8_000, () => crankAll(crank, demo?.addresses().sale));
setInterval(() => {
  if (Date.now() - (lastSuccess.crank ?? started) < STUCK) return;
  log("no successful pass for 15 minutes: restarting");
  process.exit(1);
}, MINUTE);

while (!demo) {
  demo = await Demo.load().catch((error: Error) => (log("load failed:", error.message.split("\n")[0]!), undefined));
  if (!demo) await sleep(10_000);
}
const found = demo;
log("demo", JSON.stringify(found.addresses()));
void repeat("vote", 5_000, async () => {
  if (balance > VOTES_FLOOR) await found.keepVote();
});
void repeat("round", 2_000, () => found.keepRound());
void repeat("upkeep", 20_000, () => found.upkeep());
void repeat("cover", HOUR, () => found.cover());
void repeat("checks", 15_000, async () => (await found.checks()).forEach(set));
void repeat("slow checks", 30 * MINUTE, async () => {
  set({ name: "the attacked vault is covered", ok: await found.covered() });
  if (attacked.length > 0) set({ name: "the Attack page can read its two loans", ok: await found.storyIsReadable(attacked) });
});

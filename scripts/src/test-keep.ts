/**
 * Tries the server program on a fresh local node (see README.md to start one and deploy):
 *   1. it is killed again and again, at random moments, while it builds the whole demo;
 *   2. it is killed during a vote, then during a round of the sale, and stays down until both have ended;
 *   3. every day is replayed until a date: the demo wakes from a day of sleep, with prices that fall by half then rise, and a sale abandoned by a visitor.
 *
 *   CHAIN_ID=31337 npm run test:keep               until 53 days from now
 *   CHAIN_ID=31337 npm run test:keep -- 2027-02-15
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Address } from "viem";
import { parseEther } from "viem";
import { abi, client, deployment, local, now, sleep, vaultAbi, view, waitUntil } from "./chain.js";
import { allVaults, crankActor, crankAll } from "./crank.js";
import { Demo, operator, RENEW_BEFORE } from "./demo.js";
import { Budget } from "./budget.js";
import { giveGas } from "./supply.js";
import { abandonSale } from "./visitor.js";

if (!local) throw new Error("local node only");
const DAY = 86_400;
const say = (text: string) => process.stdout.write(`${text}\n`);
const quiet = console.log;

let child: ChildProcess | undefined;
/** Somebody is on the site all along: the demo would sleep otherwise (see test-sleep.ts). */
setInterval(() => void fetch("http://127.0.0.1:18099/wake").catch(() => {}), 1_000).unref();
const start = () => {
  child = spawn("npx", ["tsx", "src/keep.ts"], { stdio: ["ignore", "ignore", "inherit"], detached: true, env: { ...process.env, PORT: "18099" } });
};
const kill = async () => {
  const { pid } = child!;
  const gone = new Promise((done) => child!.once("exit", done));
  process.kill(-pid!, "SIGKILL"); // no chance to clean anything
  await gone;
};
process.on("exit", () => {
  try {
    process.kill(-child!.pid!, "SIGKILL");
  } catch {
    /* already gone */
  }
});
const jump = async (seconds: number) => waitUntil((await now()) + seconds);
const failed = async (demo: Demo) => {
  const checks = await demo.checks();
  if (!(await demo.covered().catch(() => false))) checks.push({ name: "covered", ok: false });
  return checks.filter((c) => !c.ok).map((c) => c.name);
};
async function until(demo: Demo, seconds: number) {
  for (let n = 0; ; n++) {
    const missing = await failed(demo);
    if (missing.length === 0) return;
    if (n > seconds) throw new Error(`still missing: ${missing.join(", ")}`);
    await sleep(1_000);
  }
}

// ---------------------------------------------------------------- 1. killed at random moments
let kills = 0;
for (let ready = 0; ready < 2; ) {
  start();
  const pause = 1_500 + Math.random() * 3_500;
  await sleep(pause);
  await kill();
  kills++;
  await jump(60);
  if (kills > 150) throw new Error("the demo never gets complete");
  const vaults = await view<Address[]>(deployment.factories.demo.address, abi("FiligraneFactory"), "vaults");
  if (vaults.length < 6) continue;
  console.log = () => {};
  const missing = await failed(await Demo.load());
  console.log = quiet;
  // The vote is not required here: the jumps of the clock end it.
  if (missing.filter((name) => !name.startsWith("a vote") && !name.startsWith("a sale")).length === 0) ready++;
}
say(`built although it was killed ${kills} times`);
const demo = await Demo.load();

// ---------------------------------------------------------------- 2. killed during a vote, then during a sale
start();
await until(demo, 90);
await kill();
await jump(200); // the vote and the round are still running
say(`killed in the middle of the vote: ${(await failed(demo)).join(", ") || "nothing missing yet"}`);
await jump(400);
const down = await failed(demo);
if (!down.includes("a vote is open") || !down.includes("a sale is open")) throw new Error("both should have ended");
say(`later, still stopped: not true: ${down.join(", ")}`);
start();
await until(demo, 90);
await kill();
say("started again: everything is back");

const [round] = await view<[number]>(demo.addresses().sale, abi("FiligraneVault"), "sale");
await jump(1_000);
start();
await until(demo, 90);
await kill();
const [next] = await view<[number]>(demo.addresses().sale, abi("FiligraneVault"), "sale");
if (next <= round) throw new Error("the sale did not move");
say(`killed in the middle of the sale (round ${round}), started again: round ${next} is open`);

// ---------------------------------------------------------------- 3. every day
console.log = () => {};
const until_ = process.argv[2] ? Date.parse(process.argv[2]) / 1_000 + DAY : (await now()) + 53 * DAY;
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset; // so that reading permits get old as they would on the server
const crank = crankActor();
const feeds = await Promise.all((deployment.shockFeeds as { address: Address }[]).map((f) => view<Address>(f.address, abi("ShockFeed"), "source")));
const mock = [
  { type: "function", name: "answer", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "set", stateMutability: "nonpayable", inputs: [{ type: "int256" }], outputs: [] },
] as const;
await giveGas(operator, crank);
const budget = new Budget(() => ({ perVault: parseEther("1"), vaults: parseEther("2") }), 3);
const abandoned = await abandonSale(700, crank, { budget });
const ours = new Set(demo.vaults());
let days = 0;
let renewed = 0;
let slowest = 0;
let lowestPrice = 100;
let price = 100;
let firstDue = (await demo.open.lent()).firstDue;
while ((await now()) + DAY <= until_) {
  days++;
  await jump(DAY);
  offset = (await now()) * 1_000 - realNow();
  const change = days <= 24 ? 97 : 103; // 24 days of falling prices, down to 48%, then up
  price = (price * change) / 100;
  lowestPrice = Math.min(lowestPrice, price);
  for (const feed of feeds) {
    const answer = await view<bigint>(feed, mock as never, "answer");
    await operator.send(feed, mock as never, "set", [(answer * BigInt(change)) / 100n]);
  }
  const before = await demo.open.lent();
  if (before.seniorLoans < 5) throw new Error(`day ${days}: a loan reached its due date`);
  const began = await now();
  await giveGas(operator, crank);
  // Nobody came since yesterday: nothing is open, and everything is ready to open.
  for (let n = 0; ; n++) {
    await demo.upkeep();
    await crankAll(crank, demo.vaults(), () => ({ quiet: true }));
    const missing = (await demo.checks(false)).filter((c) => !c.ok).map((c) => c.name);
    if (missing.length === 0) break;
    if (n === 40) throw new Error(`day ${days}: asleep, not ready: ${missing.join(", ")}`);
    await jump(15);
  }
  if ((await demo.checks()).some((c) => c.ok && /vote|sale/.test(c.name))) throw new Error(`day ${days}: something opened without a visitor`);
  for (let n = 0; ; n++) {
    await demo.upkeep();
    await crankAll(crank, demo.vaults());
    await crankAll(crank, (await allVaults()).filter((v) => !ours.has(v)), () => ({ budget }));
    await demo.keepVote();
    await demo.cover();
    const missing = await failed(demo);
    if (missing.length === 0) break;
    if (n === 40) throw new Error(`day ${days}: still missing: ${missing.join(", ")}`);
    await jump(15);
  }
  slowest = Math.max(slowest, (await now()) - began);
  const after = await demo.open.lent();
  if (after.firstDue - (await now()) <= RENEW_BEFORE) throw new Error(`day ${days}: a loan was not renewed in time`);
  if (after.firstDue !== firstDue) renewed++;
  firstDue = after.firstDue;
  say(`${new Date((await now()) * 1_000).toISOString().slice(0, 10)} ok, prices at ${price.toFixed(0)}%, next due date in ${Math.floor((firstDue - (await now())) / DAY)} days`);
}
Date.now = realNow;
say(`${days} days replayed. Loans renewed ${renewed} time(s). Lowest prices: ${lowestPrice.toFixed(0)}%. Slowest return to normal: ${slowest} s.`);
const [rounds] = await view<[number]>(abandoned, vaultAbi, "sale");
if (rounds !== 4) throw new Error(`the abandoned sale is at round ${rounds}`);
say("the sale abandoned by a visitor stopped at round 4");
say(`block ${await client.getBlockNumber()}`);
process.exit(0);

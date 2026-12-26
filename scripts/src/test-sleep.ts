/**
 * The server program without visitors, then with one, then with a robot. On a local node filled by `npm run seed`:
 *   1. asleep, it opens no vote and no round, and its status is good;
 *   2. one call of /wake opens both, within seconds;
 *   3. without another call it sleeps again, and only finishes the vote in progress;
 *   4. a robot that calls all the time cannot make it spend more than the limit of the day;
 *   5. short of money, it keeps what the demo may spend in a day, and leaves the vaults of visitors until a refill.
 *
 *   CHAIN_ID=31337 npm run test:sleep              everything
 *   CHAIN_ID=31337 npm run test:sleep -- visits    1 to 4 only
 *   CHAIN_ID=31337 npm run test:sleep -- money     5 only, on another node (RPC_URL, PORT) to run both at once
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { formatEther, parseEther } from "viem";
import { chainId, client, deployment, local, now, sleep, vaultAbi, view, waitUntil } from "./chain.js";
import { Rank, State } from "./crank.js";
import { operator } from "./demo.js";
import { path } from "./paths.js";
import { openLoan } from "./visitor.js";

if (!local) throw new Error("local node only");
const PORT = process.env.PORT ?? "18098", url = `http://127.0.0.1:${PORT}`;
const { sale, votes }: { sale: Address; votes: Address[] } = JSON.parse(readFileSync(path(`deployments/demo-${chainId}.json`), "utf8"));
const round = async () => (await view<[number]>(sale, vaultAbi, "sale"))[0];
const asked = async () => (await Promise.all(votes.map((v) => view<{ round: number }>(v, vaultAbi, "exception")))).reduce((n, e) => n + Number(e.round), 0);
const status = async () => {
  const answer = await fetch(`${url}/status`);
  return { code: answer.status, ...((await answer.json()) as { ok: boolean; problems: string[]; demo: { state: string; spentToday: string }; checks: Record<string, boolean>; balance: { tBNB: string }; visitors: { dayLimit: string; testGas: { dayLimit: string } }; cost: { transactions: number } }) };
};
const check = (ok: boolean, text: string) => {
  if (!ok) throw new Error(`failed: ${text}`);
  console.log(`ok: ${text}`);
};
async function until(test: () => Promise<boolean>, seconds: number) {
  const from = Date.now();
  while (!(await test().catch(() => false))) {
    if (Date.now() - from > seconds * 1_000) return null;
    await sleep(200);
  }
  return (Date.now() - from) / 1_000;
}

let child: ChildProcess | undefined;
async function start(env: Record<string, string>) {
  child = spawn("npx", ["tsx", "src/keep.ts"], { stdio: "ignore", detached: true, env: { ...process.env, PORT, ...env } });
  if ((await until(async () => Object.keys((await status()).checks).length > 6, 60)) === null) throw new Error("the program did not start");
}
const stop = () => {
  try {
    process.kill(-child!.pid!, "SIGKILL");
  } catch {
    /* already gone */
  }
};
process.on("exit", stop);

const only = process.argv[2];
if (only !== "money") await visits();
if (only !== "visits") await money();
console.log("ALL PASSED");
process.exit(0);

async function visits() {
  // ---- 1. nobody
  const later = (await now()) + 3_000; // the last vote and round are over, and the vaults may ask again
  await waitUntil(later);
  await start({ STAYS_AWAKE_MS: "12000" });
  await sleep(9_000); // the crank closes what was left open
  const before = [await asked(), await round()];
  await waitUntil((await now()) + 1_200);
  await sleep(9_000);
  const quiet = await status();
  check((await asked()) === before[0] && (await round()) === before[1], "without a visitor, no vote and no round opens");
  check(quiet.code === 200 && quiet.demo.state === "asleep", "the status says that the demo sleeps, and that this is fine");
  check(quiet.checks["a vote can open"] === true && quiet.checks["a sale can open"] === true, "it also says that both can open");

  // ---- 2. a visitor
  await fetch(`${url}/wake`);
  const open = async () => (await round()) > before[1]! && (await asked()) > before[0]!;
  const seconds = await until(open, 40);
  check(seconds !== null, `one visit opens a vote and a round, after ${seconds?.toFixed(1)} s`);
  check((await until(async () => { await fetch(`${url}/wake`); const s = await status(); return s.checks["a vote is open"] === true && s.checks["a sale is open"] === true; }, 40)) !== null, "the status sees them");

  // ---- 3. it sleeps again
  check((await until(async () => (await status()).demo.state === "asleep", 20)) !== null, "without another visit, the demo sleeps again");
  const last = [await asked(), await round()];
  await waitUntil((await now()) + 1_200);
  const phases = () => Promise.all(votes.map((v) => view<{ phase: number }>(v, vaultAbi, "exception")));
  check((await until(async () => (await phases()).every((e) => Number(e.phase) === 0), 30)) !== null, "the vote in progress is still counted and closed");
  check((await asked()) === last[0] && (await round()) === last[1], "and nothing else opens");
  stop();
  await sleep(500);

  // ---- 4. a robot
  const LIMIT = "0.02"; // gas is dearer on a local node: a few votes and rounds
  await start({ STAYS_AWAKE_MS: "12000", DEMO_LIMIT: LIMIT });
  const robot = setInterval(() => void fetch(`${url}/wake`).catch(() => {}), 50);
  let rests: number | null = null;
  for (let n = 0; n < 25 && rests === null; n++) {
    await waitUntil((await now()) + 310);
    rests = await until(async () => (await status()).demo.state === "resting", 3);
}
  const full = await status();
  check(rests !== null, `called twenty times a second, the demo stops at its limit: ${full.demo.spentToday} for ${LIMIT}`);
  const at = [await asked(), await round()];
  await waitUntil((await now()) + 1_200);
  await sleep(9_000);
  const end = await status();
  check((await asked()) === at[0] && (await round()) === at[1], "then no vote and no round opens, whoever calls");
  check(end.code === 200 && end.demo.state === "resting", `and the status stays good ${end.problems.join()}`);
  check(parseEther(end.demo.spentToday) < 2n * parseEther(LIMIT), `at the end: ${formatEther(parseEther(end.demo.spentToday))}`);
  clearInterval(robot);
  stop();
  await sleep(500);
}

// ---- 5. short of money
async function money() {
  const visitor = await openLoan(700, 300);
  await waitUntil(visitor.due + deployment.factories.demo.delays.grace + 1);
  await visitor.lender.send(visitor.vault, vaultAbi, "confirmOverdue", [Rank.Senior]); // the server has to bring the verdict
  const verdict = async () => (await view<State>(visitor.vault, vaultAbi, "state")) !== State.Confirming;
  const DAY = "5000", hold = (tBNB: string) => client.request({ method: "anvil_setBalance", params: [operator.address, `0x${parseEther(tBNB).toString(16)}`] } as never);
  await hold("4000");
  await start({ STAYS_AWAKE_MS: "60000", DEMO_LIMIT: DAY });
  await waitUntil((await now()) + 1_200); // the vaults of the demo may ask for a vote again
  const poor = [await asked(), await round()];
  await fetch(`${url}/wake`);
  check((await until(async () => (await asked()) > poor[0]! && (await round()) > poor[1]!, 40)) !== null, "under one day of demo, a vote and a sale still open");
  await sleep(20_000); // more than one pass over the vaults of visitors
  const low = await status();
  check(!(await verdict()) && Number(low.visitors.dayLimit) === 0 && Number(low.visitors.testGas.dayLimit) === 0, "nothing is spent on visitors");
  check(low.code === 503 && low.problems.some((p) => /does not cover the next 24 hours/.test(p)), "and the status asks for money");
  stop();
  await sleep(500);
  await hold("6000");
  await start({ STAYS_AWAKE_MS: "12000", DEMO_LIMIT: DAY });
  check((await until(verdict, 40)) !== null, "after a refill, the visitor's vault goes on");
  const rich = await status(), spare = Number(rich.balance.tBNB) - Number(DAY);
  check(rich.code === 200 && Math.abs(Number(rich.visitors.dayLimit) - spare / 4) < 1, `visitors get a quarter of all that is above one day of demo: ${Number(rich.visitors.dayLimit).toFixed(0)} of ${spare.toFixed(0)}`);
}

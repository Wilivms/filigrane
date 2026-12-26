/**
 * Vaults that visitors leave behind. On a fresh local node:
 *   1. the routine coverage checks stop two hours after the last operation, and a new operation starts them again;
 *   2. the shared vault of the demo keeps its hourly check, and anyone can still check any vault;
 *   3. everything that is owed to people is still settled later: a vote, a reserve, a late loan, its sale and the bids.
 *
 *   CHAIN_ID=31337 npm run test:idle
 */
import { parseEther, type Address } from "viem";
import { Budget } from "./budget.js";
import { Actor, deployment, local, now, vaultAbi, view, waitUntil } from "./chain.js";
import { crankActor, crankVault, Rank, State, type Position } from "./crank.js";
import { operator } from "./demo.js";
import { approve, giveCash, giveGas } from "./supply.js";
import { openLoan } from "./visitor.js";

if (!local) throw new Error("local node only");
const HOUR = 3_600, DAY = 24 * HOUR;
const { cash, delays } = deployment.factories.demo;
const say = (text: string) => process.stdout.write(`${text}\n`);
const check = (ok: boolean, text: string) => {
  if (!ok) throw new Error(`failed: ${text}`);
  say(`ok: ${text}`);
};
const crank = crankActor();
await giveGas(operator, crank);
const budget = new Budget(() => ({ perVault: parseEther("100"), vaults: parseEther("100") }), 3);

/** What the server does on a visitor's vault, in one pass. */
const pass = async (vault: Address) => (await crankVault(crank, vault, { budget })).map((s) => s.name);
/** Passes until nothing is left to do. */
async function settle(vault: Address) {
  const done: string[] = [];
  for (let n = 0; n < 30; n++) {
    const steps = await pass(vault);
    if (steps.length === 0) return done;
    done.push(...steps);
  }
  throw new Error(`never at rest: ${done.join(", ")}`);
}
const get = <T>(vault: Address, name: string, args: unknown[] = []) => view<T>(vault, vaultAbi, name, args);
async function lastOperation(vault: Address) {
  const count = await get<bigint>(vault, "operationsCount");
  return (await get<{ timestamp: number }>(vault, "operation", [count - 1n])).timestamp;
}
/** Nobody touches this vault for more than two hours, and the server was not there meanwhile. */
async function leaveAlone(vault: Address) {
  await waitUntil(Math.max(await now(), (await lastOperation(vault)) + 2 * HOUR + 1));
}
const quiet = async (vault: Address) => check((await now()) > (await lastOperation(vault)) + 2 * HOUR, "  (its last operation is more than two hours old)");

// ---- 1. two hours
const early = await openLoan(800, 5 * DAY);
const left = await openLoan(810, 5 * DAY);
await waitUntil((await lastOperation(early.vault)) + 2 * HOUR - 5);
check((await pass(early.vault)).join() === "checkCoverage", "five seconds before two hours, the vault is still checked");
await waitUntil((await lastOperation(left.vault)) + 2 * HOUR + 1);
check((await pass(left.vault)).length === 0, "one second after two hours, it is not, although it was never checked");
await waitUntil((await lastOperation(left.vault)) + 5 * HOUR);
check((await pass(left.vault)).length === 0 && (await pass(early.vault)).length === 0, "nor three hours later");
await early.fund.send(early.vault, vaultAbi, "deposit", [0, ...(await early.fund.encrypt(early.vault, 1_000n))]);
check((await pass(early.vault)).join() === "checkCoverage", "a new operation starts the checks again");
await waitUntil((await now()) + HOUR + 60);
check((await pass(early.vault)).join() === "checkCoverage", "once an hour");
await waitUntil((await now()) + HOUR + 60);
check((await pass(early.vault)).length === 0, "and for two hours again");

// ---- 2. the others
check((await crankVault(crank, left.vault)).map((s) => s.name).join() === "checkCoverage", "a vault of the demo is checked whatever its age");
await waitUntil((await now()) + 1);
const handle = await get<string>(left.vault, "coverage");
await new Actor("anyone", 899).send(left.vault, vaultAbi, "checkCoverage").catch(async () => {
  await giveGas(operator, new Actor("anyone", 899));
  await new Actor("anyone", 899).send(left.vault, vaultAbi, "checkCoverage");
});
check((await get<string>(left.vault, "coverage")) !== handle, "anyone can check a vault that the server left");

// ---- 3a. a vote
const voted = await openLoan(820, 5 * DAY);
const voters = [voted.lender];
for (let i = 822; i < 825; i++) { // a vote needs four lenders
  const lender = new Actor("visitor as lender", i);
  await giveGas(operator, lender);
  await giveCash(lender, 1_000n * 10n ** 6n);
  await approve(lender, cash, voted.vault);
  await voted.fund.send(voted.vault, vaultAbi, "proposeTerms", [Rank.Senior, lender.address, 0, (await now()) + 5 * DAY, ...(await voted.fund.encrypt(voted.vault, 0n))]);
  await lender.send(voted.vault, vaultAbi, "lend", [i - 821, ...(await lender.encrypt(voted.vault, 1_000n * 10n ** 6n))]);
  voters.push(lender);
}
await voted.fund.send(voted.vault, vaultAbi, "requestException", [5, (await now()) + 2 * DAY, ...(await voted.fund.encrypt(voted.vault, 100n))]);
for (const voter of voters) await voter.send(voted.vault, vaultAbi, "voteOnException", await voter.encrypt(voted.vault, 50n));
await leaveAlone(voted.vault);
await quiet(voted.vault);
const vote = await settle(voted.vault);
check((await get<bigint>(voted.vault, "coverageThreshold")) === 95n, `a vote is counted: ${vote.join(", ")}`);

// ---- 3b. a reserve
const outside = new Actor("outside lender", 832);
const helped = await openLoan(830, 5 * DAY);
await giveGas(operator, outside);
await giveCash(outside, 1_000n * 10n ** 6n);
await approve(outside, cash, helped.vault);
await helped.fund.send(helped.vault, vaultAbi, "proposeTerms", [Rank.Junior, outside.address, 0, (await now()) + 4 * DAY, ...(await helped.fund.encrypt(helped.vault, 0n))]);
await outside.send(helped.vault, vaultAbi, "register", [1, ...(await outside.encrypt(helped.vault, 1_000n * 10n ** 6n))]);
await giveCash(helped.fund, 1_000n * 10n ** 6n);
await approve(helped.fund, cash, helped.vault);
await helped.fund.send(helped.vault, vaultAbi, "repay", [Rank.Junior, outside.address, ...(await helped.fund.encrypt(helped.vault, 1_000n * 10n ** 6n))]);
await leaveAlone(helped.vault);
await quiet(helped.vault);
const release = await pass(helped.vault);
check(release.includes("releaseReserve"), `the reserve of an outside lender is given back: ${release.join(", ")}`);

// ---- 3c. a loan that becomes late after the two hours
const late = await openLoan(840, 3 * HOUR);
const bidder = new Actor("bidder", 842);
await giveGas(operator, bidder);
await giveCash(bidder, 900_000n * 10n ** 6n);
await approve(bidder, cash, late.vault);
await waitUntil(late.due - 60);
check((await pass(late.vault)).length === 0, "before the due date, a vault left alone costs nothing");
await waitUntil(late.due + delays.grace + 1);
await late.lender.send(late.vault, vaultAbi, "confirmOverdue", [Rank.Senior]);
await quiet(late.vault);
const verdict = await pass(late.vault);
check((await get<State>(late.vault, "state")) === State.ForSale, `the verdict on the late loan opens the sale: ${verdict.join(", ")}`);
const [round, endsAt] = await get<[number, number]>(late.vault, "sale");
await late.lender.send(late.vault, vaultAbi, "inviteBidder", [bidder.address]);
const [, , lot] = await get<[boolean, string, `0x${string}`[]]>(late.vault, "lot");
const forSale = (await bidder.read(late.vault, lot[0]!))[0]!;
const price = (forSale * (await get<[bigint, boolean]>(late.vault, "priceOf", [0]))[0]) / 10n ** 9n;
await bidder.send(late.vault, vaultAbi, "bid", [...(await bidder.encrypt(late.vault, price))]);
await waitUntil(endsAt + 1);
await leaveAlone(late.vault);
await quiet(late.vault);
const sale = await settle(late.vault);
check(await get<boolean>(late.vault, "soldInPart", [round]), `the sale is settled: ${sale.join(", ")}`);
check((await get<{ settled: boolean }>(late.vault, "bidOf", [round, bidder.address])).settled, "the bidder has its collateral");
const claim = (await get<Position>(late.vault, "position", [Rank.Senior, late.lender.address])).claim;
check((await late.lender.read(late.vault, claim))[0] === 0n, "the late lender is paid in full");
say("ALL PASSED");
process.exit(0);

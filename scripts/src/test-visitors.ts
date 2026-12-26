/**
 * Visitors must not use up the money of the demo. On a fresh local node:
 *   1. a sale nobody bids in gets a few rounds, then costs nothing;
 *   2. a vault, then all of them together, stop at their daily limit, and start again the next day;
 *   3. the limits follow the balance, and never reach the day of demo kept in reserve;
 *   4. a pass over 200 more vaults is timed.
 *
 *   CHAIN_ID=31337 npm run test:visitors
 */
import { parseEther, type Address } from "viem";
import { Budget, visitorLimits } from "./budget.js";
import { local, now, spent, vaultAbi, view, waitUntil } from "./chain.js";
import { crankActor, crankAll } from "./crank.js";
import { operator } from "./demo.js";
import { giveGas } from "./supply.js";
import { abandonSale, openVault } from "./visitor.js";

if (!local) throw new Error("local node only");
const say = (text: string) => process.stdout.write(`${text}\n`);
const check = (ok: boolean, text: string) => {
  if (!ok) throw new Error(`failed: ${text}`);
  say(`ok: ${text}`);
};
console.log = () => {};
const crank = crankActor();
await giveGas(operator, crank);
const roundOf = async (vault: Address) => (await view<[number]>(vault, vaultAbi, "sale"))[0];
const jump = async (seconds: number) => waitUntil((await now()) + seconds);

// 1. an abandoned sale
const large = new Budget(() => ({ perVault: parseEther("100"), vaults: parseEther("100") }), 3);
const sale = await abandonSale(700, crank, { budget: large });
for (let n = 0; n < 12; n++) {
  await jump(301);
  await crankAll(crank, [sale], () => ({ budget: large }));
}
check((await roundOf(sale)) === 4, "an abandoned sale stops after 3 more rounds");
const quiet = spent.transactions;
await crankAll(crank, [sale], () => ({ budget: large }));
check(spent.transactions === quiet, "it then costs nothing");
await crank.send(sale, vaultAbi, "tallyBids");
check((await roundOf(sale)) === 5, "anyone can still open the next round");

// 2. limits
const second = await abandonSale(710, crank, { budget: large });
const tight = new Budget(() => ({ perVault: 1n, vaults: 2n }), 100);
await jump(301);
await crankAll(crank, [sale, second], () => ({ budget: tight }));
const at = [await roundOf(sale), await roundOf(second)];
await jump(301);
await crankAll(crank, [sale, second], () => ({ budget: tight }));
check((await roundOf(sale)) === at[0] && (await roundOf(second)) === at[1], "a vault over its limit waits");
const real = Date.now;
Date.now = () => real() + 86_400_000;
await crankAll(crank, [sale, second], () => ({ budget: tight }));
const next = [await roundOf(sale), await roundOf(second)];
check(next[0]! + next[1]! > at[0]! + at[1]!, "the limit starts again the next day");
Date.now = real;
const poor = new Budget(() => ({ perVault: parseEther("1"), vaults: parseEther("1") }), 100, () => false);
await jump(301);
await crankAll(crank, [sale, second], () => ({ budget: poor }));
check((await roundOf(sale)) === next[0], "nothing is spent on visitors when the demo needs the money");

// 3. limits that follow the balance
const reserve = parseEther("0.03");
const none = visitorLimits(parseEther("0.029"), reserve, 0n, 0n);
check(none.vaults === 0n && none.gas === 0n && none.perVault === 0n, "nothing for visitors under one day of demo");
const small = visitorLimits(parseEther("0.05"), reserve, 0n, 0n), big = visitorLimits(parseEther("0.13"), reserve, 0n, 0n);
check(big.vaults === 5n * small.vaults && big.gas === 5n * small.gas && big.perVault > small.perVault, "a refill raises every limit");
let left = parseEther("0.13"), used = 0n, given = 0n;
for (const step = parseEther("0.0005"); ; ) {
  const now = visitorLimits(left, reserve, used, given);
  if (used < now.vaults) used += step;
  else if (given < now.gas) given += step;
  else break;
  left -= step;
}
check(left > reserve + parseEther("0.04"), "a full day of visitors leaves the demo its day, and half of the rest");

// 4. many vaults
const vaults: Address[] = [];
for (let first = 1_000; first < 1_200; first += 20) {
  const some = await Promise.all(Array.from({ length: 20 }, (_, i) => openVault(first + i)));
  vaults.push(...some.map((v) => v.vault));
}
await crankAll(crank, vaults, () => ({ budget: large }));
const start = performance.now();
await crankAll(crank, vaults, () => ({ budget: large }));
say(`a pass over ${vaults.length} open vaults takes ${Math.round(performance.now() - start)} ms on a local node`);
process.exit(0);

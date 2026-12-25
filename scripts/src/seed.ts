/**
 * Fills the site with something to look at. It leaves three vaults of the demo factory:
 *   - an open one with six loans, a waiting offer, and a vote in progress;
 *   - a calm one with one outside loan and an offer that can be accepted now;
 *   - one for sale after a real default.
 *
 *   npm run seed                    on BSC testnet, with the addresses of deployments/97.json
 *   CHAIN_ID=31337 npm run seed     on a local node
 *
 * It can run again at any time: it only adds what is missing, for example a new vote after the last one ended.
 * Nobody bids in the sale, so the crank opens one round after another and the sale stays visible.
 */
import { type Address } from "viem";
import { abi, Actor, deployment, events, local, now, sleep, vaultAbi, view, waitUntil } from "./chain.js";
import { crankVault, Rank, State, type Position } from "./crank.js";
import { approve, assetAbi, giveCash, giveGas } from "./supply.js";

const factory = deployment.factories.demo;
const cash: Address = factory.cash;
const assets: { token: Address; ltv: number[] }[] = factory.assets;
const factoryAbi = abi("FiligraneFactory");
const shockAbi = abi("ShockFeed");

// Fixed accounts of the test phrase, so that a second run finds the vaults of the first.
const OPEN = 400;
const CALM = 401;
const FIRST_SALE = 500;
const operator = new Actor("operator", 0);
const seniors = [2, 3, 4, 5, 6].map((i) => new Actor(`senior ${i - 1}`, i));
const outsider = new Actor("outside lender", 7);

const DAY = 86_400;
const HELD = [4n * 10n ** 8n, 100n * 10n ** 6n, 300n * 10n ** 6n]; // inside the first haircut tier
const SPARE_CASH = 60_000n * 10n ** 6n; // so that a lender can still act on the site
const say = (text: string) => console.log(text);

class SeededVault {
  private constructor(
    readonly address: Address,
    readonly fund: Actor,
    readonly scale: bigint,
  ) {}

  /** Finds the vault of this account, or creates it, then makes sure that the collateral is in. */
  static async of(index: number, scale: bigint) {
    const fund = new Actor("fund", index);
    await giveGas(operator, fund);
    let address = await view<Address>(factory.address, factoryAbi, "vaultOf", [fund.address]);
    if (BigInt(address) === 0n) {
      const receipt = await fund.send(factory.address, factoryAbi, "createVault");
      address = events(receipt, factory.address, factoryAbi)[0]!.args.vault as Address;
      say(`vault ${address} created`);
    }
    const vault = new SeededVault(address, fund, scale);
    // The deposits are the first operations of the vault, so their number tells where a stopped run left off.
    for (let i = Number(await vault.get<bigint>("operationsCount")); i < HELD.length; i++) {
      const { token } = assets[i]!;
      const units = HELD[i]! * scale;
      await fund.send(token, assetAbi, "mint", [fund.address, units]);
      await approve(fund, token, address);
      await fund.send(address, vaultAbi, "deposit", [i, ...(await fund.encrypt(address, units))]);
      say(`  deposit of asset ${i}`);
    }
    return vault;
  }

  get = <T>(name: string, args: unknown[] = []) => view<T>(this.address, vaultAbi, name, args);
  state = () => this.get<State>("state");

  /** A share of what this collateral lets the fund borrow now, in whole thousands of dollars. */
  private async part(bps: number) {
    let capacity = 0n;
    for (let i = 0; i < HELD.length; i++) {
      const [price] = await this.get<[bigint]>("priceOf", [i]);
      capacity += (HELD[i]! * this.scale * price * BigInt(assets[i]!.ltv[0]!)) / 100n / 10n ** 9n;
    }
    const thousand = 1_000n * 10n ** 6n;
    return ((capacity * BigInt(bps)) / 10_000n / thousand) * thousand;
  }

  private async propose(rank: Rank, lender: Actor, days: number, interestBps: bigint) {
    const encrypted = await this.fund.encrypt(this.address, interestBps);
    // All the loans of a lender in a vault share one due date, so an offer with another date could not be accepted.
    const { due } = await this.get<Position>("position", [rank, lender.address]);
    const terms = [rank, lender.address, 0, due || (await now()) + days * DAY, ...encrypted];
    const receipt = await this.fund.send(this.address, vaultAbi, "proposeTerms", terms);
    return events(receipt, this.address, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId as bigint;
  }

  /** One loan, unless this lender already has one here. */
  async lend(rank: Rank.Senior | Rank.Junior, lender: Actor, bps: number, days: number, interestBps: bigint) {
    if ((await this.get<Position>("position", [rank, lender.address])).due !== 0) return;
    const amount = await this.part(bps);
    const terms = await this.propose(rank, lender, days, interestBps);
    await giveCash(lender, amount + SPARE_CASH);
    await approve(lender, cash, this.address);
    const name = rank === Rank.Senior ? "lend" : "register";
    const encrypted = await lender.encrypt(this.address, amount);
    const receipt = await lender.send(this.address, vaultAbi, name, [terms, ...encrypted]);
    const { outcome } = events(receipt, this.address, vaultAbi).find((e) => e.name === "OperationRecorded")!.args;
    if ((await lender.read(this.address, outcome))[0] !== 1n) throw new Error(`the loan of ${lender.name} was refused`);
    say(`  ${name} by ${lender.name}`);
  }

  /** An offer that waits for its lender. */
  async offer(lender: Actor, days: number, interestBps: bigint) {
    const time = await now();
    for (let id = Number(await this.get<bigint>("termsCount")) - 1; id >= 0; id--) {
      const terms = await this.get<{ lender: Address; used: boolean; due: number }>("terms", [id]);
      if (terms.lender === lender.address && !terms.used && terms.due > time) return;
    }
    await this.propose(Rank.Senior, lender, days, interestBps);
    say(`  offer to ${lender.name}`);
  }

  async crankUntil(done: () => Promise<boolean>) {
    for (let n = 0; !(await done()); n++) {
      if (n === 100) throw new Error("the vault does not move any more");
      const steps = await crankVault(operator, this.address);
      for (const step of steps) say(`  ${step.name}`);
      if (steps.length === 0) await sleep(local ? 50 : 3_000);
    }
  }
}

async function setShock(bps: number) {
  for (const { address } of deployment.shockFeeds as { address: Address }[]) {
    if (Number(await view<bigint>(address, shockAbi, "shockBps")) === bps) continue;
    await operator.send(address, shockAbi, "setShock", [bps]);
  }
}

/** The first fund whose vault is not sold yet. A borrower has one vault for life. */
async function saleIndex() {
  for (let index = FIRST_SALE; ; index++) {
    const vault = await view<Address>(factory.address, factoryAbi, "vaultOf", [new Actor("fund", index).address]);
    if (BigInt(vault) === 0n || (await view<State>(vault, vaultAbi, "state")) !== State.Settled) return index;
  }
}

/** A real default: prices fall, the shortfall is proven, reported again after the grace period, then the sale opens. */
async function sell(vault: SeededVault) {
  const state = await vault.state();
  if (state === State.ForSale || state === State.Tallied) return;
  const [lender] = seniors as [Actor];
  if (state === State.Open) {
    await setShock(5_000);
    if ((await vault.get<[number]>("alarm"))[0] === 0) await lender.send(vault.address, vaultAbi, "reportShortfall");
    await vault.crankUntil(async () => (await vault.get<[number]>("alarm"))[0] !== 0);
    const [alarmAt] = await vault.get<[number]>("alarm");
    say("  waiting for the grace period");
    await waitUntil(alarmAt + factory.delays.grace + 1);
    await lender.send(vault.address, vaultAbi, "confirmShortfall");
  }
  await vault.crankUntil(async () => (await vault.state()) === State.ForSale);
}

/** A vote lasts a few minutes, so it is asked last. */
async function ask(vault: SeededVault) {
  const exception = await vault.get<{ phase: number; voteEnds: number }>("exception");
  if (exception.phase !== 0) {
    if ((await now()) < exception.voteEnds) return;
    await vault.crankUntil(async () => (await vault.get<{ phase: number }>("exception")).phase === 0);
  }
  if (exception.voteEnds !== 0) await waitUntil(exception.voteEnds + factory.delays.voteCooldown + 1);
  const fee = await vault.fund.encrypt(vault.address, 100n);
  await vault.fund.send(vault.address, vaultAbi, "requestException", [5, (await now()) + 7 * DAY, ...fee]);
  say("  vote asked");
}

for (const actor of [...seniors, outsider]) await giveGas(operator, actor);
await setShock(10_000);

say("Open vault");
const open = await SeededVault.of(OPEN, 2n);
for (const lender of seniors) await open.lend(Rank.Senior, lender, 1_150, 42, 200n);
await open.lend(Rank.Junior, outsider, 1_500, 30, 450n);
await open.offer(seniors[0]!, 42, 180n);

say("Calm vault");
const calm = await SeededVault.of(CALM, 1n);
await calm.lend(Rank.Junior, outsider, 1_000, 30, 300n);
await calm.offer(seniors[0]!, 60, 210n);

say("Vault for sale");
const sold = await SeededVault.of(await saleIndex(), 1n);
try {
  if ((await sold.state()) === State.Open) {
    for (const lender of seniors.slice(0, 4)) await sold.lend(Rank.Senior, lender, 1_550, 42, 200n);
  }
  await sell(sold);
} finally {
  await setShock(10_000);
}

say("Vote");
await ask(open);
console.log(JSON.stringify({ open: open.address, calm: calm.address, sale: sold.address }, null, 2));
process.exit(0);

/**
 * Runs the whole life of a vault with real transactions and checks every result: loans, an outside debt, a refusal,
 * an exception, a fall held by the reserve, then a silent alarm, a default, a sealed-bid sale and the payout by rank.
 * A second vault shows secret declarations of outside debt, one late loan that sells a part of the collateral and leaves
 * the rest alone, and another one paid during the grace period. A third vault borrows by blind tender.
 *
 *   npm run story              on BSC testnet, with the addresses of deployments/97.json
 *   CHAIN_ID=31337 npm run story   on a local node
 *
 * Every transaction is written to deployments/story-<chain>.json. Amounts are fractions of the borrowing capacity at
 * the live prices, so the story does not depend on the day it runs.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type Address, type Hex, type TransactionReceipt } from "viem";
import { abi, Actor, chainId, decryptPublic, deployment, events, local, now, sleep, vaultAbi, view, waitUntil, type Handle } from "./chain.js";
import { crankVault, Rank, State, type Position } from "./crank.js";
import { path } from "./paths.js";
import * as supply from "./supply.js";

const { assetAbi } = supply;
const factory = deployment.factories.demo;
const cash: Address = factory.cash;
const assets: { token: Address; ltv: number[] }[] = factory.assets;
const factoryAbi = abi("FiligraneFactory");
const shockAbi = abi("ShockFeed");

const DONE = 1n;
const NOT_COVERED = 2n;
const PRICE_UNIT = 10n ** 9n;
const BPS = 10_000n;
const part = (value: bigint, bps: number) => (value * BigInt(bps)) / BPS;

// ---------------------------------------------------------------- the record

const log: { chapter: string; step: string; by: string; hash: Hex; result?: string }[] = [];
const vaults: Record<string, Address> = {};
/** Every amount that was sent encrypted. The story tells them so that scan-plaintext.ts can look for them onchain. */
const secrets: { what: string; amount: string }[] = [];
const secret = <T extends bigint[]>(what: string, ...amounts: T): T => (secrets.push(...amounts.map((a) => ({ what, amount: a.toString() }))), amounts);
const FILE = path(`deployments/story-${chainId}.json`);
/** The first chapter of the second half. */
const LATE = "Outside debt, declared in secret";
const TENDER = "Blind tender: three lenders answer in secret";
let chapter = "";

function note(step: string, by: string, hash: Hex, result?: string) {
  log.push({ chapter, step, by, hash, ...(result ? { result } : {}) });
  writeFileSync(FILE, JSON.stringify({ chainId, vaults, secrets, transactions: log }, null, 2) + "\n");
  console.log(`  ${step} (${by})${result ? ` -> ${result}` : ""}  ${hash}`);
}

function begin(title: string) {
  chapter = title;
  console.log(`\n${title}`);
}

// ---------------------------------------------------------------- actors

const operator = new Actor("operator", 0);
const seniors = [2, 3, 4, 5, 6].map((i) => new Actor(`senior ${i - 1}`, i));
const outsider = new Actor("outside lender", 7);
const bidders = [new Actor("bidder 1", 8), new Actor("bidder 2", 9)] as const;

/** A borrower has one vault for life, so each run uses the first accounts that have none. */
async function freshBorrower(name: string, used: Address[]) {
  for (let i = 100; ; i++) {
    const actor = new Actor(name, i);
    if (used.includes(actor.address)) continue;
    if (BigInt(await view<Address>(factory.address, factoryAbi, "vaultOf", [actor.address])) === 0n) return actor;
  }
}

async function giveGas(actor: Actor) {
  const hash = await supply.giveGas(operator, actor, local ? "1" : "0.004");
  if (hash) note(`gas for ${actor.name}`, operator.name, hash);
}

/** A round of a sale lasts five minutes, and a transaction can wait 90 seconds for a cheap validator: money is made ready before. */
let round = false;
/** When a date is near, the usual price is paid at once. */
let hurry = false;
const patience = () => (round || hurry ? 0 : undefined);
const giveCash = (actor: Actor, amount: bigint) => assert(!round, "money is ready before a round opens") ?? supply.giveCash(actor, amount, (step, hash) => note(step, actor.name, hash));
const giveAsset = (actor: Actor, token: Address, amount: bigint) => supply.giveAsset(actor, token, amount, (step, hash) => note(step, actor.name, hash));

const approve = async (actor: Actor, token: Address, vault: Address) =>
  note("let the vault move the token", actor.name, await supply.approve(actor, token, vault));

const balance = async (actor: Actor, token: Address) => {
  const handle = await view<Handle>(token, assetAbi, "confidentialBalanceOf", [actor.address]);
  return BigInt(handle) === 0n ? 0n : (await actor.read(token, handle))[0]!;
};

// ---------------------------------------------------------------- one vault

class Vault {
  constructor(
    readonly address: Address,
    readonly borrower: Actor,
  ) {}

  static async create(name: string, borrower: Actor) {
    const r = await borrower.send(factory.address, factoryAbi, "createVault", [true]);
    const address = events(r, factory.address, factoryAbi)[0]!.args.vault as Address;
    vaults[name] = address;
    note("create a vault", borrower.name, r.transactionHash, address);
    return new Vault(address, borrower);
  }

  get = <T>(name: string, args: unknown[] = []) => view<T>(this.address, vaultAbi, name, args);
  state = () => this.get<State>("state");

  async send(actor: Actor, step: string, name: string, args: unknown[] = []) {
    const r = await actor.send(this.address, vaultAbi, name, args, patience());
    note(step, actor.name, r.transactionHash);
    return r;
  }

  /** An encrypted operation. Its real outcome is decrypted by the actor, then compared with what the story expects. */
  async operate(actor: Actor, step: string, name: string, args: unknown[], amount: bigint, expected: bigint) {
    const encrypted = await actor.encrypt(this.address, ...secret(step, amount));
    const r = await actor.send(this.address, vaultAbi, name, [...args, ...encrypted], patience());
    const { moved, outcome } = await this.outcome(actor, r);
    const label = outcome === DONE ? "done" : outcome === NOT_COVERED ? "refused: coverage" : "refused: amount";
    note(step, actor.name, r.transactionHash, `${label}, moved ${moved}`);
    assert.equal(outcome, expected, step);
    assert.equal(moved, expected === DONE ? amount : 0n, step);
  }

  private async outcome(actor: Actor, receipt: TransactionReceipt) {
    const recorded = events(receipt, this.address, vaultAbi).find((e) => e.name === "OperationRecorded")!;
    const [moved, outcome] = await actor.read(this.address, recorded.args.amount, recorded.args.outcome);
    return { moved: moved!, outcome: outcome! };
  }

  async propose(rank: Rank, lender: Actor, due: number, interestBps: bigint) {
    const encrypted = await this.borrower.encrypt(this.address, ...secret("interest of an offer", interestBps));
    const r = await this.send(this.borrower, `propose terms to ${lender.name}`, "proposeTerms", [rank, lender.address, 0, due, ...encrypted]);
    return events(r, this.address, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId as bigint;
  }

  /** Runs the public steps until `done` is true. Anyone could send these transactions. */
  async crankUntil(done: () => Promise<boolean>) {
    for (let n = 0; !(await done()); n++) {
      assert(n < 100, "the vault does not move any more");
      const steps = await crankVault(operator, this.address, { routine: false });
      for (const step of steps) note(step.name, "anyone", step.hash);
      if (steps.length === 0) await sleep(local ? 50 : 3_000);
    }
  }

  async claim(rank: Rank, lender: Actor) {
    const p = await this.get<Position>("position", [rank, lender.address]);
    return (await lender.read(this.address, p.claim))[0]!;
  }

  async price(i: number) {
    const [price, fresh] = await this.get<[bigint, boolean]>("priceOf", [i]);
    assert(fresh, `the price of asset ${i} is stale`);
    return price;
  }
}

async function setShock(bps: number, title: string) {
  for (const feed of deployment.shockFeeds) {
    const r = await operator.send(feed.address, shockAbi, "setShock", [bps]);
    note(title, operator.name, r.transactionHash);
  }
}

// ---------------------------------------------------------------- chapter 1

async function default_() {
  begin("Setup");
  const fund = await freshBorrower("fund", []);
  for (const actor of [fund, ...seniors, outsider, ...bidders]) await giveGas(actor);
  await setShock(10_000, "real Chainlink price");
  const vault = await Vault.create("default", fund);

  // Everything stays inside the first tier, so the borrowing capacity is a plain sum the script can follow.
  const held = [4n * 10n ** 8n, 100n * 10n ** 6n, 300n * 10n ** 6n];
  const value = async (percent: (i: number) => number) => {
    let sum = 0n;
    for (let i = 0; i < 3; i++) sum += (held[i]! * (await vault.price(i)) * BigInt(percent(i))) / 100n / PRICE_UNIT;
    return sum;
  };
  const capacity = await value((i) => assets[i]!.ltv[0]!);
  const market = () => value(() => 100);

  begin("Encrypted deposit");
  for (let i = 0; i < 3; i++) {
    const token = assets[i]!.token;
    await giveAsset(fund, token, held[i]!);
    await approve(fund, token, vault.address);
    await vault.operate(fund, `deposit asset ${i}`, "deposit", [i], held[i]!, DONE);
  }

  begin("Five rival lenders");
  const due = (await now()) + 30 * 86_400;
  const loan = part(capacity, 1_250);
  const extra = part(capacity, 3_850);
  for (const lender of seniors) {
    await giveCash(lender, lender === seniors[0] ? loan + extra : loan);
    await approve(lender, cash, vault.address);
    const terms = await vault.propose(Rank.Senior, lender, due, 200n);
    await vault.operate(lender, "lend", "lend", [terms], loan, DONE);
  }

  begin("Outside debt, registered with a reserve");
  const outsideLoan = part(capacity, 2_080);
  await giveCash(outsider, outsideLoan);
  await approve(outsider, cash, vault.address);
  const outsideTerms = await vault.propose(Rank.Junior, outsider, due, 300n);
  await vault.operate(outsider, "register an outside loan", "register", [outsideTerms], outsideLoan, DONE);

  begin("A loan too many, then a secret vote");
  const [first] = seniors as [Actor];
  let terms = await vault.propose(Rank.Senior, first, due, 200n);
  await vault.operate(first, "lend above the limit", "lend", [terms], extra, NOT_COVERED);
  const fee = await fund.encrypt(vault.address, ...secret("fee of an exception", 100n));
  await vault.send(fund, "ask for 5 points", "requestException", [5, (await now()) + 7 * 86_400, ...fee]);
  for (const [i, lender] of seniors.entries()) {
    await vault.send(lender, "secret vote", "voteOnException", await lender.encrypt(vault.address, ...secret("lowest fee a lender accepts", BigInt(60 + 10 * i))));
  }
  await vault.crankUntil(async () => (await vault.get<bigint>("coverageThreshold")) === 95n);

  terms = await vault.propose(Rank.Senior, first, due, 200n);
  await vault.operate(first, "same loan, now accepted", "lend", [terms], extra, DONE);
  await approve(fund, cash, vault.address);
  const extraClaim = extra + part(extra, 200);
  await vault.operate(fund, "repay it", "repay", [Rank.Senior, first.address], extraClaim, DONE);

  begin("A fall held by the reserve");
  const books = await vault.get<[Handle[], Handle[], Handle[], Handle]>("books");
  const [senior, reserve] = (await fund.read(vault.address, ...books[2]!)) as [bigint, bigint, bigint];
  // Between these two prices, the collateral alone is short but the reserve makes up for it.
  const live = await value((i) => assets[i]!.ltv[0]!);
  const needed = (senior * 95n) / 100n;
  const held_ = Number(((needed - reserve / 2n) * BPS) / live);
  await setShock(held_, `prices fall by ${(100 - held_ / 100).toFixed(1)}%`);
  await vault.operate(fund, "withdraw during the fall", "withdraw", [0], 1_000_000n, NOT_COVERED);
  await vault.send(seniors[1]!, "private coverage check", "checkCoverage");
  assert.equal((await seniors[1]!.read(vault.address, await vault.get<Handle>("coverage")))[0], 1n, "the reserve holds");

  begin("A deeper fall, then the default");
  for (const bidder of bidders) {
    await giveCash(bidder, await market());
    await approve(bidder, cash, vault.address);
  }
  const deep = Number((senior * 7_750n) / live);
  await setShock(deep, `prices fall by ${(100 - deep / 100).toFixed(1)}%`);
  const newest = async () => {
    const [list, last] = await vault.get<[{ at: number }[], number]>("watches");
    return list[last]!.at;
  };
  await waitUntil((await newest()) + factory.delays.grace / 3 + 1); // so that this answer is kept
  await vault.send(seniors[2]!, "private coverage check", "checkCoverage");
  const answer = await vault.get<Handle>("coverage");
  assert.equal((await seniors[2]!.read(vault.address, answer))[0], 0n, "short, and only the first rank and the fund know");
  await assert.rejects(operator.sdk.decryption.decryptPublicValues([answer]), "the answer is not public");
  // The same answer, published under the masks of its readers: a lender decrypts its mask once, and anyone the number.
  const [count, , checked, word, who, readers] = await vault.get<[number, number, Handle, Handle, Address[], { seat: number; from: number; mask: Handle }[]]>("publishedAnswer");
  const mine = readers[who.indexOf(seniors[2]!.address)]!, [[mask], said] = [await seniors[2]!.read(vault.address, mine.mask), await decryptPublic(operator, word)];
  assert.ok(count > mine.from, "an answer was published since this lender came");
  const bit = ((BigInt(said.values[0]!) ^ mask!) >> BigInt((count - 1 + 28 * mine.seat) % 256)) & 1n;
  // One answer each half hour at most: the last one can still be the check before the fall.
  assert.equal(bit, checked === answer ? 0n : 1n, "the lender reads what was published");
  console.log(`   answer ${count} published, read with the mask of the lender: ${bit ? "covered" : "not covered"}`);
  assert.equal(await vault.state(), State.Open);
  await waitUntil((await newest()) + factory.delays.grace + 1);
  await vault.send(seniors[2]!, "confirm after the grace period", "confirmShortfall");
  await vault.crankUntil(async () => (await vault.state()) === State.ForSale);

  begin("Sealed-bid sale");
  round = true;
  const worth = await market();
  const bids = [part(worth, 9_600), part(worth, 9_000)] as const;
  for (const [i, bidder] of bidders.entries()) {
    await vault.send(seniors[i + 1]!, `invite ${bidder.name}`, "inviteBidder", [bidder.address]);
    const [collateral] = await vault.get<[Handle[]]>("books");
    assert.deepEqual(await bidder.read(vault.address, ...collateral), held, "the bidder reads the collateral");
    await vault.operate(bidder, "sealed bid", "bid", [], bids[i]!, DONE);
  }
  round = false;
  const [, endsAt] = await vault.get<[number, number]>("sale");
  await waitUntil(endsAt + 1);
  await vault.crankUntil(async () => (await vault.state()) === State.Settled);

  begin("Payout by rank");
  const result = await vault.get<[number, number, number, bigint, Handle, bigint[], bigint[], bigint]>("sale");
  const [owed, paid] = [result[5], result[6]];
  console.log("  owed  senior, reserve, junior:", owed.join(", "));
  console.log("  paid  senior, reserve, junior:", paid.join(", "));
  assert.equal(paid[0]! + paid[1]! + paid[2]! + result[7], bids[0] + reserve, "every unit is shared");
  assert.equal(paid[0], owed[0], "senior lenders are paid in full");
  assert(paid[1]! > 0n && paid[1]! < owed[1]!, "the reserve takes the first loss");
  assert.equal(paid[2], 0n, "the junior claim comes last");
  for (const lender of seniors) {
    const claim = await vault.claim(Rank.Senior, lender);
    await collect(vault, lender, Rank.Senior, claim);
  }
  await collect(vault, outsider, Rank.Reserve, paid[1]!);

  const settled = () => vault.get<{ settled: boolean }>("bidOf", [1, bidders[1].address]);
  const won = () => vault.get<{ settled: boolean }>("bidOf", [1, bidders[0].address]);
  await vault.crankUntil(async () => (await settled()).settled && (await won()).settled);
  assert((await balance(bidders[1], cash)) >= bids[1], "the losing bid is refunded");
  for (let i = 0; i < 3; i++) {
    assert((await balance(bidders[0], assets[i]!.token)) >= held[i]!, "the winner has the collateral");
  }
  await setShock(10_000, "real Chainlink price");
}

async function collect(vault: Vault, lender: Actor, rank: Rank, expected: bigint) {
  const before = await balance(lender, cash);
  await vault.send(lender, `collect as ${Rank[rank]!.toLowerCase()}`, "collect", [rank]);
  assert.equal((await balance(lender, cash)) - before, expected, `payout of ${lender.name}`);
}

// ---------------------------------------------------------------- chapter 2

async function late() {
  begin(LATE);
  const [first, second, third, fourth] = seniors as [Actor, Actor, Actor, Actor];
  const fund = await freshBorrower("second fund", []);
  for (const actor of [fund, first, second, third, fourth, ...bidders]) await giveGas(actor);
  const vault = await Vault.create("part", fund);
  const token = assets[0]!.token;
  const held = 10n ** 8n;
  await giveAsset(fund, token, held);
  await approve(fund, token, vault.address);
  await vault.operate(fund, "deposit asset 0", "deposit", [0], held, DONE);
  const worth = async (units: bigint) => (units * (await vault.price(0))) / PRICE_UNIT;
  const value = await worth(held);
  let due = 0;
  const lend = async (lender: Actor, bps: number, ends: number | "in seven minutes", step: string, expected: bigint) => {
    const amount = part(value, bps);
    await giveCash(lender, amount);
    await approve(lender, cash, vault.address);
    hurry = typeof ends === "string";
    due = typeof ends === "string" ? (await now()) + 420 : ends;
    const terms = await vault.propose(Rank.Senior, lender, due, 0n);
    await vault.operate(lender, step, "lend", [terms], amount, expected);
    hurry = false;
    return amount;
  };
  const declare = async (lender: Actor, debt: number, maximum: number, step: string) =>
    vault.send(lender, step, "declareDebt", await lender.encrypt(vault.address, ...secret("declared debt and maximum", part(value, debt), part(value, maximum))));
  const month = (await now()) + 30 * 86_400;
  const others = await lend(second, 2_000, month, "lend", DONE);
  await vault.send(fund, "admit a lender", "admitLender", [Rank.Senior, third.address]);
  await declare(third, 3_000, 5_400, "declare outside debt and a maximum");
  // 20% in the vault, 30% declared, 5% more: above the maximum of 54%.
  await lend(third, 500, month, "lend above its own maximum", NOT_COVERED);
  await declare(third, 3_000, 9_000, "declare a higher maximum");
  await lend(third, 500, month, "the same loan, under the maximum", DONE);
  const declared = await vault.get<{ debt: Handle; maximum: Handle }>("declarationOf", [third.address]);
  assert.equal((await fund.read(vault.address, declared.debt))[0], part(value, 3_000), "the fund reads what is said about it");
  await assert.rejects(second.sdk.decryption.decryptValues([{ encryptedValue: declared.debt, contractAddress: vault.address }]), "a rival does not");

  begin("One late loan sells a part, not everything");
  for (const bidder of bidders) {
    await giveCash(bidder, await worth(held));
    await approve(bidder, cash, vault.address);
  }
  const loan = await lend(first, 1_500, "in seven minutes", "lend", DONE);
  await waitUntil(due + factory.delays.grace + 1);
  const before = await balance(first, cash);
  await vault.send(first, "ask for the verdict on a late loan", "confirmOverdue", [Rank.Senior]);
  await vault.crankUntil(async () => (await vault.state()) === State.ForSale);
  const [inPart, , lot] = await vault.get<[boolean, Handle, Handle[]]>("lot");
  assert(inPart, "a part is enough");
  round = true;
  const quarter = held / 4n;
  const bids = [part(await worth(quarter), 9_400), part(await worth(quarter), 9_000)] as const;
  const had = await balance(bidders[0], token);
  for (const [i, bidder] of bidders.entries()) {
    const by = [second, fund][i]!;
    await vault.send(by, `invite ${bidder.name}`, "inviteBidder", [bidder.address]);
    assert.equal((await bidder.read(vault.address, lot[0]!))[0], quarter, "the bidder reads the part for sale");
    await vault.operate(bidder, "sealed bid for a part", "bid", [], bids[i]!, DONE);
  }
  round = false;
  const [number, endsAt] = await vault.get<[number, number]>("sale");
  await waitUntil(endsAt + 1);
  await vault.crankUntil(async () => (await vault.state()) === State.Open);
  assert(await vault.get<boolean>("soldInPart", [number]), "the part is sold");
  assert.equal((await balance(first, cash)) - before, loan, "the late lender is paid in full");
  assert.equal(await vault.claim(Rank.Senior, second), others, "the other loans have not moved");
  const books = await vault.get<[Handle[], Handle[], Handle[], Handle]>("books");
  assert.deepEqual(await fund.read(vault.address, books[0][0]!, books[3]), [held - quarter, bids[0] - loan], "the rest belongs to the fund");
  const paid = async (bidder: Actor) => (await vault.get<{ settled: boolean }>("bidOf", [number, bidder.address])).settled;
  await vault.crankUntil(async () => (await paid(bidders[0])) && (await paid(bidders[1])));
  assert.equal((await balance(bidders[0], token)) - had, quarter, "the winner has the part");
  await vault.operate(fund, "take the surplus of the sale", "withdrawCash", [], bids[0] - loan, DONE);

  begin("Missed due date, paid during the grace period");
  await approve(fund, cash, vault.address);
  const small = await lend(fourth, 1_000, "in seven minutes", "lend", DONE);
  const repayment = await fund.encrypt(vault.address, ...secret("repay during the grace period", small));
  await waitUntil(due + 1);
  hurry = true;
  const repaid = await vault.send(fund, "repay during the grace period", "repay", [Rank.Senior, fourth.address, ...repayment]);
  hurry = false;
  const recorded = events(repaid, vault.address, vaultAbi).find((e) => e.name === "OperationRecorded")!;
  assert.equal((await fund.read(vault.address, recorded.args.outcome))[0], DONE);
  await waitUntil(due + factory.delays.grace + 1);
  await vault.send(fourth, "ask for a verdict on a paid loan", "confirmOverdue", [Rank.Senior]);
  await vault.crankUntil(async () => (await vault.state()) === State.Open);
  assert((await vault.get<number>("refusedAt", [fourth.address, true])) > 0, "the answer is no");
  await vault.send(fund, "ask to close the empty position", "requestClose", [Rank.Senior, fourth.address]);
  await vault.crankUntil(async () => !(await vault.get<Position>("position", [Rank.Senior, fourth.address])).admitted);
}

// ---------------------------------------------------------------- chapter 3

async function tender() {
  begin(TENDER);
  const [first, second, third] = seniors as [Actor, Actor, Actor];
  const lenders = [first, second, third];
  const fund = await freshBorrower("third fund", []);
  for (const actor of [fund, ...lenders]) await giveGas(actor);
  const vault = await Vault.create("tender", fund);
  const token = assets[0]!.token;
  const held = 10n ** 8n;
  await giveAsset(fund, token, held);
  await approve(fund, token, vault.address);
  await vault.operate(fund, "deposit asset 0", "deposit", [0], held, DONE);
  const value = (held * (await vault.price(0))) / PRICE_UNIT;
  for (const lender of lenders) {
    await vault.send(fund, "admit a lender", "admitLender", [Rank.Senior, lender.address]);
    await giveCash(lender, value);
    await approve(lender, cash, vault.address);
  }
  type Round = { phase: number; closesAt: number; complete: boolean; lent: Handle };
  const due = (await now()) + 30 * 86_400;
  const open = async (asked: number, rate: bigint) => {
    const sealed = await fund.encrypt(vault.address, ...secret("sum and highest rate of a tender", part(value, asked), rate));
    await vault.send(fund, "open a tender", "openTender", [due, (await now()) + 1_800, ...sealed]);
    return vault.get<number>("tenderRound");
  };
  /** Offers, the count, the refunds: the same transactions whatever the result. */
  const answer = async (round: number, offers: [bigint, bigint][]) => {
    const before = await Promise.all(lenders.map((l) => vault.claim(Rank.Senior, l).catch(() => 0n)));
    for (const [i, lender] of lenders.entries()) {
      const [amount, rate] = offers[i]!, sealed = await lender.encrypt(vault.address, ...secret("offer in a tender: sum, rate, least", amount, rate, 0n));
      await vault.send(lender, "secret offer", "offerLoan", [round, true, ...sealed]);
    }
    const { complete, closesAt } = await vault.get<Round>("tender", [round]);
    assert(complete, "every admitted lender has answered");
    await waitUntil(closesAt); // a few seconds after the last offer
    const back = async () => (await Promise.all(lenders.map((l) => vault.get<{ refunded: boolean }>("tenderOffer", [round, l.address])))).every((o) => o.refunded);
    await vault.crankUntil(back);
    return Promise.all(lenders.map(async (l, i) => (await vault.claim(Rank.Senior, l)) - before[i]!));
  };
  const withInterest = (sum: bigint, bps: bigint) => sum + (sum * bps) / 10_000n;
  const paid = await balance(fund, cash), tens = (n: number) => part(value, n * 1_000);

  // 5 tenths are asked. The second lender is the cheapest, the first one fills what is left, the third one lends nothing.
  const lent = await answer(await open(5_000, 500n), [[tens(3), 300n], [tens(4), 200n], [tens(4), 400n]]);
  assert.equal(lent[1], withInterest(tens(4), 200n), "the lowest rate is served first");
  assert.equal(lent[0], withInterest(part(value, 5_000) - tens(4), 300n), "the next one lends what is left, at its own rate");
  assert.equal(lent[2], 0n, "the highest rate lends nothing");
  assert.equal((await balance(fund, cash)) - paid, part(value, 5_000), "the fund receives what it asked");
  const { lent: sum } = await vault.get<Round>("tender", [1]);
  for (const who of [fund, ...lenders]) await assert.rejects(who.sdk.decryption.decryptValues([{ encryptedValue: sum, contractAddress: vault.address }]), "nobody reads what would have been lent");

  begin("A tender above the limit: nobody lends, and nobody else can tell");
  const none = await answer(await open(5_000, 500n), [[tens(3), 300n], [tens(4), 200n], [tens(4), 400n]]);
  assert.deepEqual(none, [0n, 0n, 0n], "all or nothing");
  assert.equal((await balance(fund, cash)) - paid, part(value, 5_000), "the fund receives nothing more");
}

const only = process.argv[2]; // `default`, `late` or `tender`, to run one part. The others stay as they are recorded
if (only === "tender" && existsSync(FILE)) {
  const before: { vaults: typeof vaults; secrets: typeof secrets; transactions: typeof log } = JSON.parse(readFileSync(FILE, "utf8"));
  const end = before.transactions.findIndex((t) => t.chapter === TENDER);
  log.push(...before.transactions.slice(0, end < 0 ? undefined : end));
  Object.assign(vaults, before.vaults);
  secrets.push(...before.secrets);
}
if (only === "late" && existsSync(FILE)) {
  const before: { vaults: typeof vaults; secrets: typeof secrets; transactions: typeof log } = JSON.parse(readFileSync(FILE, "utf8"));
  const end = before.transactions.findIndex((t) => t.chapter === LATE);
  log.push(...before.transactions.slice(0, end < 0 ? undefined : end));
  Object.assign(vaults, before.vaults);
  secrets.push(...before.secrets);
}
if (!only || only === "default") await default_();
if (!only || only === "late") await late();
if (!only || only === "tender") await tender();
console.log(`\nEvery check passed: ${log.length} transactions.`);
process.exit(0);

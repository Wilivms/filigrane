/**
 * What a visitor of the site must always find, and the work that keeps it there:
 *   - a vote in progress: three vaults take turns, because one vault may ask only every ten minutes;
 *   - a sale in progress: nobody bids, so the crank opens one round after another.
 *     These two only exist while somebody visits the site (see wake.ts), and open within seconds of a visit;
 *   - an offer that can be accepted;
 *   - an open and covered vault with five first-rank loans of different sizes, where outside debt is declared in secret.
 *     The home and Attack pages use it, and three public viewer keys can read it (see viewers.ts).
 *
 * Nothing is kept in memory that matters: each task reads the chain and does what is missing. The program can
 * therefore stop at any point and start again.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import { abi, Actor, archive, chainId, decryptPublic, deployment, events, local, now, vaultAbi, view, ZERO_HANDLE, type Handle } from "./chain.js";
import { log, Rank, State, type Position } from "./crank.js";
import { path } from "./paths.js";
import { approve, giveAsset, giveCash, giveGas } from "./supply.js";
import { renewViewers, viewersReady } from "./viewers.js";

const factory = deployment.factories.demo;
const cash: Address = factory.cash;
const assets: { token: Address; ltv: number[]; tiers: string[]; floor: string }[] = factory.assets;
const { voteCooldown, grace }: Record<"voteCooldown" | "grace", number> = factory.delays;
const factoryAbi = abi("FiligraneFactory");
const shockAbi = abi("ShockFeed");

// Fixed accounts of the test phrase, so that a second run finds the vaults of the first.
const OPEN = 400;
const CALM = 401;
const VOTES = [410, 411, 412];
const FIRST_SALE = 500;
export const operator = new Actor("operator", 0);
/** Two accounts of their own, so that the demo never waits behind a visitor or a transfer. */
export const demoCrank = new Actor("demo crank", 20);
export const auctioneer = new Actor("auctioneer", 21);
const seniors = [2, 3, 4, 5, 6].map((i) => new Actor(`senior ${i - 1}`, i));
const outsider = new Actor("outside lender", 7);

const DAY = 86_400;
const HELD = [4n * 10n ** 8n, 100n * 10n ** 6n, 300n * 10n ** 6n]; // inside the first haircut tier
const SPARE_CASH = 60_000n * 10n ** 6n; // so that a lender can still act on the site
/** A loan or an offer is replaced this long before its due date. */
export const RENEW_BEFORE = Number(process.env.RENEW_BEFORE_DAYS ?? 5) * DAY;
/** The next vote opens this long before the last one ends. */
const OVERLAP = 40;
/** A request for a vote waits this long for a cheap validator, in milliseconds. */
const VOTE_PATIENCE = 18_000;
/** Part of the limit in use above which the fund adds collateral, in percent. */
const FULL = 80n;

/** The encrypted fee of each vote vault, made in advance by fees.ts. */
export const FEES_FILE = path(`deployments/fees-${chainId}.json`);
export const savedFees = (): Record<Address, Hex[]> => (existsSync(FEES_FILE) ? JSON.parse(readFileSync(FEES_FILE, "utf8")) : {});
const fees = savedFees();

interface LoanSpec {
  rank: Rank.Senior | Rank.Junior;
  lender: Actor;
  bps: number;
  days: number;
  interestBps: bigint;
  /** Declared in secret: lent elsewhere, and the most total debt this lender accepts. In thousands of dollars. */
  declares?: [bigint, bigint];
}
interface TermsView {
  lender: Address;
  rank: Rank;
  used: boolean;
  due: number;
}
interface ExceptionView {
  phase: number;
  voteEnds: number;
}

class DemoVault {
  private funded = false;

  constructor(
    readonly address: Address,
    readonly fund: Actor,
    readonly scale: bigint,
    readonly loans: LoanSpec[],
  ) {}

  /** Finds the vault of this account, or creates it. */
  static async of(index: number, scale: bigint, loans: LoanSpec[], declarations = false) {
    const fund = new Actor("fund", index);
    let address = await view<Address>(factory.address, factoryAbi, "vaultOf", [fund.address]);
    if (BigInt(address) === 0n) {
      await giveGas(operator, fund, local ? "1" : "0.002");
      const receipt = await fund.send(factory.address, factoryAbi, "createVault", [declarations]);
      address = events(receipt, factory.address, factoryAbi)[0]!.args.vault as Address;
      log(address, "vault created");
    }
    return new DemoVault(address, fund, scale, loans);
  }

  get = <T>(name: string, args: unknown[] = []) => view<T>(this.address, vaultAbi, name, args);
  state = () => this.get<State>("state");
  position = (rank: Rank, lender: Actor) => this.get<Position>("position", [rank, lender.address]);
  private act = async (actor: Actor, name: string, args: unknown[] = [], patience?: number) => {
    const receipt = await actor.send(this.address, vaultAbi, name, args, patience);
    log(this.address, `${name} by ${actor.name}`, receipt.transactionHash);
    return receipt;
  };
  /** The transaction succeeds even if the amount is refused, so the outcome is decrypted. */
  private async mustSucceed(actor: Actor, name: string, args: unknown[]) {
    const receipt = await this.act(actor, name, args);
    const { outcome } = events(receipt, this.address, vaultAbi).find((e) => e.name === "OperationRecorded")!.args;
    if ((await actor.read(this.address, outcome))[0] !== 1n) throw new Error(`${name} by ${actor.name} was refused`);
  }

  private async deposit(asset: number, units: bigint) {
    const { token } = assets[asset]!;
    await giveAsset(this.fund, token, units);
    await approve(this.fund, token, this.address);
    await this.act(this.fund, "deposit", [asset, ...(await this.fund.encrypt(this.address, units))]);
  }

  /** The deposits are the first operations of the vault, so their number tells where a stopped run left off. */
  private async firstDeposits() {
    if (this.funded) return;
    for (let i = Number(await this.get<bigint>("operationsCount")); i < HELD.length; i++) {
      await this.deposit(i, HELD[i]! * this.scale);
    }
    this.funded = true;
  }

  /** A share of what the first deposits let the fund borrow now, in whole thousands of dollars. */
  private async part(bps: number) {
    let capacity = 0n;
    for (let i = 0; i < HELD.length; i++) {
      const [price] = await this.get<[bigint]>("priceOf", [i]);
      capacity += (HELD[i]! * this.scale * price * BigInt(assets[i]!.ltv[0]!)) / 100n / 10n ** 9n;
    }
    const thousand = 1_000n * 10n ** 6n;
    return ((capacity * BigInt(bps)) / 10_000n / thousand) * thousand;
  }

  /** Offers still open to this lender, by number. */
  private async offersTo(rank: Rank, lender: Actor) {
    const count = Number(await this.get<bigint>("termsCount"));
    const all = await Promise.all(Array.from({ length: count }, (_, id) => this.get<TermsView>("terms", [id])));
    return all.flatMap((t, id) => (t.lender === lender.address && t.rank === rank && !t.used ? [{ ...t, id }] : []));
  }

  /** An offer the lender can accept for a while. Offers that no longer fit are cancelled. */
  private async offerTo({ rank, lender, days, interestBps }: Omit<LoanSpec, "bps">): Promise<number> {
    const [time, { due }, offers] = await Promise.all([now(), this.position(rank, lender), this.offersTo(rank, lender)]);
    // All the loans of a lender in a vault share one due date, so an offer with another date could not be accepted.
    const fits = (t: TermsView) => t.due - time > RENEW_BEFORE && (due === 0 || t.due === due);
    for (const t of offers) if (!fits(t)) await this.act(this.fund, "cancelTerms", [t.id]);
    const ready = offers.find(fits);
    if (ready) return ready.id;
    const encrypted = await this.fund.encrypt(this.address, interestBps);
    const terms = [rank, lender.address, 0, due || time + days * DAY, ...encrypted];
    const receipt = await this.act(this.fund, "proposeTerms", terms);
    return Number(events(receipt, this.address, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId);
  }

  /** Repays a loan close to its due date and closes the position, so that a new one can start. */
  private async close(rank: Rank, lender: Actor, p: Position) {
    const reserve = rank === Rank.Junior;
    const [claim] = p.claim === ZERO_HANDLE ? [0n] : await this.fund.read(this.address, p.claim);
    if (claim! > 0n) {
      await giveCash(this.fund, claim!);
      await approve(this.fund, cash, this.address);
      const encrypted = await this.fund.encrypt(this.address, claim!);
      await this.mustSucceed(this.fund, "repay", [rank, lender.address, ...encrypted]);
    }
    if (reserve) await this.act(this.fund, "releaseReserve", [lender.address]);
    await this.act(this.fund, "requestClose", [rank, lender.address]);
    const { closeCheck } = await this.position(rank, lender);
    if (closeCheck !== ZERO_HANDLE) {
      const { values, proof } = await decryptPublic(this.fund, closeCheck);
      // The crank reads the same answer and may bring it first.
      await this.act(this.fund, "closePosition", [rank, lender.address, values[0], proof]).catch(() => {});
    }
    if ((await this.position(rank, lender)).due !== 0) throw new Error(`the position of ${lender.name} is not closed`);
  }

  /** Makes sure that this loan exists and is not close to its due date. */
  private async loan(spec: LoanSpec) {
    const { rank, lender } = spec;
    const p = await this.position(rank, lender);
    if (p.due !== 0 && p.due - (await now()) > RENEW_BEFORE) return;
    await Promise.all([giveGas(operator, lender), giveGas(operator, this.fund)]);
    if (p.due !== 0) await this.close(rank, lender, p);
    const amount = await this.part(spec.bps);
    const terms = await this.offerTo(spec);
    await giveCash(lender, amount + SPARE_CASH);
    await approve(lender, cash, this.address);
    const encrypted = await lender.encrypt(this.address, amount);
    await this.mustSucceed(lender, rank === Rank.Senior ? "lend" : "register", [terms, ...encrypted]);
  }

  /** Makes sure that the declaration of this lender exists and is not close to its end. */
  private async declaration({ lender, declares }: LoanSpec) {
    if (!declares) return;
    const { until } = await this.get<{ until: number }>("declarationOf", [lender.address]);
    if (until - (await now()) > RENEW_BEFORE) return;
    await giveGas(operator, lender);
    const [debt, maximum] = declares.map((thousands) => thousands * 1_000n * 10n ** 6n) as [bigint, bigint];
    await this.act(lender, "declareDebt", await lender.encrypt(this.address, debt, maximum));
  }

  /** Senior debt and limit, computed like the contract. Only the fund can read these amounts. */
  private async books() {
    const [held, outside, debt] = await this.get<[Handle[], Handle[], Handle[], Handle]>("books");
    const handles = [...held, ...outside, debt[Rank.Senior]!];
    const known = handles.filter((h) => h !== ZERO_HANDLE);
    const clear = new Map((await this.fund.read(this.address, ...known)).map((v, i) => [known[i], v]));
    const at = (h: Handle) => clear.get(h) ?? 0n;
    const min = (a: bigint, b: bigint) => (a < b ? a : b);
    let limit = 0n;
    for (const [i, { ltv, tiers, floor }] of assets.entries()) {
      const [price] = await this.get<[bigint]>("priceOf", [i]);
      const weight = (units: bigint) =>
        min(units, BigInt(tiers[0]!)) * BigInt(ltv[0]! - ltv[1]!) +
        min(units, BigInt(tiers[1]!)) * BigInt(ltv[1]! - ltv[2]!) +
        min(units, BigInt(tiers[2]!)) * BigInt(ltv[2]!);
      const other = at(outside[i]!);
      const base = other > BigInt(floor) ? other : BigInt(floor);
      limit += ((weight(base + at(held[i]!)) - weight(base)) * price) / 100n / 10n ** 9n;
    }
    return { limit, debt: at(debt[Rank.Senior]!) };
  }

  async covered() {
    const { limit, debt } = await this.books();
    return debt <= limit;
  }

  /** Prices are real, so they can fall. The fund adds a quarter of its first deposits while the limit is nearly used. */
  async cover() {
    for (let n = 0; n < 6; n++) {
      const { limit, debt } = await this.books();
      if (debt * 100n <= limit * FULL) return;
      await giveGas(operator, this.fund);
      for (const [i, units] of HELD.entries()) await this.deposit(i, (units * this.scale) / 4n);
    }
  }

  async upkeep() {
    if ((await this.state()) !== State.Open) return;
    await this.firstDeposits();
    if ((await this.get<ExceptionView>("exception")).phase !== 0) return; // loans wait for the end of a vote
    for (const spec of this.loans) await this.loan(spec);
    for (const spec of this.loans) await this.declaration(spec);
  }

  async standingOffer(lender: Actor, days: number, interestBps: bigint) {
    await giveGas(operator, this.fund);
    await this.offerTo({ rank: Rank.Senior, lender, days, interestBps });
  }

  async hasOffer() {
    const [time, state, { phase }, count] = await Promise.all([
      now(),
      this.state(),
      this.get<ExceptionView>("exception"),
      this.get<bigint>("termsCount"),
    ]);
    if (state !== State.Open || phase !== 0) return false;
    const all = await Promise.all(Array.from({ length: Number(count) }, (_, id) => this.get<TermsView>("terms", [id])));
    const open = all.filter((t) => !t.used && t.due > time);
    const dues = await Promise.all(open.map((t) => this.get<Position>("position", [t.rank, t.lender])));
    return open.some((t, i) => dues[i]!.due === 0 || dues[i]!.due === t.due);
  }

  /** First-rank loans that are not due yet, and the first due date among all loans. */
  async lent() {
    const time = await now();
    const list = await Promise.all(this.loans.map(({ rank, lender }) => this.position(rank, lender)));
    const seniorLoans = list.filter((p, i) => this.loans[i]!.rank === Rank.Senior && p.due > time).length;
    return { seniorLoans, firstDue: Math.min(...list.map((p) => p.due)) };
  }

  /** Asks for a vote if this vault may. */
  async ask(time: number, patience: number) {
    if (!(await this.mayAsk(time))) return false;
    await giveGas(operator, this.fund);
    const fee = (fees[this.address] ??= await this.fund.encrypt(this.address, 100n));
    await this.act(this.fund, "requestException", [5, time + 7 * DAY, ...fee], patience);
    return true;
  }

  async mayAsk(time: number) {
    const [state, e, { seniorLoans, firstDue }] = await Promise.all([
      this.state(),
      this.get<ExceptionView>("exception"),
      this.lent(),
    ]);
    if (state !== State.Open || e.phase !== 0 || time < e.voteEnds + voteCooldown) return false;
    return seniorLoans >= 4 && firstDue - time > RENEW_BEFORE; // else left free for its renewal
  }

  /**
   * One step of a real default: a private check, then the public verdict after the grace period. The crank brings the
   * proof. Prices must have fallen before. A check older than the fall makes the verdict say no: the next step then
   * waits for a grace period and starts again.
   */
  async sell() {
    const [lender] = seniors as [Actor];
    const [time, [list, last], refusedAt] = await Promise.all([
      now(),
      this.get<[{ at: number }[], number]>("watches"),
      this.get<number>("refusedAt", [lender.address, false]),
    ]);
    const age = time - list[last]!.at;
    if (age > 2 * grace) await this.act(lender, "checkCoverage");
    else if (age > grace && time > refusedAt + grace) await this.act(lender, "confirmShortfall");
  }
}

const five = (bps: number, days: number): LoanSpec[] =>
  seniors.map((lender) => ({ rank: Rank.Senior as const, lender, bps, days, interestBps: 200n }));

/** Five rivals with their own amount, rate and outside loan: what one of them reads is not what the others read. */
const rivals = (days: number): LoanSpec[] =>
  (
    [
      [1_600, 180n, 40n],
      [900, 240n, 95n],
      [1_350, 200n, 0n],
      [700, 260n, 150n],
      [1_150, 210n, 20n],
    ] as const
  ).map(([bps, interestBps, elsewhere], i) => ({ rank: Rank.Senior as const, lender: seniors[i]!, bps, days, interestBps, declares: [elsewhere, 5_000n] }));

/** Does every job in order, even if one fails, then reports the first failure. */
async function each(jobs: (() => Promise<unknown>)[]) {
  const errors: unknown[] = [];
  for (const job of jobs) await job().catch((error) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}

export interface Check {
  name: string;
  ok: boolean;
}

export class Demo {
  private constructor(
    readonly open: DemoVault,
    readonly calm: DemoVault,
    readonly votes: DemoVault[],
    private sale: DemoVault,
  ) {}

  static async load() {
    const outside = (bps: number, interestBps: bigint): LoanSpec => ({ rank: Rank.Junior, lender: outsider, bps, days: 60, interestBps });
    const open = await DemoVault.of(OPEN, 2n, [...rivals(60), { ...outside(1_500, 450n), declares: [60n, 5_000n] }], true);
    const calm = await DemoVault.of(CALM, 1n, [outside(1_000, 300n)]);
    const votes: DemoVault[] = [];
    for (const index of VOTES) votes.push(await DemoVault.of(index, 1n, five(1_150, 180).slice(0, 4)));
    return new Demo(open, calm, votes, await Demo.nextSale());
  }

  /** The first fund whose vault is not sold yet. A borrower has one vault for life. */
  private static async nextSale() {
    for (let index = FIRST_SALE; ; index++) {
      const vault = await DemoVault.of(index, 1n, five(1_550, 60).slice(0, 4));
      if ((await vault.state()) !== State.Settled) return vault;
    }
  }

  addresses = () => ({
    open: this.open.address,
    calm: this.calm.address,
    votes: this.votes.map((v) => v.address),
    sale: this.sale.address,
    /** Accounts of the open vault that the page can read as. Lender A and Lender B are rivals in it. */
    readers: Object.fromEntries(Object.entries(this.readers()).map(([role, actor]) => [role, actor.address])),
  });

  /** Every vault of the demo. The site and the server treat the others as made by visitors. */
  vaults = () => [this.open, this.calm, ...this.votes, this.sale].map((v) => v.address);

  /** Keeps one vote in progress. The next vault starts a little before the end of the last vote. */
  async keepVote() {
    const [time, ...list] = await Promise.all([now(), ...this.votes.map((v) => v.get<ExceptionView>("exception"))]);
    const lastEnd = Math.max(...list.map((e) => (e.phase === 1 ? e.voteEnds : 0)));
    if (lastEnd - time > OVERLAP) return;
    // The vault that rested the longest goes first.
    const order = this.votes.map((v, i) => ({ v, ended: list[i]!.voteEnds })).sort((a, b) => a.ended - b.ended);
    // With no vote open, a visitor is waiting for this one: the usual price is paid at once.
    for (const { v } of order) if (await v.ask(time, lastEnd > time ? VOTE_PATIENCE : 0)) return;
  }

  /** Opens the next round as soon as one ends, so that the sale is almost never closed. */
  async keepRound() {
    const [time, state, [, endsAt]] = await Promise.all([now(), this.sale.state(), this.sale.get<[number, number]>("sale")]);
    if (state !== State.ForSale || time < endsAt) return;
    const receipt = await auctioneer.send(this.sale.address, vaultAbi, "tallyBids", [], 0);
    log(this.sale.address, "tallyBids by auctioneer", receipt.transactionHash);
  }

  /** Loans, offers and the sale. */
  async upkeep() {
    if ((await this.sale.state()) === State.Settled) this.sale = await Demo.nextSale();
    const selling = await this.keepSale();
    if (selling) return; // prices are low for a few minutes: no loan can be taken
    await each([
      () => this.open.upkeep(),
      () => this.open.standingOffer(seniors[0]!, 60, 180n),
      () => this.calm.upkeep(),
      () => this.calm.standingOffer(seniors[0]!, 60, 210n),
      ...this.votes.map((v) => () => v.upkeep()),
      () => renewViewers(this.open.address, this.readers()),
    ]);
  }

  /** Lender A, Lender B and the fund of the home page: each one lets a public key read what it reads. */
  readers = () => ({ lenderA: seniors[0]!, lenderB: seniors[1]!, fund: this.open.fund });

  cover = async () => {
    if (await this.isShocked()) return;
    await each([this.open, ...this.votes].map((v) => () => v.cover()));
  };

  /** True while prices have to stay low. The shock is read from the chain, so a stopped run cannot leave it on. */
  private async keepSale() {
    let state = await this.sale.state();
    if (state === State.Open && (await this.sale.lent()).seniorLoans < 4) {
      await this.setShock(10_000);
      await this.sale.upkeep();
    }
    const falling = state === State.Open || state === State.Confirming;
    await this.setShock(falling ? 5_000 : 10_000);
    if (state === State.Open) await this.sale.sell();
    return falling;
  }

  private feeds = () => (deployment.shockFeeds as { address: Address }[]).map((f) => f.address);
  private isShocked = async () =>
    (await Promise.all(this.feeds().map((f) => view<bigint>(f, shockAbi, "shockBps")))).some((bps) => Number(bps) !== 10_000);
  private async setShock(bps: number) {
    for (const feed of this.feeds()) {
      if (Number(await view<bigint>(feed, shockAbi, "shockBps")) !== bps) await operator.send(feed, shockAbi, "setShock", [bps]);
    }
  }

  /** What a visitor finds right now. No amount is in the answers. While the demo sleeps, a vote and a sale only have to be ready. */
  async checks(awake = true): Promise<Check[]> {
    const time = await now();
    const ask = async (name: string, test: () => Promise<boolean>): Promise<Check> => ({ name, ok: await test().catch(() => false) });
    return Promise.all([
      ask(awake ? "a vote is open" : "a vote can open", async () => {
        const list = await Promise.all(this.votes.map((v) => v.get<ExceptionView>("exception")));
        if (list.some((e) => e.phase === 1 && e.voteEnds > time)) return true;
        return !awake && (await Promise.all(this.votes.map((v) => v.mayAsk(time)))).some(Boolean);
      }),
      ask(awake ? "a sale is open" : "a sale can open", async () => {
        const [state, [, endsAt]] = await Promise.all([this.sale.state(), this.sale.get<[number, number]>("sale")]);
        return state === State.ForSale && (!awake || endsAt > time);
      }),
      ask("an offer can be accepted", async () => (await this.calm.hasOffer()) || (await this.open.hasOffer())),
      ask("the attacked vault is open with four first-rank loans", async () => {
        const [state, { seniorLoans }] = await Promise.all([
          this.open.state(),
          this.open.lent(),
        ]);
        return state === State.Open && seniorLoans >= 4;
      }),
      ask("the page can read as Lender A, Lender B and the fund", () => viewersReady(this.open.address, this.readers())),
      ask("prices are real", async () => !(await this.isShocked())),
    ]);
  }

  /** Slower: the fund decrypts its books. */
  covered = () => this.open.covered();

  /** The Attack page reads two transactions of the recorded story. Nodes can forget old ones. */
  async storyIsReadable(hashes: Handle[]) {
    const list = await Promise.all(hashes.map((hash) => archive.getTransactionReceipt({ hash }).catch(() => null)));
    return list.every((r) => r !== null);
  }
}

/**
 * Does every step that anyone may do, so that a user never waits for one: tallies, KMS proofs, refunds.
 * It holds no special right. If it stops, any other address can run it.
 *
 *   npm run crank            loops over every vault of both factories (npm run keep also keeps the demo alive)
 *   npm run crank -- --once  one pass, then exits
 */
import { pathToFileURL } from "node:url";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { abi, Actor, costOf, decryptPublic, deployment, now, Reverted, sleep, vaultAbi, view, ZERO_HANDLE, type Handle } from "./chain.js";
import { OverBudget, type Budget } from "./budget.js";

export enum State {
  Open,
  Confirming,
  ForSale,
  Tallied,
  Settled,
}
enum Phase {
  None,
  Voting,
  Tallying,
  Crediting,
}
export enum Rank {
  Senior,
  Reserve,
  Junior,
}
const REPAY = 4;
const RELEASE = 5;

enum TenderPhase {
  None,
  Open,
  Decided,
  Ended,
}

export interface Position {
  admitted: boolean;
  asset: number;
  due: number;
  claim: Handle;
  reserve: Handle;
  outside: Handle;
  closeCheck: Handle;
}

/** Sold vaults with nothing left to do. */
const finished = new Set<Address>();

/** The crank has its own key. Without one, the first account of the test phrase does the work. */
export const crankActor = () => {
  const key = process.env.CRANK_KEY as Hex | undefined;
  return new Actor("crank", key ? privateKeyToAccount(key) : 0);
};

/** Answers already known to need no transaction, so the same handle is not decrypted at every pass. */
const settledHandles = new Set<Handle>();

export interface Step {
  name: string;
  hash: Hex;
}

/** Values that never change, or that only change with the number of operations. */
const delaysOf = new Map<Address, Record<string, number>>();
const declaring = new Map<Address, boolean>();
/** Last sale round whose bids are all paid back or delivered. */
const paidRounds = new Map<Address, number>();
/** When a routine check was last tried, so that a stopped price feed does not cost an estimate at each pass. */
const triedAt = new Map<Address, number>();
/** Shortest time between two routine checks of a vault, in seconds. */
const ROUTINE = 3_600;
/** A visitor's vault gets no routine check once its last operation is this old, in seconds. Everything else is still settled. */
const LEFT_ALONE = 7_200;
/** A refund that fails is skipped, even for want of gas: the least gas that a node finds "enough" pays one lender only. So all of them are counted here. */
export const refundGas = (lenders: number) => 500_000n + 900_000n * BigInt(lenders);
/** Last tender of each vault whose lenders all have their money back. */
const refundedTenders = new Map<Address, number>();
const releases = new Map<Address, { count: number; waiting: Set<Address> }>();

export interface Visit {
  /** Block time, when the caller already knows it. */
  time?: number;
  /** Seconds left to someone else to end a round of the sale first. */
  spare?: number;
  /** For a vault made by a visitor: what may be spent on it. */
  budget?: Budget;
  /** Keep a private answer from time to time. Sent whatever the state of the vault, so that a check means nothing. */
  routine?: boolean;
  /** Nobody is watching: a sale without any bid waits instead of opening one round after another. */
  quiet?: boolean;
}

/** Runs every step available on one vault. Returns what it did. */
export async function crankVault(actor: Actor, vault: Address, { time: known, spare = 0, budget, routine = true, quiet = false }: Visit = {}): Promise<Step[]> {
  const done: Step[] = [];
  if (finished.has(vault)) return done;
  const get = <T>(name: string, args: unknown[] = []) => view<T>(vault, vaultAbi, name, args);
  const act = async (name: string, args: unknown[] = [], least = 0n) => {
    if (budget && !budget.allows(vault)) throw new OverBudget(vault);
    try {
      // Someone may be waiting in front of the site, so a visitor's vault does not wait for a cheap validator.
      const receipt = await actor.send(vault, vaultAbi, name, args, budget ? 0 : undefined, least);
      budget?.charge(vault, costOf(receipt));
      done.push({ name, hash: receipt.transactionHash });
    } catch (error) {
      if (error instanceof Reverted) budget?.charge(vault, costOf(error.receipt));
      throw error;
    }
  };
  const answer = async (handle: Handle) => {
    const { values, proof } = await decryptPublic(actor, handle);
    return { yes: values[0] as boolean, proof };
  };

  const [state, tenders, delays, time] = await Promise.all([
    get<State>("state"),
    get<number>("tenderRound"),
    delaysOf.get(vault) ?? get<Record<string, number>>("delays"),
    known ?? now(),
  ]);
  delaysOf.set(vault, delays);
  const proofWindow = delays.proofWindow!;

  let tendering = false; // a tender takes offers, or is counted: an expired declaration stays until its end

  /** The count of a tender, then its refunds. A tender without offers ends by itself. */
  for (let round = (refundedTenders.get(vault) ?? 0) + 1; round <= tenders; round++) {
    const read = () => get<{ phase: TenderPhase; closesAt: number; lenders: Address[] }>("tender", [round]);
    let t = await read();
    const live = round === tenders && t.phase === TenderPhase.Open && time < t.closesAt + proofWindow && state === State.Open;
    if (live) {
      tendering = true;
      if (t.lenders.length === 0 || time < t.closesAt) break;
      while (t.phase === TenderPhase.Open) {
        await act("countTender");
        t = await read();
      }
    }
    const offers = await Promise.all(t.lenders.map((lender) => get<{ refunded: boolean }>("tenderOffer", [round, lender])));
    // The token can refuse one of them. The others are paid, and anyone can try again for that one.
    if (offers.some((o) => !o.refunded)) await act("refundTender", [round], refundGas(offers.length));
    refundedTenders.set(vault, round);
  }

  if (state === State.Confirming) {
    const [inDefault, inPart, since] = await get<[Handle, Handle, number]>("verdict");
    if (time > since + proofWindow) await act("unfreeze");
    else {
      const { values, proof } = await decryptPublic(actor, inDefault, inPart);
      await act("resolveVerdict", [...values, proof]);
    }
    return done;
  }
  if (state === State.ForSale || state === State.Tallied) {
    const [round, endsAt, talliedAt, , proceeds] = await get<[number, number, number, bigint, Handle]>("sale");
    if (state === State.ForSale) {
      if (time < endsAt + spare) return done;
      // A sale without buyers would go on for ever at our expense. The site can open the next round itself.
      if ((quiet || (budget && round > budget.freeRounds)) && (await get<Address[]>("bidders", [round])).length === 0) return done;
      await act("tallyBids");
    } else if (time > talliedAt + proofWindow) {
      await act("restartSale");
    } else if ((await get<[boolean, Handle]>("lot"))[0]) {
      const { yes, proof } = await answer((await get<[boolean, Handle]>("lot"))[1]);
      await act("settlePartialSale", [yes, proof]);
    } else {
      const [, , debt] = await get<[Handle[], Handle[], Handle[], Handle]>("books");
      const { values, proof } = await decryptPublic(actor, proceeds, ...debt);
      await act("settleSale", [values[0], values.slice(1), proof]);
    }
    return done;
  }
  /** Refunds, and the collateral of the winners. */
  const payBidders = async () => {
    // A sale that waited weeks for a bid has thousands of rounds, so they are read together, once.
    const [lastRound] = await get<[number]>("sale");
    for (let first = (paidRounds.get(vault) ?? 0) + 1; first <= lastRound; first += 200) {
      const rounds = Array.from({ length: Math.min(200, lastRound - first + 1) }, (_, i) => first + i);
      const lists = await Promise.all(rounds.map((round) => get<Address[]>("bidders", [round])));
      for (const [i, round] of rounds.entries()) {
        for (const bidder of lists[i]!) {
          const bid = await get<{ settled: boolean }>("bidOf", [round, bidder]);
          if (!bid.settled) await act("settleBid", [round, bidder]);
        }
      }
    }
    paidRounds.set(vault, lastRound);
  };
  if (state === State.Settled) {
    await payBidders();
    finished.add(vault);
    return done;
  }

  // ---- open vault
  await payBidders(); // after a partial sale
  const exception = await get<{ phase: Phase; voteEnds: number; votesCast: number; talliedAt: number; consent: Handle }>(
    "exception",
  );
  const [senior, junior] = await Promise.all([
    get<Address[]>("lenders", [Rank.Senior]),
    get<Address[]>("lenders", [Rank.Junior]),
  ]);
  if (exception.phase === Phase.Voting && (time >= exception.voteEnds || exception.votesCast === senior.length)) {
    await act("tallyVote");
  } else if (exception.phase === Phase.Tallying) {
    if (time > exception.talliedAt + proofWindow) await act("abandonVote");
    else {
      const { yes, proof } = await answer(exception.consent);
      await act("resolveVote", [yes, proof]);
    }
  } else if (exception.phase === Phase.Crediting) {
    await act("creditFees");
  }

  for (const [rank, list] of [[Rank.Senior, senior], [Rank.Junior, junior]] as const) {
    const positions = await Promise.all(list.map((lender) => get<Position>("position", [rank, lender])));
    for (const [i, lender] of list.entries()) {
      const p = positions[i]!;
      const voting = rank === Rank.Senior && exception.phase !== Phase.None;
      if (p.closeCheck !== ZERO_HANDLE && !voting && !settledHandles.has(p.closeCheck)) {
        const { yes, proof } = await answer(p.closeCheck);
        settledHandles.add(p.closeCheck);
        if (yes) await act("closePosition", [rank, lender, yes, proof]);
      }
    }
  }

  if (!declaring.has(vault)) declaring.set(vault, await get<boolean>("acceptsDeclarations"));
  if (declaring.get(vault) && !tendering) {
    const lenders = [...new Set([...senior, ...junior])];
    const list = await Promise.all(lenders.map((lender) => get<{ until: number }>("declarationOf", [lender])));
    for (const [i, lender] of lenders.entries()) {
      if (list[i]!.until !== 0 && time >= list[i]!.until) await act("removeDeclaration", [lender]);
    }
  }

  // After each repayment of an outside lender, try once to give its reserve back.
  const count = Number(await get<bigint>("operationsCount"));
  if (releases.get(vault)?.count !== count) {
    const waiting = new Set<Address>();
    const last = Array.from({ length: Math.min(50, count) }, (_, i) => count - Math.min(50, count) + i);
    const operations = await Promise.all(
      last.map((id) => get<{ kind: number; actor: Address; counterparty: Address }>("operation", [id])),
    );
    for (const o of operations) {
      if (o.kind === REPAY && junior.includes(o.counterparty)) waiting.add(o.counterparty);
      if (o.kind === RELEASE) waiting.delete(o.actor);
    }
    releases.set(vault, { count, waiting });
  }
  for (const lender of releases.get(vault)!.waiting) {
    const { releasedAt } = await get<{ releasedAt: number }>("position", [Rank.Junior, lender]);
    if (time >= releasedAt + proofWindow) await act("releaseReserve", [lender]); // a stranger asks once per window
  }

  // Last, because it fails while a price feed is stopped. A visitor's vault left alone is not checked any more.
  if (!routine || senior.length === 0 || time < (triedAt.get(vault) ?? 0) + ROUTINE / 6) return done;
  const alive = async () => count > 0 && (await get<{ timestamp: number }>("operation", [count - 1])).timestamp + LEFT_ALONE > time;
  const [list, newest] = await get<[{ at: number }[], number]>("watches");
  if (time > list[newest]!.at + Math.max(ROUTINE, delays.grace! / 3) && (!budget || (await alive()))) {
    triedAt.set(vault, time);
    await act("checkCoverage");
  }
  return done;
}

/** Every vault of both factories. */
export async function allVaults() {
  const { demo, standard } = deployment.factories;
  const lists = [demo, standard].map((f) => view<Address[]>(f.address, abi("FiligraneFactory"), "vaults"));
  return (await Promise.all(lists)).flat();
}

/** One pass over these vaults, or over all of them. Fails only if none could be read. */
export async function crankAll(actor: Actor, vaults?: Address[], visit: (vault: Address) => Visit = () => ({})) {
  const list = (vaults ?? (await allVaults())).filter((v) => !finished.has(v));
  const time = await now();
  let failed = 0;
  // Reads are made for all vaults together. Transactions still leave one by one, since one account sends them.
  await Promise.all(
    list.map(async (vault) => {
      try {
        for (const step of await crankVault(actor, vault, { time, ...visit(vault) })) log(vault, step.name, step.hash);
      } catch (error) {
        if (error instanceof OverBudget) return;
        // Someone else may have done the step first: the next pass reads the state again.
        failed++;
        log(vault, (error as Error).message.split("\n")[0]!);
      }
    }),
  );
  if (list.length > 0 && failed === list.length) throw new Error("no vault could be cranked");
}

export const log = (...words: string[]) => console.log(new Date().toISOString(), ...words);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const actor = crankActor();
  const once = process.argv.includes("--once");
  do {
    await crankAll(actor);
    if (!once) await sleep(10_000);
  } while (!once);
  process.exit(0);
}

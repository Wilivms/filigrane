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
import { abi, Actor, decryptPublic, deployment, now, sleep, vaultAbi, view, ZERO_HANDLE, type Handle } from "./chain.js";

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

export interface Position {
  admitted: boolean;
  asset: number;
  due: number;
  overdueSince: number;
  overdueReportedAt: number;
  claim: Handle;
  reserve: Handle;
  outside: Handle;
  overdueCheck: Handle;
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

/**
 * Runs every step available on one vault. Returns what it did.
 * `spare` is the time in seconds left to someone else to end a round of the sale first.
 */
export async function crankVault(actor: Actor, vault: Address, spare = 0): Promise<Step[]> {
  const done: Step[] = [];
  if (finished.has(vault)) return done;
  const get = <T>(name: string, args: unknown[] = []) => view<T>(vault, vaultAbi, name, args);
  const act = async (name: string, args: unknown[] = []) => {
    const receipt = await actor.send(vault, vaultAbi, name, args);
    done.push({ name, hash: receipt.transactionHash });
  };
  const answer = async (handle: Handle) => {
    const { values, proof } = await decryptPublic(actor, handle);
    return { yes: values[0] as boolean, proof };
  };

  const [state, delays, time] = await Promise.all([get<State>("state"), get<Record<string, number>>("delays"), now()]);
  const proofWindow = delays.proofWindow!;

  if (state === State.Confirming) {
    const [, verdict, since] = await get<[number, Handle, number]>("alarm");
    if (time > since + proofWindow) await act("unfreeze");
    else {
      const { yes, proof } = await answer(verdict);
      await act("resolveVerdict", [yes, proof]);
    }
    return done;
  }
  if (state === State.ForSale || state === State.Tallied) {
    const [, endsAt, talliedAt, , proceeds] = await get<[number, number, number, bigint, Handle]>("sale");
    if (state === State.ForSale) {
      if (time >= endsAt + spare) await act("tallyBids");
    } else if (time > talliedAt + proofWindow) {
      await act("restartSale");
    } else {
      const [, , debt] = await get<[Handle[], Handle[], Handle[], Handle]>("books");
      const { values, proof } = await decryptPublic(actor, proceeds, ...debt);
      await act("settleSale", [values[0], values.slice(1), proof]);
    }
    return done;
  }
  if (state === State.Settled) {
    // A sale that waited weeks for a bid has thousands of rounds, so they are read together, once.
    const [lastRound] = await get<[number]>("sale");
    for (let first = 1; first <= lastRound; first += 200) {
      const rounds = Array.from({ length: Math.min(200, lastRound - first + 1) }, (_, i) => first + i);
      const lists = await Promise.all(rounds.map((round) => get<Address[]>("bidders", [round])));
      for (const [i, round] of rounds.entries()) {
        for (const bidder of lists[i]!) {
          const bid = await get<{ settled: boolean }>("bidOf", [round, bidder]);
          if (!bid.settled) await act("settleBid", [round, bidder]);
        }
      }
    }
    finished.add(vault);
    return done;
  }

  // ---- open vault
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

  const [alarmAt] = await get<[number]>("alarm");
  if (alarmAt === 0 || time > alarmAt + delays.grace! + delays.alarmWindow!) {
    const reports = await Promise.all(
      senior.map((lender) => get<{ at: number; short: Handle }>("shortfallReport", [lender])),
    );
    for (const [i, lender] of senior.entries()) {
      const report = reports[i]!;
      if (report.at === 0 || time > report.at + proofWindow || settledHandles.has(report.short)) continue;
      const { yes, proof } = await answer(report.short);
      settledHandles.add(report.short);
      if (yes) {
        await act("proveShortfall", [lender, yes, proof]);
        break;
      }
    }
  }

  for (const [rank, list] of [[Rank.Senior, senior], [Rank.Junior, junior]] as const) {
    const positions = await Promise.all(list.map((lender) => get<Position>("position", [rank, lender])));
    for (const [i, lender] of list.entries()) {
      const p = positions[i]!;
      const pending = p.overdueSince === 0 && p.overdueReportedAt !== 0 && time <= p.overdueReportedAt + proofWindow;
      if (pending && !settledHandles.has(p.overdueCheck)) {
        const { yes, proof } = await answer(p.overdueCheck);
        settledHandles.add(p.overdueCheck);
        if (yes) await act("proveOverdue", [rank, lender, yes, proof]);
      }
      const voting = rank === Rank.Senior && exception.phase !== Phase.None;
      if (p.closeCheck !== ZERO_HANDLE && !voting && !settledHandles.has(p.closeCheck)) {
        const { yes, proof } = await answer(p.closeCheck);
        settledHandles.add(p.closeCheck);
        if (yes) await act("closePosition", [rank, lender, yes, proof]);
      }
    }
  }

  // After each repayment of an outside lender, try once to give its reserve back.
  const waiting = new Set<Address>();
  const count = Number(await get<bigint>("operationsCount"));
  const last = Array.from({ length: Math.min(50, count) }, (_, i) => count - Math.min(50, count) + i);
  const operations = await Promise.all(
    last.map((id) => get<{ kind: number; actor: Address; counterparty: Address }>("operation", [id])),
  );
  for (const o of operations) {
    if (o.kind === REPAY && junior.includes(o.counterparty)) waiting.add(o.counterparty);
    if (o.kind === RELEASE) waiting.delete(o.actor);
  }
  for (const lender of waiting) await act("releaseReserve", [lender]);
  return done;
}

/** One pass over every vault of both factories. Fails only if no vault could be read. */
export async function crankAll(actor: Actor, handled?: Address) {
  const factoryAbi = abi("FiligraneFactory");
  const { demo, standard } = deployment.factories;
  const lists = await Promise.all([demo, standard].map((f) => view<Address[]>(f.address, factoryAbi, "vaults")));
  const vaults = lists.flat();
  let failed = 0;
  // Reads are made for all vaults together. Transactions still leave one by one, since one account sends them.
  await Promise.all(
    vaults.map(async (vault) => {
      try {
        for (const step of await crankVault(actor, vault, vault === handled ? 60 : 0)) log(vault, step.name, step.hash);
      } catch (error) {
        // Someone else may have done the step first: the next pass reads the state again.
        failed++;
        log(vault, (error as Error).message.split("\n")[0]!);
      }
    }),
  );
  if (vaults.length > 0 && failed === vaults.length) throw new Error("no vault could be cranked");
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

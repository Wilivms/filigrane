/**
 * Does every step that anyone may do, so that a user never waits for one: tallies, KMS proofs, refunds.
 * It holds no special right. If it stops, any other address can run it.
 *
 *   npm run crank            loops over every vault of both factories
 *   npm run crank -- --once  one pass, then exits
 */
import { pathToFileURL } from "node:url";
import type { Address, Hex } from "viem";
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

/** Answers already known to need no transaction, so the same handle is not decrypted at every pass. */
const settledHandles = new Set<Handle>();

export interface Step {
  name: string;
  hash: Hex;
}

/** Runs every step available on one vault. Returns what it did. */
export async function crankVault(actor: Actor, vault: Address): Promise<Step[]> {
  const done: Step[] = [];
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
      if (time >= endsAt) await act("tallyBids");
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
    const [lastRound] = await get<[number]>("sale");
    for (let round = 1; round <= lastRound; round++) {
      for (const bidder of await get<Address[]>("bidders", [round])) {
        const bid = await get<{ settled: boolean }>("bidOf", [round, bidder]);
        if (!bid.settled) await act("settleBid", [round, bidder]);
      }
    }
    return done;
  }

  // ---- open vault
  const exception = await get<{ phase: Phase; voteEnds: number; votesCast: number; talliedAt: number; consent: Handle }>(
    "exception",
  );
  const senior = await get<Address[]>("lenders", [Rank.Senior]);
  const junior = await get<Address[]>("lenders", [Rank.Junior]);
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
    for (const lender of senior) {
      const report = await get<{ at: number; short: Handle }>("shortfallReport", [lender]);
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
    for (const lender of list) {
      const p = await get<Position>("position", [rank, lender]);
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
  for (let id = Math.max(0, count - 50); id < count; id++) {
    const o = await get<{ kind: number; actor: Address; counterparty: Address }>("operation", [id]);
    if (o.kind === REPAY && junior.includes(o.counterparty)) waiting.add(o.counterparty);
    if (o.kind === RELEASE) waiting.delete(o.actor);
  }
  for (const lender of waiting) await act("releaseReserve", [lender]);
  return done;
}

async function pass(actor: Actor) {
  const factoryAbi = abi("FiligraneFactory");
  for (const factory of [deployment.factories.demo, deployment.factories.standard]) {
    for (const vault of await view<Address[]>(factory.address, factoryAbi, "vaults")) {
      try {
        for (const step of await crankVault(actor, vault)) console.log(new Date().toISOString(), vault, step.name, step.hash);
      } catch (error) {
        // Someone else may have done the step first: the next pass reads the state again.
        console.error(vault, (error as Error).message.split("\n")[0]);
      }
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const actor = new Actor("crank", 0);
  const once = process.argv.includes("--once");
  do {
    await pass(actor);
    if (!once) await sleep(10_000);
  } while (!once);
  process.exit(0);
}

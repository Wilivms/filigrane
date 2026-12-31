/**
 * What the guardian decides, and nothing else: plain rules on plain figures, so that a person can read them and a test can
 * run them. No request is made here. No AI model takes part: it would have to receive the amounts, and so reveal them.
 */
export interface Settings {
  vault: `0x${string}`;
  /** The account of the lender. If it is one that signs without sending, the guardian can also act. */
  account: `0x${string}`;
  /** Seconds between two beats. The same requests leave at each beat, whatever the answers. */
  every: number;
  /** While true, the guardian says what it would do and sends nothing. */
  trial: boolean;
  /** The same decision must come out of this many beats in a row. */
  beatsInARow: number;
  /** Asks for a private check when the last public one is older than this. Never because prices fall: that would show the worry. 0: never. */
  checkEveryMinutes: number;
  shortfall: { act: boolean; minimumLoan: number };
  overdue: { act: boolean; minimumLoan: number; extraHours: number };
  collect: { act: boolean; minimum: number };
  /** Brings the proof of a verdict that is waiting. Anyone can, and it is public by then. */
  finish: boolean;
  /** A message of the computer when something happens. */
  notify: boolean;
}
export const DEFAULTS: Omit<Settings, "vault" | "account"> = {
  every: 300,
  trial: true,
  beatsInARow: 2,
  checkEveryMinutes: 60,
  shortfall: { act: true, minimumLoan: 0 },
  overdue: { act: true, minimumLoan: 0, extraHours: 0 },
  collect: { act: true, minimum: 0 },
  finish: true,
  notify: true,
};

/** GuardAction of contracts/src/account/SignedAccount.sol. */
export const Power = { ConfirmShortfall: 0, ConfirmOverdue: 1, Collect: 2 } as const;
export const State = { Open: 0, Confirming: 1, ForSale: 2, Tallied: 3, Settled: 4 } as const;
const SENIOR = 0, RESERVE = 1, JUNIOR = 2;
const RANKS = { [SENIOR]: "first-rank", [RESERVE]: "reserve", [JUNIOR]: "second-rank" } as Record<number, string>;

/** A private check of the vault. `covered` is null until it is read. */
export interface Answer { at: number; covered: boolean | null }
/** The vault as one beat saw it. Amounts are in dollars, null when they are not read. */
export interface View {
  now: number;
  state: number;
  grace: number;
  alarmWindow: number;
  admitted: boolean;
  claims: Record<number, number | null>;
  due: Record<number, number>;
  /** From when the lender may ask for the verdict on its late loan. 0 without a loan. */
  overdueFrom: Record<number, number>;
  /** When a verdict asked by this lender was last refused. */
  refusedAt: number;
  /** Answers that the vault keeps, the most recent first. */
  kept: number[];
  /** Every check since `knownFrom`, the oldest first. */
  answers: Answer[];
  knownFrom: number;
  paid: Record<number, number>;
  owed: Record<number, number>;
  collected: Record<number, boolean>;
  /** The right of the guard key. Null for an account that cannot have one. */
  guard: { until: number; powers: number } | null;
}
export type Action =
  | { kind: "guard"; power: number; rank: number; why: string }
  | { kind: "check"; why: string }
  | { kind: "finish"; why: string };
/** `action` is what to do now. `notes` are lines for the log. */
export interface Decision { action: Action | null; notes: string[] }

const dollars = (x: number) => `$${Math.round(x).toLocaleString("en-US")}`;
const minutes = (s: number) => (s < 5_400 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.round(s / 3_600)} h`);

/** Which kept answer the contract would use now: the most recent one that is a grace period old. As `_oldAnswer` in Defaults.sol. */
export function usable(v: Pick<View, "now" | "kept" | "grace" | "alarmWindow">): number | null {
  for (const at of v.kept) {
    if (at === 0 || v.now > at + v.grace + v.alarmWindow) return null;
    if (v.now >= at + v.grace) return at;
  }
  return null;
}

/** A verdict succeeds only if the vault was short at the kept answer, at every check since, and still is. One doubt, and it waits. */
function shortfall(v: View, s: Settings): Decision {
  const claim = v.claims[SENIOR], last = v.answers.at(-1), notes: string[] = [];
  if (!v.admitted || !claim || !last) return { action: null, notes };
  if (last.covered === null) return { action: null, notes: ["The last check is not read yet."] };
  if (last.covered) return { action: null, notes };
  notes.push(`Not covered at the last check, ${minutes(v.now - last.at)} ago.`);
  if (claim < s.shortfall.minimumLoan) return { action: null, notes: [...notes, `The loan of ${dollars(claim)} is under the minimum of the settings.`] };
  const from = v.refusedAt + v.grace;
  if (v.refusedAt && v.now < from) return { action: null, notes: [...notes, `A verdict was refused. The next one can be asked in ${minutes(from - v.now)}.`] };
  const at = usable(v);
  if (at === null) return { action: null, notes: [...notes, "No answer is a grace period old yet."] };
  if (v.knownFrom > at) return { action: null, notes: [...notes, "Some checks happened while the guardian was away. It waits for an answer that it followed from the start."] };
  const since = v.answers.filter((a) => a.at >= at);
  if (since.some((a) => a.covered === null)) return { action: null, notes: [...notes, "A check since then is not read yet."] };
  if (since.some((a) => a.covered)) return { action: null, notes: [...notes, "It was covered at a check since then, so a verdict would be refused."] };
  return { action: { kind: "guard", power: Power.ConfirmShortfall, rank: SENIOR, why: `not covered for ${minutes(v.now - at)}, at ${since.length} check${since.length > 1 ? "s" : ""} in a row` }, notes };
}

function overdue(v: View, s: Settings): Decision {
  const notes: string[] = [];
  for (const rank of [SENIOR, JUNIOR]) {
    const claim = v.claims[rank], due = v.due[rank] ?? 0, from = (v.overdueFrom[rank] ?? 0) + s.overdue.extraHours * 3_600;
    if (!due || v.now <= due || !claim) continue;
    notes.push(`The ${RANKS[rank]} loan of ${dollars(claim)} is ${minutes(v.now - due)} late.`);
    if (claim < s.overdue.minimumLoan) notes.push("It is under the minimum of the settings.");
    else if (v.now < from) notes.push(`The verdict can be asked in ${minutes(from - v.now)}.`);
    else return { action: { kind: "guard", power: Power.ConfirmOverdue, rank, why: `the ${RANKS[rank]} loan is ${minutes(v.now - due)} late` }, notes };
  }
  return { action: null, notes };
}

function collect(v: View, s: Settings): Decision {
  const notes: string[] = [];
  for (const rank of [SENIOR, RESERVE, JUNIOR]) {
    const claim = v.claims[rank], paid = v.paid[rank] ?? 0, owed = v.owed[rank] ?? 0;
    if (!claim || !paid || !owed || v.collected[rank]) continue;
    const share = (claim * paid) / owed;
    if (share < s.collect.minimum) notes.push(`${dollars(share)} can be collected, under the minimum of the settings.`);
    else return { action: { kind: "guard", power: Power.Collect, rank, why: `the sale paid ${dollars(share)}` }, notes };
  }
  return { action: null, notes };
}

/** One action at most, the most urgent first. */
export function decide(v: View, s: Settings): Decision {
  const notes: string[] = [];
  const take = (d: Decision, wanted: boolean): Action | null => {
    notes.push(...d.notes);
    const a = d.action;
    if (!a || !wanted) return null;
    if (a.kind === "guard" && !s.trial) {
      const problem = !v.guard ? "this account has no guard key" : v.guard.until <= v.now ? "the right of the guard key is over" : !((v.guard.powers >> a.power) & 1) ? "the guard key may not do this" : null;
      if (problem) { notes.push(`It would act now, because ${a.why}, but ${problem}.`); return null; }
    }
    return a;
  };
  if (v.state === State.Confirming) return { action: s.finish ? { kind: "finish", why: "a verdict waits for its proof" } : null, notes: ["The vault is frozen: a verdict is awaited."] };
  if (v.state === State.ForSale || v.state === State.Tallied) return { action: null, notes: ["The collateral is being sold."] };
  if (v.state === State.Settled) return { action: take(collect(v, s), s.collect.act), notes };
  const act = take(overdue(v, s), s.overdue.act) ?? take(shortfall(v, s), s.shortfall.act);
  if (act) return { action: act, notes };
  // On age only. Everyone sees who asks for a check: one that followed the price would say what the private connection hides.
  const last = v.answers.at(-1)?.at ?? 0;
  if (s.checkEveryMinutes > 0 && v.now - last >= s.checkEveryMinutes * 60) return { action: { kind: "check", why: last ? `the last check is ${minutes(v.now - last)} old` : "no check is known" }, notes };
  return { action: null, notes };
}

/** An action waits until the same one came out of several beats in a row. One server that lies once is not enough. */
export class Patience {
  private last = "";
  private times = 0;
  ready(action: Action | null, wanted: number): boolean {
    const now = action ? JSON.stringify([action.kind, (action as { power?: number }).power, (action as { rank?: number }).rank]) : "";
    this.times = now && now === this.last ? this.times + 1 : 1;
    this.last = now;
    return !!action && this.times >= (action.kind === "guard" ? wanted : 1);
  }
}

/** A setting that is missing takes its default. One that makes no sense stops the program: it guards money. */
export function settingsFrom(given: Partial<Settings>): Settings {
  const s = { ...DEFAULTS, ...given } as Settings;
  for (const k of ["shortfall", "overdue", "collect"] as const) (s as unknown as Record<string, object>)[k] = { ...DEFAULTS[k], ...given[k] };
  const known = new Set([...Object.keys(DEFAULTS), "vault", "account"]), unknown = Object.keys(given).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`unknown setting: ${unknown.join(", ")}`);
  for (const k of ["vault", "account"] as const) if (!/^0x[0-9a-fA-F]{40}$/.test(s[k] ?? "")) throw new Error(`"${k}" must be an address`);
  if (!(s.every >= 60 && s.every <= 3_600)) throw new Error('"every" must be between 60 and 3600 seconds: a public node forgets the checks after about an hour');
  if (!(Number.isInteger(s.beatsInARow) && s.beatsInARow >= 1)) throw new Error('"beatsInARow" must be 1 or more');
  for (const [name, x] of [["checkEveryMinutes", s.checkEveryMinutes], ["shortfall.minimumLoan", s.shortfall.minimumLoan], ["overdue.minimumLoan", s.overdue.minimumLoan], ["overdue.extraHours", s.overdue.extraHours], ["collect.minimum", s.collect.minimum]] as const) if (!(typeof x === "number" && x >= 0)) throw new Error(`"${name}" must be a number, 0 or more`);
  for (const [name, x] of [["trial", s.trial], ["finish", s.finish], ["notify", s.notify], ["shortfall.act", s.shortfall.act], ["overdue.act", s.overdue.act], ["collect.act", s.collect.act]] as const) if (typeof x !== "boolean") throw new Error(`"${name}" must be true or false`);
  return s;
}

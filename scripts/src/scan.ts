/** Looks for secret amounts in the clear part of transactions. Pure: it only reads what it is given. */
import { decodeEventLog, decodeFunctionData, toEventSelector, type Abi, type AbiParameter, type Address, type Hex } from "viem";

export interface Sent {
  hash: Hex;
  step: string;
  to: Address | null;
  input: Hex;
  value: bigint;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
}
export interface Secret {
  what: string;
  amount: string;
}

/** Numbers that a vault, a token or the factory shows on purpose. Any other clear number is an alarm, whatever its value. */
const PUBLIC: Record<string, string> = {
  assetId: "which asset", asset: "which asset", rank: "which rank", id: "number of an operation", kind: "kind of an operation", state: "state of the vault",
  termsId: "number of an offer", due: "due date of a loan", until: "end of a right", points: "points asked in a vote", round: "number of a round",
  voteEnds: "end of a vote", minimumBidBps: "lowest bid of a round, in % of the market", endsAt: "end of a round",
  closesAt: "end of a tender", next: "step of the count of a tender, which follows the number of offers", offers: "how many offers were paid back",
  nonce: "number of an order", deadline: "end of an order", gas: "gas of an order", value: "test BNB sent by an order",
  bps: "test shock on the prices", shockBps: "test shock on the prices",
};
/** Amounts that are public by design. A secret amount found here is listed, and does not fail the scan. */
const TOTALS: Record<string, string> = {
  proceeds: "full sale: what it brought", owed: "full sale: total owed to each rank", paid: "full sale: total paid to each rank", surplus: "full sale: what is left for the fund",
};
/** Also public by design, but a secret amount must never be readable here: it would tell what comes next. */
const MONEY = /^(mint|approve|wrap|Transfer|Approval|Wrap)\./;

/** Smaller numbers appear everywhere, in dates and lengths. For these, the names of the fields are what is checked. */
const SMALLEST = 1_000n;
const patterns = (amount: bigint) => {
  const big = amount.toString(16).padStart(16, "0"); // 8 bytes, so it also finds packed values
  return [big, big.match(/../g)!.reverse().join(""), Buffer.from(amount.toString()).toString("hex")];
};
const TRIVIAL = toEventSelector("TrivialEncrypt(address,uint256,uint8,bytes32)");

export interface Report {
  leaks: string[];
  /** What is public by design: field, meaning, values seen. */
  open: Map<string, { why: string; values: Set<string> }>;
  searched: number;
  small: number;
  fields: number;
}

export function scan(sent: Sent[], secrets: Secret[], abis: Abi[]): Report {
  const report: Report = { leaks: [], open: new Map(), searched: 0, small: 0, fields: 0 };
  const wanted = new Map<bigint, Set<string>>();
  for (const s of secrets) {
    const amount = BigInt(s.amount);
    if (amount > 0n) wanted.set(amount, (wanted.get(amount) ?? new Set()).add(s.what));
  }
  const large = [...wanted].filter(([a]) => a >= SMALLEST), small = new Map([...wanted].filter(([a]) => a < SMALLEST));
  report.searched = large.length;
  report.small = small.size;
  const abi = abis.flat() as Abi;
  const seen = (name: string, why: string, value: unknown) => {
    const row = report.open.get(name) ?? report.open.set(name, { why, values: new Set() }).get(name)!;
    row.values.add(String(value));
  };

  /** Every clear number of a decoded call or event must have a known name. Returns the totals of a full sale found in it. */
  const walk = (t: Sent, owner: string, inputs: readonly AbiParameter[], args: unknown, totals: Set<bigint>) => {
    inputs.forEach((p, i) => {
      const value = Array.isArray(args) ? args[i] : (args as Record<string, unknown> | undefined)?.[p.name ?? ""];
      if (!/^u?int/.test(p.type) || value === undefined) return;
      const name = p.name || `argument ${i + 1}`, values = ([value] as unknown[]).flat(4).map((v) => BigInt(v as bigint));
      report.fields += values.length;
      if (MONEY.test(`${owner}.`)) return values.forEach((v) => seen(`${owner}.${name}`, "test money or a right, in clear in every token", v));
      if (TOTALS[name]) return values.forEach((v) => (totals.add(v), seen(`${owner}.${name}`, TOTALS[name]!, v)));
      if (PUBLIC[name]) return values.forEach((v) => seen(name, PUBLIC[name]!, v));
      if (owner === "SurplusCollected") return values.forEach((v) => (totals.add(v), seen(`${owner}.${name}`, TOTALS.surplus!, v)));
      report.leaks.push(`${t.step}: ${owner} shows a number called "${name}" (${values.join(", ")}), and nothing says that it is public  ${t.hash}`);
    });
  };
  const search = (t: Sent, where: string, data: string, totals: Set<bigint>) => {
    for (const [amount, what] of large) {
      if (!patterns(amount).some((p) => data.includes(p))) continue;
      if (totals.has(amount)) seen(`${where}: equal to a secret`, "a rank with a single lender: its total is its amount", `${amount} (${[...what].join(", ")})`);
      else report.leaks.push(`${t.step}: ${where} shows ${amount}, the secret amount of "${[...what].join(", ")}"  ${t.hash}`);
    }
  };

  /** The call, and the one inside if it carries the order of a post-quantum account. */
  const read = (t: Sent, input: Hex, totals: Set<bigint>): string => {
    let call = "the call";
    try {
      const { functionName, args } = decodeFunctionData({ abi, data: input }), item = abi.find((x) => x.type === "function" && x.name === functionName && x.inputs.length === (args?.length ?? 0)) as unknown as { inputs: AbiParameter[] };
      call = functionName;
      walk(t, functionName, item.inputs.map((p, i) => (functionName === "settleSale" && !p.name ? { ...p, name: Object.keys(TOTALS)[i] } : p)), args, totals);
      const first = item.inputs[0] as (AbiParameter & { components?: AbiParameter[] }) | undefined;
      if (first?.components && first.name === "order") {
        const order = args![0] as { data: Hex };
        walk(t, functionName, first.components, order, totals);
        call = `${functionName} of ${read(t, order.data, totals)}`;
      }
    } catch { if (input !== "0x") report.leaks.push(`${t.step}: a call that cannot be decoded, so it cannot be checked  ${t.hash}`); }
    return call;
  };

  for (const t of sent) {
    const totals = new Set<bigint>();
    const call = read(t, t.input, totals);
    if (t.value > 0n) seen("test BNB sent for gas", "gas of an account", t.value);
    search(t, call, t.input.slice(2).toLowerCase() + t.value.toString(16).padStart(16, "0"), totals);
    for (const l of t.logs) {
      let name = "an event of Zama";
      const inLog = new Set(totals);
      if (l.topics[0] === TRIVIAL) {
        name = "a value encrypted in clear";
        const pt = BigInt(`0x${l.data.slice(2, 66)}`);
        if (small.has(pt)) report.leaks.push(`${t.step}: the contract encrypts ${pt} in clear, the secret amount of "${[...small.get(pt)!].join(", ")}"  ${t.hash}`);
      }
      try {
        const e = decodeEventLog({ abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] }) as { eventName?: string; args?: unknown };
        name = e.eventName ?? name;
        const item = abi.find((x) => x.type === "event" && x.name === name) as unknown as { inputs: AbiParameter[] };
        walk(t, name, item.inputs, e.args, inLog);
      } catch { /* an event of the Zama contracts: searched below like the others */ }
      search(t, name, (l.topics.slice(1).map((x) => x.slice(2)).join("") + l.data.slice(2)).toLowerCase(), inLog);
    }
  }
  report.leaks = [...new Set(report.leaks)];
  return report;
}

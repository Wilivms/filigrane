/**
 * Everything that a page shows, read in one question that names no account. contracts/src/tools/Snapshot.sol, which is never
 * deployed, asks each vault what any of its lenders, funds and bidders would ask, and the page then looks up its own answers
 * here. So the node cannot tell from the question who is looking.
 */
import { bytesToHex, concat, decodeFunctionResult, encodeFunctionData, hexToBytes, type Abi, type Address, type Hex } from "viem";
import { unpack } from "./pack.ts";
import tool from "../../deployments/abi/Snapshot.json" with { type: "json" };

/** Nothing lives there. The node believes that it does, for one question. */
const TOOL = "0x00000000000000000000000000000000f1116a4f";
/** Vaults are read by groups of this many, in the order of the factory: the node learns the group, not the vault. */
export const GROUP = 8;

export interface Wanted { factory: Address; groups: number[]; more: Address[]; tokens: Address[]; terms: number; operations: number; others: { to: Address; data: Hex }[] }
type Ask = (q: { method: "eth_call"; params: unknown[] }) => Promise<Hex>;

export class Snapshot {
  private readonly answers: Map<string, Hex>;
  private constructor(answers: Map<string, Hex>) { this.answers = answers; }

  static async take(ask: Ask, wanted: Wanted): Promise<Snapshot> {
    const { groups, more, terms, operations, ...rest } = wanted, args = [{ ...rest, more, size: BigInt(GROUP), groups: groups.map(BigInt), terms: BigInt(terms), operations: BigInt(operations) }];
    try {
      const answer = await ask({ method: "eth_call", params: [{ to: TOOL, data: encodeFunctionData({ abi: tool.abi as Abi, functionName: "takePacked", args }) }, "latest", { [TOOL]: { code: tool.code } }] });
      return Snapshot.from(unpack(hexToBytes(decodeFunctionResult({ abi: tool.abi as Abi, functionName: "takePacked", data: answer }) as Hex)));
    } catch (error) {
      // A node gives 50 million gas to a question. Vaults that are all full need more: they are asked in two times.
      if (groups.length + more.length < 2 || !/gas|revert/i.test(String((error as Error)?.message))) throw error;
      const g = groups.length >> 1, m = groups.length ? 0 : more.length >> 1;
      const [one, two] = await Promise.all([Snapshot.take(ask, { ...wanted, groups: groups.slice(0, g), more: groups.length ? more : more.slice(0, m) }), Snapshot.take(ask, { ...wanted, groups: groups.slice(g), more: more.slice(more.length && !groups.length ? m : more.length) })]);
      return one.with(two);
    }
  }

  /** The format is written in Snapshot.sol. */
  static from(bytes: Uint8Array): Snapshot {
    const answers = new Map<string, Hex>();
    for (let at = 0; at < bytes.length; ) {
      const size = bytes[at + 20]! * 256 + bytes[at + 21]!, end = at + 22 + size, long = bytes[end]! * 65_536 + bytes[end + 1]! * 256 + bytes[end + 2]!;
      answers.set(bytesToHex(bytes.subarray(at, at + 20)) + bytesToHex(bytes.subarray(at + 22, end)).slice(2), bytesToHex(bytes.subarray(end + 3, end + 3 + long)));
      at = end + 3 + long;
    }
    return new Snapshot(answers);
  }

  /** Both together. */
  with = (other: Snapshot) => new Snapshot(new Map([...this.answers, ...other.answers]));

  /** The answer to one question, or undefined if it was not asked. */
  get<T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []): T | undefined {
    const data = this.answers.get(concat([address.toLowerCase() as Hex, encodeFunctionData({ abi, functionName, args })]));
    return data === undefined ? undefined : (decodeFunctionResult({ abi, functionName, args, data }) as T);
  }
}

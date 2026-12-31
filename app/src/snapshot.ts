/**
 * Everything that a page shows, read in one question that names no account. contracts/src/tools/Snapshot.sol, which is never
 * deployed, asks each vault what any of its lenders, funds and bidders would ask, and the page then looks up its own answers
 * here. So the node cannot tell from the question who is looking.
 */
import { bytesToHex, concat, decodeFunctionResult, encodeFunctionData, hexToBytes, type Abi, type Address, type Hex } from "viem";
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
    const { groups, terms, operations, ...rest } = wanted, args = [{ ...rest, size: BigInt(GROUP), groups: groups.map(BigInt), terms: BigInt(terms), operations: BigInt(operations) }];
    const answer = await ask({ method: "eth_call", params: [{ to: TOOL, data: encodeFunctionData({ abi: tool.abi as Abi, functionName: "take", args }) }, "latest", { [TOOL]: { code: tool.code } }] });
    return Snapshot.from(hexToBytes(decodeFunctionResult({ abi: tool.abi as Abi, functionName: "take", data: answer }) as Hex));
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

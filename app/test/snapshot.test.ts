/** The format of the single question, as Snapshot.sol writes it: target (20), size (2), question, size (3), answer. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToHex, concat, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodeFunctionResult, hexToBytes, numberToHex, parseAbi, size, type Abi, type Address, type Hex } from "viem";
import tool from "../../deployments/abi/Snapshot.json" with { type: "json" };
import { pack } from "../src/pack.ts";
import { Snapshot } from "../src/snapshot.ts";

const abi = parseAbi(["function state() view returns (uint8)", "function lenders(uint8 rank) view returns (address[])"]);
const A = `0x${"aB".repeat(20)}` as Address, B = `0x${"cd".repeat(20)}` as Address;
const entry = (to: Address, question: Hex, answer: Hex) => concat([to.toLowerCase() as Hex, numberToHex(size(question), { size: 2 }), question, numberToHex(size(answer), { size: 3 }), answer]);
const state = (n: number) => encodeAbiParameters([{ type: "uint8" }], [n]);
const ask = (rank: number) => encodeFunctionData({ abi, functionName: "lenders", args: [rank] });

test("each answer is found by its address, its function and its arguments", () => {
  const many = Array.from({ length: 300 }, (_, i) => numberToHex(i + 1, { size: 20 })) as Address[]; // more than 65,536 bytes would fit in: the size takes three bytes
  const seen = Snapshot.from(hexToBytes(concat([
    entry(A, encodeFunctionData({ abi, functionName: "state" }), state(2)), entry(B, encodeFunctionData({ abi, functionName: "state" }), state(1)),
    entry(A, ask(0), encodeAbiParameters([{ type: "address[]" }], [many])), entry(A, ask(2), encodeAbiParameters([{ type: "address[]" }], [[]])),
  ])));
  assert.equal(seen.get(A, abi, "state"), 2);
  assert.equal(seen.get(B, abi, "state"), 1);
  assert.equal(seen.get<Address[]>(A, abi, "lenders", [0])!.length, 300);
  assert.deepEqual(seen.get(A, abi, "lenders", [2]), []);
});

test("a question that was not asked has no answer, rather than a wrong one", () => {
  const seen = Snapshot.from(hexToBytes(entry(A, ask(0), encodeAbiParameters([{ type: "address[]" }], [[]]))));
  assert.equal(seen.get(A, abi, "lenders", [2]), undefined);
  assert.equal(seen.get(B, abi, "lenders", [0]), undefined);
  assert.equal(Snapshot.from(new Uint8Array()).get(A, abi, "state"), undefined);
});

test("two readings together: the last one wins", () => {
  const one = (n: number) => Snapshot.from(hexToBytes(entry(A, encodeFunctionData({ abi, functionName: "state" }), state(n))));
  assert.equal(one(1).with(one(3)).get(A, abi, "state"), 3);
});

test("a question too large for the node is asked in parts, and every vault is still read once", async () => {
  const seen: { groups: number[]; more: string[] }[] = [];
  const ask = async (q: { params: unknown[] }) => {
    const { args } = decodeFunctionData({ abi: tool.abi as Abi, data: (q.params[0] as { data: Hex }).data }), { groups, more } = (args as any)[0];
    if (groups.length * 8 + more.length > 8) throw new Error("out of gas");
    seen.push({ groups: groups.map(Number), more: more.map((a: string) => a.toLowerCase()) });
    const out = hexToBytes(entry(A, encodeFunctionData({ abi, functionName: "state" }), state(1)));
    return encodeFunctionResult({ abi: tool.abi as Abi, functionName: "takePacked", result: bytesToHex(pack(out)) });
  };
  const wanted = (groups: number[], more: Address[]) => ({ factory: B, groups, more, tokens: [], terms: 1, operations: 1, others: [] });
  const many = Array.from({ length: 11 }, (_, i) => numberToHex(i + 1, { size: 20 })) as Address[];
  assert.equal((await Snapshot.take(ask as never, wanted([0, 1, 5], many))).get(A, abi, "state"), 1);
  assert.deepEqual(seen.flatMap((s) => s.groups).sort(), [0, 1, 5]);
  assert.deepEqual(seen.flatMap((s) => s.more).sort(), [...many].sort());
  await assert.rejects(Snapshot.take((async () => { throw new Error("out of gas"); }) as never, wanted([1], [])), /out of gas/);
  let asked = 0;
  await assert.rejects(Snapshot.take((async () => { asked++; throw new Error("the network is down"); }) as never, wanted([1, 2], [])), /down/);
  assert.equal(asked, 1);
});

/** The format of the single question, as Snapshot.sol writes it: target (20), size (2), question, size (3), answer. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, encodeAbiParameters, encodeFunctionData, hexToBytes, numberToHex, parseAbi, size, type Address, type Hex } from "viem";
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

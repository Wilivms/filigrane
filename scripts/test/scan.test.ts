/** The scanner itself: it must catch each way an amount can leak, and accept what is public by design. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEventTopics, encodeAbiParameters, encodeFunctionData, encodePacked, parseAbi, type Abi, type Hex } from "viem";
import { scan, type Sent } from "../src/scan.js";

const abi = parseAbi([
  "function lend(uint256 termsId, bytes32 amount, bytes proof)",
  "function lendFor(uint256 termsId, uint64 hidden)",
  "function wrap(address to, uint256 amount)",
  "struct Order { address target; uint256 value; uint256 gas; uint256 nonce; uint256 deadline; bytes data; }",
  "function execute(Order order, bytes publicKey, bytes signature)",
  "function settleSale(uint64 proceeds, uint64[3] owed, bytes proof)",
  "event OperationRecorded(uint256 indexed id, uint8 kind, bytes32 amount)",
  "event TrivialEncrypt(address indexed caller, uint256 pt, uint8 toType, bytes32 result)",
]) as Abi;
/** The scanner knows our contracts. It finds the events of Zama without their description. */
const ours = abi.filter((x) => !("name" in x) || x.name !== "TrivialEncrypt") as Abi;
const me = "0x00000000000000000000000000000000000000aa", handle: Hex = `0x${"ab".repeat(32)}`, loan = 48_408_402_965n;
const secrets = [{ what: "lend", amount: loan.toString() }, { what: "fee", amount: "137" }];
const call = (functionName: string, args: unknown[], logs: Sent["logs"] = []): Sent => ({ hash: handle, step: functionName, to: me, input: encodeFunctionData({ abi, functionName, args } as never), value: 0n, logs });
const leaks = (t: Sent) => scan([t], secrets, [ours]).leaks;
const trivial = (pt: bigint) => ({ address: me, topics: encodeEventTopics({ abi, eventName: "TrivialEncrypt", args: { caller: me } } as never) as Hex[], data: encodeAbiParameters([{ type: "uint256" }, { type: "uint8" }, { type: "bytes32" }], [pt, 5, handle]) } as const);

test("an encrypted loan is accepted, with its public fields listed", () => {
  const log = { address: me, topics: encodeEventTopics({ abi, eventName: "OperationRecorded", args: { id: 1n } } as never) as Hex[], data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes32" }], [2, handle]) } as const;
  const report = scan([call("lend", [3n, handle, "0x1234"], [log])], secrets, [ours]);
  assert.deepEqual(report.leaks, []);
  assert.deepEqual([...report.open.keys()].sort(), ["id", "kind", "termsId"]);
});
test("an amount packed in the bytes of a call is found", () => {
  assert.equal(leaks(call("lend", [3n, handle, encodePacked(["uint8", "uint64"], [7, loan])])).length, 1);
});
test("an amount written as text is found", () => {
  assert.equal(leaks(call("lend", [3n, handle, `0x${Buffer.from(`loan ${loan}`).toString("hex")}`])).length, 1);
});
test("the same amount wrapped in clear just before is found", () => {
  assert.equal(leaks(call("wrap", [me, loan])).length, 1);
  assert.equal(leaks(call("wrap", [me, 10n ** 12n])).length, 0);
});
test("an amount that the contract encrypts in clear is found, even a small one", () => {
  assert.equal(leaks(call("lend", [3n, handle, "0x"], [trivial(loan)])).length, 1);
  assert.equal(leaks(call("lend", [3n, handle, "0x"], [trivial(137n)])).length, 1);
  assert.equal(leaks(call("lend", [3n, handle, "0x"], [trivial(0n)])).length, 0);
});
test("a clear number with an unknown name fails, whatever its value", () => {
  assert.equal(leaks(call("lendFor", [3n, 5n])).length, 1);
});
test("an order of a post-quantum account is opened, and what it carries is checked", () => {
  const order = (name: string, args: unknown[]) => call("execute", [{ target: me, value: 0n, gas: 5n, nonce: 1n, deadline: 9n, data: encodeFunctionData({ abi, functionName: name, args } as never) }, "0x", "0x"]);
  assert.deepEqual(leaks(order("lend", [3n, handle, "0x1234"])), []);
  assert.equal(leaks(order("lendFor", [3n, 5n])).length, 1, "an unknown name, inside");
  assert.equal(leaks(order("wrap", [me, loan])).length, 1);
});
test("the totals of a full sale are public by design", () => {
  const report = scan([call("settleSale", [900n, [loan, 0n, 0n], "0x"])], secrets, [ours]);
  assert.deepEqual(report.leaks, []);
  assert.ok([...report.open.keys()].some((k) => k.includes("equal to a secret")));
});
test("a call that cannot be decoded fails", () => {
  assert.equal(leaks({ ...call("wrap", [me, 1n]), input: "0xdeadbeef" }).length, 1);
});

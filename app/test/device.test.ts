/** The ordinary accounts that carry the orders of an account that only signs: nobody can link two accounts of one browser by who pays their gas. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256 } from "viem";

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
const { deviceAccounts } = await import("../src/passkey.ts");
const addresses = (d: ReturnType<typeof deviceAccounts>) => [d.lender, d.fund, ...d.helpers].map((a) => a.address);
const ONE = keccak256("0x01"), TWO = keccak256("0x02");

test("two accounts opened in one browser have no carrier in common", () => {
  const both = [...addresses(deviceAccounts(ONE)), ...addresses(deviceAccounts(TWO))];
  assert.equal(new Set(both).size, both.length);
});
test("the same account finds its carriers again", () => assert.deepEqual(addresses(deviceAccounts(ONE)), addresses(deviceAccounts(ONE))));
test("the secret that links them stays in the browser: an address says nothing about the next one", () => {
  const before = addresses(deviceAccounts(ONE));
  kept.clear();
  return import("../src/passkey.ts?another-browser" as string).then((other) => assert.notDeepEqual(addresses(other.deviceAccounts(ONE)), before));
});

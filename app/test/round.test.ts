/** Run with `npm test`. Mints and wraps are public: the sum must never be the amount that the visitor needs. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CASH_UNIT, MINT_MAX, roundAsset, roundCash } from "../src/round.ts";

const dollars = (n: number) => BigInt(Math.round(n * 1e6));
const needs = [0.01, 1, 48_408.402965, 199_999.99, 200_000, 200_000.01, 999_999.99, 1_000_000, 1_000_000.01, 1_234_567.89, 9_999_999, 10_000_000, 54_321_000, 99_999_999.99];

test("the wrapped sum is larger than the need, never equal, above one million dollars too", () => {
  for (const n of needs) assert.ok(roundCash(dollars(n)) > dollars(n), `${n}`);
});
test("the sum is one of four, so it says nothing else about the need", () => {
  const sums = new Set(needs.map((n) => roundCash(dollars(n)) / CASH_UNIT));
  assert.deepEqual([...sums], [200_000n, 1_000_000n, 10_000_000n, 100_000_000n]);
});
test("every sum above the limit of one mint is a whole number of mints", () => {
  for (const n of needs) { const sum = roundCash(dollars(n)); assert.ok(sum < MINT_MAX || sum % MINT_MAX === 0n); }
});
test("above the largest sum the page refuses, and nothing is wrapped", () => {
  assert.throws(() => roundCash(dollars(100_000_000)), /smaller amount/);
});
test("test collateral follows the same rule", () => {
  for (const u of [1n, 99_999_999_999n, 10n ** 11n, 123_456_789_012n, 10n ** 12n]) { const sum = roundAsset(u); assert.ok(sum > u); assert.match(String(sum), /^10+$/); }
});

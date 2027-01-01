/** Run with `npm test`. The errors are the ones seen on chain 97 on 25 December 2026. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isLate, isRefusal, otherwise, relayerSaid, tryRival, Untested } from "../src/refusal.ts";

const named = (name: string, message: string, cause?: unknown) => Object.assign(new Error(message, { cause }), { name });
const clock = named("NoCiphertextError", "Delegated user decryption: Relayer API error [validation_failed]: Validation failed for 1 field in the request: startTimestamp");
const generic = named("DecryptionFailedError", "Failed to decrypt delegated encrypted values", new Error("fetch failed"));
const denied = named("DecryptionFailedError", "Failed to decrypt delegated encrypted values", named("AclUserDecryptionError", "Delegate 0xE6 is not delegated by 0x00 to user decrypt handle 0x68 on contract 0x11!"));
const label = (l: string) => ({ status: "failed", error: { label: l } });
const fails = (e: unknown) => () => Promise.reject(e);

test("only an answer of the access list is a refusal", () => {
  assert.ok(isRefusal(denied));
  assert.ok(isRefusal(named("NotEntitledError", "")));
  for (const e of [clock, generic, named("DelegationNotPropagatedError", "Delegated decryption was denied by the on-chain ACL check."), new Error("not authorized"), null]) assert.ok(!isRefusal(e));
});
test("a refusal proves nothing if the reader cannot open its own loan", async () => {
  await assert.rejects(tryRival(fails(clock), fails(denied)), Untested);
  await assert.rejects(tryRival(async () => null, fails(denied)), Untested);
});
test("a technical failure is not a refusal", async () => {
  for (const e of [clock, generic]) await assert.rejects(tryRival(async () => 5, fails(e)), Untested);
});
test("a real refusal, after its own loan was read", async () => {
  assert.deepEqual(await tryRival(async () => 5, fails(denied)), { said: "AccessRefused", own: 5 });
  assert.deepEqual(await tryRival(async () => 5, async () => relayerSaid(400, label("not_allowed_on_host_acl"))), { said: "not_allowed_on_host_acl", own: 5 });
});
test("an amount that comes out is reported as such", async () => {
  assert.deepEqual(await tryRival(async () => 5, async () => relayerSaid(200, { status: "succeeded" })), { said: null, own: 5 });
});
test("any other answer of the relayer throws", () => {
  assert.throws(() => relayerSaid(400, label("validation_failed")));
  assert.throws(() => relayerSaid(503, null));
});
test("an answer that did not come in time is found under the other errors", () => {
  assert.ok(isLate(named("RelayerRequestFailedError", "Request timed out after 60000ms", named("RelayerTimeoutError", ""))));
  for (const e of [clock, generic, denied, null]) assert.ok(!isLate(e));
});
test("after a late answer, the same amounts are never asked in the first words again", () => {
  const all = ["a", "b", "c"].map((handle) => ({ handle, contract: "v" })), words = (l: { handle: string }[]) => l.map((i) => i.handle).join("");
  assert.equal(words(otherwise(all, 0)), "abc");
  for (let late = 1; late < 9; late++) {
    const list = otherwise(all, late);
    assert.notEqual(words(list), "abc");
    assert.equal([...words(list)].sort().join(""), "abc");
  }
  const one = all.slice(0, 1), known = { handle: "k", contract: "v" };
  assert.equal(words(otherwise(one, 0, known)), "a");
  assert.deepEqual([1, 2].map((n) => words(otherwise(one, n, known))), ["ka", "ak"]);
  // Another contract may need another permit, and so another signature.
  assert.equal(words(otherwise(one, 1, { handle: "k", contract: "w" })), "a");
});

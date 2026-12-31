/** The page says when the private connection stopped, and only then. test/cut.mjs does it with the real network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pulse, SILENCE, TICK } from "../src/alive.ts";

test("many failures in a short time are not a dead tunnel, even after hours without a question", () => {
  let t = 0; const tell = pulse(() => t);
  tell(true); t = 9 * 3_600_000;
  for (let i = 0; i < 100; i++) assert.equal(tell(false), null);
});
test("one server that never answers is not a dead tunnel when another one does", () => {
  let t = 0; const tell = pulse(() => t);
  for (let i = 0; i < 100; i++, t += TICK) assert.equal(tell(i % 3 === 0), null);
});
test("one request that waits alone is enough, said once, then the first answer brings it back, and it can die again", () => {
  let t = 0; const tell = pulse(() => t);
  for (let round = 0; round < 2; round++) {
    const from = t, said: [string, number][] = [];
    for (let i = 0; i < 50; i++) { t += TICK; const s = tell(false); if (s) said.push([s, t - from]); }
    assert.deepEqual(said, [["dead", Math.ceil(SILENCE / TICK) * TICK + TICK]]);
    assert.equal(tell(true), "alive");
    assert.equal(tell(true), null);
  }
});

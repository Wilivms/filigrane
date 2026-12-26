/** The demo opens votes and rounds only for a visitor, and robots cannot make it spend more than its limit. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sinceMidnight, Sleep } from "../src/wake.js";

const MINUTE = 60_000;

test("the demo starts asleep, a visit wakes it, and it sleeps again six minutes after the last one", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
  const sleep = new Sleep(() => 0n, 100n);
  assert.equal(sleep.mood, "asleep");
  sleep.visit();
  assert.equal(sleep.mood, "awake");
  t.mock.timers.tick(5 * MINUTE);
  sleep.visit();
  t.mock.timers.tick(5 * MINUTE);
  assert.equal(sleep.mood, "awake");
  t.mock.timers.tick(MINUTE);
  assert.equal(sleep.mood, "asleep");
});

test("a robot that calls every ten seconds all day cannot pass the limit of the day", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26) });
  const payments: { at: number; wei: bigint }[] = [];
  const limit = 200n, sleep = new Sleep(() => sinceMidnight(payments), limit);
  const day = () => {
    for (let second = 0; second < 86_400; second += 10) {
      sleep.visit();
      if (second % 150 === 0 && sleep.mood === "awake") payments.push({ at: Date.now(), wei: 1n }); // a vote or a round
      t.mock.timers.tick(10_000);
    }
  };
  day();
  assert.equal(payments.length, 200);
  assert.equal(sleep.mood, "awake", "a new day has started");
  day();
  assert.equal(payments.length, 400);
});

test("at the limit a visit changes nothing, until midnight UTC", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 23, 58) });
  const payments = [{ at: Date.now(), wei: 100n }], sleep = new Sleep(() => sinceMidnight(payments), 100n);
  sleep.visit();
  assert.equal(sleep.mood, "resting");
  t.mock.timers.tick(3 * MINUTE);
  assert.equal(sleep.mood, "awake");
});

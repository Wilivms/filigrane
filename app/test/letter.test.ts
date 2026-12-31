/** The letters of the guardian, attacked without a network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Envelope, newSecret, pairingCode, Reader, readPairing, SIZE, Writer, type News } from "../src/letter.ts";

const secret = newSecret(), T = 1_800_000_000, H = `0x${"ab".repeat(32)}`;
const calm: News = { account: `0x${"11".repeat(20)}`, vault: `0x${"22".repeat(20)}`, seen: T, trial: false, state: 0, covered: true, checked: T - 60, values: [[H, "1"]], events: [] };
const pair = (news = calm, s = secret) => ({ page: new Reader(secret), guardian: new Writer<string>(s, 300, news) });

test("a page says hello and gets the news", async () => {
  const { page, guardian } = pair();
  assert.equal(page.state(T), "waiting");
  const answer = (await guardian.receive(await page.hello(T), "tag", T))!;
  assert.equal(answer.tag, "tag");
  assert.deepEqual(await page.receive(answer.letter, T + 1), calm);
  assert.equal(page.state(T + 2), "heard");
});

test("all letters have one size, whatever they say", async () => {
  const worst: News = { ...calm, covered: false, state: 2, values: Array.from({ length: 4 }, () => [H, String(2n ** 64n - 1n)]), events: Array.from({ length: 40 }, (_, i) => [T - i, `Not covered for ${i} hours. It asks for the verdict on a shortfall, because every check of a day found the vault short.`]) };
  for (const news of [calm, worst, { ...calm, seen: 0, state: null, covered: null, values: [] }]) {
    const { page, guardian } = pair(news), hello = await page.hello(T), { letter } = (await guardian.receive(hello, "t", T))!;
    assert.equal(hello.length, SIZE);
    assert.equal(letter.length, SIZE);
    const read = (await page.receive(letter, T))!;
    assert.equal(read.covered, news.covered);
    if (news === worst) assert.ok(read.events.length > 0 && read.events[0]![0] === T, "the newest event stays");
    for (const { letter: l } of await guardian.round(T + 300)) assert.equal(l.length, SIZE);
  }
});

test("a false guardian, a changed letter and a letter sent back to its writer are refused", async () => {
  const { page, guardian } = pair(), hello = await page.hello(T), { letter } = (await guardian.receive(hello, "t", T))!;
  assert.equal(await pair(calm, newSecret()).guardian.receive(hello, "t", T), null, "another secret does not even answer");
  const forged = new Writer<string>(newSecret(), 300, { ...calm, covered: false });
  const changed = new Uint8Array(letter); changed[500]! ^= 1;
  const without = await new Envelope(newSecret()).seal("guardian", { ...calm, session: page.session, n: 9, every: 300 });
  for (const bad of [changed, without, hello, letter.subarray(1), new Uint8Array(SIZE), new Uint8Array()]) assert.equal(await page.receive(bad, T), null);
  assert.equal(await guardian.receive(letter, "t", T), null, "its own letter is not a hello");
  assert.equal(page.refused, 6);
  assert.equal(page.news, null);
  assert.equal(forged.refused, 0);
  assert.ok(await page.receive(letter, T), "the true one still passes");
});

test("a letter that comes twice, late or from another session is refused", async () => {
  const { page, guardian } = pair(), hello = await page.hello(T), first = (await guardian.receive(hello, "t", T))!.letter;
  guardian.news = { ...calm, covered: false };
  const second = (await guardian.round(T + 300))[0]!.letter;
  assert.equal((await page.receive(second, T + 300))!.covered, false);
  assert.equal(await page.receive(second, T + 301), null, "twice");
  assert.equal(await page.receive(first, T + 302), null, "\"covered\" held back and given after \"not covered\"");
  assert.equal(page.news!.covered, false);
  assert.deepEqual([page.late, page.refused], [2, 0]);
  const next = new Reader(secret);
  await next.hello(T + 400);
  assert.equal(await next.receive(second, T + 400), null, "yesterday's report, shown to a page that has just opened");
  assert.equal(await guardian.receive(hello, "thief", T + 5), null, "a hello that comes twice does not send the reports somewhere else");
  assert.equal((await guardian.round(T + 301))[0]!.tag, "t");
  assert.equal(await guardian.receive(await new Reader(secret).hello(T - 7_200), "t", T), null, "a hello that waited two hours");
});

test("silence is said", async () => {
  const { page, guardian } = pair();
  const hello = await page.hello(T);
  assert.equal(page.state(T + 89), "waiting");
  assert.equal(page.state(T + 91), "silent", "it never answered");
  await page.receive((await guardian.receive(hello, "t", T))!.letter, T + 100);
  assert.equal(page.state(T + 100 + 749), "heard", "two beats can be lost");
  assert.equal(page.state(T + 100 + 751), "silent");
});

test("a page that has gone is forgotten, and a fifth page takes the place of the oldest", async () => {
  const { guardian } = pair(), pages = Array.from({ length: 5 }, () => new Reader(secret));
  for (const [i, p] of pages.entries()) await guardian.receive(await p.hello(T), `t${i}`, T);
  assert.deepEqual((await guardian.round(T + 1)).map((l) => l.tag), ["t1", "t2", "t3", "t4"]);
  await guardian.receive(await pages[2]!.hello(T + 600), "new", T + 600);
  assert.deepEqual((await guardian.round(T + 800)).map((l) => l.tag), ["new"], "with fresh ways to answer");
});

test("a pairing code is copied whole or not at all", () => {
  const address = `${"7".repeat(44)}.${"4".repeat(43)}@${"9".repeat(44)}`, code = pairingCode({ address, secret });
  assert.deepEqual(readPairing(` ${code}\n`), { address, secret });
  for (const bad of ["", address, code.slice(0, -1), code.slice(20), `${code}x`, code.replace("@", "")]) assert.throws(() => readPairing(bad), /pairing code/);
});

test("a guardian that starts again is heard at once, and its old letters stay refused", async () => {
  const { page, guardian } = pair(), old: Uint8Array[] = [];
  old.push((await guardian.receive(await page.hello(T), "t", T))!.letter);
  for (let i = 1; i < 50; i++) old.push((await guardian.round(T + i))[0]!.letter);
  for (const l of old) assert.ok(await page.receive(l, T + 60));
  const again = new Writer<string>(secret, 300, { ...calm, covered: false }), { letter } = (await again.receive(await page.hello(T + 70), "t", T + 70))!;
  assert.equal((await page.receive(letter, T + 70))?.covered, false);
  for (const l of old) assert.equal(await page.receive(l, T + 71), null);
  assert.equal((await page.receive((await again.round(T + 80))[0]!.letter, T + 80))?.covered, false);
});

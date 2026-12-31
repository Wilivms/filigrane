/**
 * Who worries? Prices fall, and two of the four lenders of a vault do. From the journals of the node and of the relayer alone,
 * this program names the two. Guessing is right half of the time.
 *
 *   node test/worry-attack.mjs worry.json            what worry.mjs wrote down from real pages
 *
 * The requests are real. When people open the page is not: it follows the model below. The program is given more than a server
 * has: it knows the model, it learns on worlds whose answer it is told, and it knows which addresses and which encrypted values
 * belong to whom. All the requests of one visit leave by one exit of the mixnet, so a single one that names a lender names them all.
 */
import { readFileSync } from "node:fs";

/** A repeatable source of chance. */
export function chance(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const MINUTE = 60, HOUR = 3_600, LENDERS = 4;
/** People, in seconds. The fall is at 0. A calm lender looks now and then. A worried one hears of the fall, looks, stays longer and comes back. */
export const MODEL = { before: 2 * HOUR, after: 2 * HOUR, calmEvery: 3 * HOUR, calmStays: 3 * MINUTE, hears: 6 * MINUTE, worriedEvery: 15 * MINUTE, worriedStays: 8 * MINUTE, poll: 30, beat: 300 };

/** Parts of the requests that name one lender and nobody else: they come back at each of its visits, and never in those of the others. */
export function namesOf(traces) {
  const seen = Array.from({ length: LENDERS }, () => []);
  for (const [name, [{ log }]] of Object.entries(traces)) {
    const parts = new Set();
    for (const { text } of log) for (const [hex] of text.matchAll(/[0-9a-f]{40,}/g)) for (let i = 0; i + 40 <= hex.length; i += 2) parts.add(hex.slice(i, i + 40));
    seen[Number(name[0])].push(parts);
  }
  const visits = seen.map((v) => v.reduce((m, set) => { for (const p of set) m.set(p, (m.get(p) ?? 0) + 1); return m; }, new Map()));
  return visits.map((mine, n) => new Set([...mine].filter(([p, times]) => times > 1 && visits.every((other, k) => k === n || !other.has(p))).map(([p]) => p)));
}
const naming = (names, text) => { for (const [hex] of text.matchAll(/[0-9a-f]{40,}/g)) for (let i = 0; i + 40 <= hex.length; i += 2) if (names.has(hex.slice(i, i + 40))) return true; return false; };

/** What one recorded piece of a visit gives to each journal. */
function digest(traces) {
  const names = namesOf(traces), out = {};
  for (const [name, [{ log }]] of Object.entries(traces)) {
    const n = Number(name[0]), kind = name.slice(2);
    (out[kind] ??= [])[n] = { node: log.filter((l) => l.to === "node").length, relayer: log.filter((l) => l.to === "relayer").length, bytes: log.reduce((s, l) => s + l.bytes, 0), named: log.some((l) => naming(names[n], l.text)) };
  }
  return out;
}

/** One world: the visits of four lenders, as the two journals show them. `way`: page, guardian, both, or "asks" for a page whose visitor reads each new answer. */
function world(random, pieces, way) {
  const wait = (mean) => -Math.log(1 - random()) * mean, order = [0, 1, 2, 3].sort(() => random() - 0.5), worried = new Set(order.slice(0, 2));
  const check = random() * HOUR, visits = [];
  for (let n = 0; n < LENDERS; n++) {
    const looks = [];
    if (way !== "guardian") {
      for (let t = -MODEL.before + wait(MODEL.calmEvery); t < MODEL.after; t += wait(MODEL.calmEvery)) looks.push([t, wait(MODEL.calmStays)]);
      if (worried.has(n)) for (let t = wait(MODEL.hears); t < MODEL.after; t += wait(MODEL.worriedEvery)) looks.push([t, wait(MODEL.worriedStays)]);
      looks.sort((a, b) => a[0] - b[0]);
    }
    let last = -Infinity;
    for (const [at, stays] of looks) {
      const checks = (t) => Math.floor((t - check) / HOUR), fresh = last > -Infinity && checks(at) > checks(last);
      const first = pieces[fresh ? "reopen after a check" : "reopen"][n], asks = way === "asks" && fresh && pieces["read the new answer"]?.[n], poll = pieces.poll[n], polls = Math.floor(stays / MODEL.poll);
      visits.push({ at, stays, name: first.named || (polls > 0 && poll.named) || first.relayer > 0 || asks ? n : null, node: first.node + polls * poll.node + (asks ? asks.node : 0), relayer: first.relayer + polls * poll.relayer + (asks ? asks.relayer : 0) });
      last = at + stays;
    }
    // The guardian names its account at each beat, with the same three messages whatever happens.
    if (way === "guardian" || way === "both") for (let t = -MODEL.before + random() * MODEL.beat; t < MODEL.after; t += MODEL.beat) visits.push({ at: t, stays: 40, name: n, node: 2, relayer: 1, beat: true });
  }
  return { worried, visits };
}
/** What the program looks at for one lender. A visit that names nobody counts a little for everybody. */
function features({ visits }, n) {
  const f = [];
  for (const beat of [false, true]) for (const after of [false, true]) {
    const some = visits.filter((v) => !!v.beat === beat && v.at >= 0 === after), mine = some.filter((v) => v.name === n), nobody = some.filter((v) => v.name === null), sum = (l, k) => l.reduce((s, v) => s + v[k], 0);
    f.push(mine.length + nobody.length / 4, Math.log1p(sum(mine, "node") + sum(nobody, "node") / 4), Math.log1p(sum(mine, "relayer")), Math.log1p(sum(mine, "stays") + sum(nobody, "stays") / 4), mine.length ? Math.min(...mine.map((v) => Math.abs(v.at))) / HOUR : 2);
  }
  return f;
}
/** Each lender against the three others of its vault: only what sets it apart can name it. */
const apart = (w) => { const all = Array.from({ length: LENDERS }, (_, n) => features(w, n)); return all.map((f) => f.map((x, i) => x - all.reduce((s, g) => s + g[i], 0) / LENDERS)); };

function learn(worlds) {
  const rows = worlds.flatMap((w) => apart(w).map((x, n) => [x, w.worried.has(n) ? 1 : 0])), size = rows[0][0].length;
  const scale = Array.from({ length: size }, (_, i) => Math.sqrt(rows.reduce((s, [x]) => s + x[i] ** 2, 0) / rows.length) || 1), weights = Array(size).fill(0);
  for (let round = 0; round < 400; round++) {
    const step = Array(size).fill(0);
    for (const [x, y] of rows) { const p = 1 / (1 + Math.exp(-x.reduce((s, v, i) => s + (v / scale[i]) * weights[i], 0))); x.forEach((v, i) => (step[i] += ((y - p) * v) / scale[i])); }
    weights.forEach((w, i) => (weights[i] = w * 0.999 + (step[i] / rows.length) * 0.5));
  }
  return (x) => x.reduce((s, v, i) => s + (v / scale[i]) * weights[i], 0);
}

/** The share of lenders told right, out of `test` worlds never seen before, and its 95% interval. The four answers of a world go together, so the interval counts worlds. */
export function attack(traces, way, { train = 300, test = 400, seed = 1 } = {}) {
  const random = chance(seed), pieces = digest(traces), make = (count) => Array.from({ length: count }, () => world(random, pieces, way)), score = learn(make(train));
  const right = make(test).map((w) => { const picked = apart(w).map((x, n) => [score(x) + random() * 1e-9, n]).sort((a, b) => b[0] - a[0]).slice(0, 2).map(([, n]) => n); return picked.filter((n) => w.worried.has(n)).length / 2; });
  const mean = right.reduce((a, b) => a + b, 0) / test, deviation = Math.sqrt(right.reduce((s, x) => s + (x - mean) ** 2, 0) / (test - 1)), half = (1.96 * deviation) / Math.sqrt(test);
  return { lenders: test * LENDERS, right: mean, low: mean - half, high: mean + half };
}
if (process.argv[1]?.endsWith("worry-attack.mjs")) {
  const { traces } = JSON.parse(readFileSync(process.argv[2], "utf8")), percent = (x) => `${(x * 100).toFixed(1)}%`;
  for (const [kind, all] of Object.entries(digest(traces))) console.log(kind.padEnd(24), all.map((d) => `${d.node}+${d.relayer}${d.named ? " named" : ""}`).join("  "));
  for (const way of ["page", "guardian", "both", "asks"]) { const r = attack(traces, way); console.log(`${way.padEnd(10)} ${percent(r.right)} of ${r.lenders} lenders told right, 95% interval ${percent(r.low)} to ${percent(r.high)}`); }
}

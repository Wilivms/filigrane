/**
 * Four visitors do the same things at the same moment: two with small amounts, two with large ones. Whoever reads the requests of
 * the pages must not be able to tell which is which: same questions, as many times, of the same size. Needs a local node.
 */
import { DIRECT, ask, failed, page, sleep } from "./browser.mjs";

const LISTEN = `{const f=window.fetch.bind(window);window.__log=[];window.fetch=async(i,o)=>{const r=new Request(i,o),b=r.method==='POST'?await r.clone().text():'';const a=await f(i,o);if(b.includes('jsonrpc'))for(const q of [JSON.parse(b)].flat())window.__log.push([q.method,JSON.stringify(q.params??[]).length]);return a}}`;
const S = "()=>{}", OFFER = "Model.db.offers.find(o=>o.to===Model.ME.lender).id";
/**
 * Small sums for two visitors, large ones for the others. The last loan is refused for both: the collateral does not cover it.
 * Both stay under the round sum of test dollars the page gets first: above it a second mint is public, and SECURITY.md says so.
 */
const SMALL = { pledge: 100, loan: 1, refused: 95 }, LARGE = { pledge: 200, loan: 99, refused: 100 };
const SETS = [SMALL, LARGE, LARGE, SMALL];
const STEPS = [
  ["open a vault", "fund", () => `Model.open(true,${S})`],
  ["pledge", "fund", (a) => `Model.deposit(0,${a.pledge},${S})`],
  ["offer a loan", "fund", () => `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:2},${S})`],
  ["lend", "lender", (a) => `Model.lend(${OFFER},${a.loan},${S})`],
  ["offer another", "fund", () => `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:2},${S})`],
  ["lend too much", "lender", (a) => `Model.lend(${OFFER},${a.refused},${S})`],
];
/** Lets the pages start each step together. */
let waiting = [];
const together = () => new Promise((go) => { waiting.push(go); if (waiting.length === SETS.length) { waiting.forEach((g) => g()); waiting = []; } });
// A page asks for a receipt again when a block comes. BNB Chain always has a next one. A local node makes none when nobody sends.
setInterval(() => ask("evm_mine").catch(() => {}), 1_000);
/** What each of the four asked, step by step. */
async function round() {
  const seen = SETS.map(() => []);
  await Promise.all(SETS.map((amounts, n) => page(0, async ({ run, until, check }) => {
    await run("Model.enterGuest('fund')");
    await until("Model.ME.fund&&!Model.partial", 30);
    for (const [name, seat, code] of STEPS) {
      await run(`Model.play('${seat}')`);
      await until(`Model.account()===Model.ME.${seat}`, 20);
      if (seat === "lender") await until("!!Model.db.offers.find(o=>o.to===Model.ME.lender)", 30);
      await sleep(1500);
      await together();
      await run("window.__log.length=0");
      const r = await run(`(${code(amounts)}).then(String,e=>'ERROR '+Model.error(e))`);
      await check(`visitor ${n + 1}: ${name}, ${r}`, !/ERROR/.test(r));
      await sleep(3000); // and what the page reads again afterwards
      seen[n].push(await run("window.__log"));
    }
  }, "#positions", DIRECT + LISTEN).then(() => { if (seen[n].length < STEPS.length) { console.log(`visitor ${n + 1} stopped, so nothing can be compared\n1 FAILED`); process.exit(1); } })));
  return seen;
}

/**
 * What the page sends and prepares must be alike one by one. What it reads again depends on the second the block arrives: a page
 * asks for two values together, or for four, and two visitors with the same amounts differ as often. So a question betrays the
 * amounts if both visitors of a side ask it and nobody of the other side, in two rounds. A signature and a gas price may be a byte
 * shorter: 6 characters.
 */
const WRITES = /^eth_(send|estimateGas|getTransactionCount|fillTransaction)/;
const sent = (log) => (log ?? []).filter(([m]) => WRITES.test(m)).sort(([m, x], [n, y]) => m.localeCompare(n) || x - y);
let wrong = 0;
const tell = (name, ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${what}`); if (!ok) wrong++; };
/** The questions that tell the two sides apart in this round, and how many kinds there were. */
function compare(seen) {
  for (const [i, [name]] of STEPS.entries()) {
    const [a, ...others] = seen.map((s) => sent(s[i])), list = (l) => l.map((q) => q.join(" ")).join(", ");
    const other = others.find((b) => !a.length || a.length !== b.length || !a.every(([m, x], k) => m === b[k][0] && Math.abs(x - b[k][1]) <= 6));
    tell(name, !other, other ? `${list(a)} AGAINST ${list(other)}` : `${a.length} requests sent or prepared, all alike`);
  }
  const shapes = seen.map((s) => new Set(s.flat().filter(([m]) => !WRITES.test(m)).map((q) => q.join(" "))));
  const all = [...new Set(shapes.flatMap((x) => [...x]))].sort();
  const asked = (kind, side) => shapes.filter((x, n) => SETS[n] === side && x.has(kind)).length;
  return { kinds: all.length, telling: all.flatMap((k) => (asked(k, SMALL) === 2 && !asked(k, LARGE) ? [`small only: ${k}`] : asked(k, LARGE) === 2 && !asked(k, SMALL) ? [`large only: ${k}`] : [])) };
}
const [first, second] = [compare(await round()), compare(await round())];
const twice = first.telling.filter((k) => second.telling.includes(k));
tell("everything read", !twice.length && first.kinds > 5, twice.length ? twice.join(", ") : `${first.kinds} kinds of questions, none tells the amounts`);
console.log(failed || wrong ? `${failed + wrong} FAILED` : "ALL PASSED");
process.exit(failed || wrong ? 1 : 0);

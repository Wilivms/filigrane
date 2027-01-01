/**
 * Two visitors do the same things at the same moment, each with other amounts. Whoever reads the requests of the two pages must
 * not be able to tell which is which: same questions, as many times, of the same size. Needs a local node.
 */
import { DIRECT, failed, page, sleep } from "./browser.mjs";

const LISTEN = `{const f=window.fetch.bind(window);window.__log=[];window.fetch=async(i,o)=>{const r=new Request(i,o),b=r.method==='POST'?await r.clone().text():'';const a=await f(i,o);if(b.includes('jsonrpc'))for(const q of [JSON.parse(b)].flat())window.__log.push([q.method,JSON.stringify(q.params??[]).length]);return a}}`;
const S = "()=>{}", OFFER = "Model.db.offers.find(o=>o.to===Model.ME.lender).id";
/**
 * Small sums for one, large ones for the other. The last loan is refused for both: the collateral does not cover it.
 * Both stay under the round sum of test dollars the page gets first: above it a second mint is public, and SECURITY.md says so.
 */
const SETS = [{ pledge: 100, loan: 1, refused: 95 }, { pledge: 200, loan: 99, refused: 100 }];
const STEPS = [
  ["open a vault", "fund", () => `Model.open(true,${S})`],
  ["pledge", "fund", (a) => `Model.deposit(0,${a.pledge},${S})`],
  ["offer a loan", "fund", () => `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:2},${S})`],
  ["lend", "lender", (a) => `Model.lend(${OFFER},${a.loan},${S})`],
  ["offer another", "fund", () => `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:2},${S})`],
  ["lend too much", "lender", (a) => `Model.lend(${OFFER},${a.refused},${S})`],
];
/** Lets the two pages start each step together. */
let waiting = [];
const together = () => new Promise((go) => { waiting.push(go); if (waiting.length === SETS.length) { waiting.forEach((g) => g()); waiting = []; } });
const seen = SETS.map(() => []);

await Promise.all(SETS.map((amounts, n) => page(0, async ({ run, until, check }) => {
  await run("Model.enterGuest('fund')");
  await until("Model.ME.fund&&!Model.partial", 30);
  for (const [name, seat, code] of STEPS) {
    await run(`Model.play('${seat}')`);
    await until(`Model.account()===Model.ME.${seat}`, 20);
    await sleep(1500);
    await together();
    await run("window.__log.length=0");
    const r = await run(`(${code(amounts)}).then(String,e=>'ERROR '+Model.error(e))`);
    await check(`visitor ${n + 1}: ${name}, ${r}`, !/ERROR/.test(r));
    await sleep(3000); // and what the page reads again afterwards
    seen[n].push(await run("window.__log"));
  }
}, "#positions", DIRECT + LISTEN)));

/**
 * What the page sends and prepares must be alike one by one. What it reads again depends on the second the block arrives, for
 * both visitors: there the kinds and the sizes must be alike. A signature and a gas price may be a byte shorter: 6 characters.
 */
const WRITES = /^eth_(send|estimateGas|getTransactionCount|fillTransaction)/;
const sent = (log) => (log ?? []).filter(([m]) => WRITES.test(m)).sort(([m, x], [n, y]) => m.localeCompare(n) || x - y);
let wrong = 0;
const tell = (name, ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${what}`); if (!ok) wrong++; };
for (const [i, [name]] of STEPS.entries()) {
  const [a, b] = seen.map((s) => sent(s[i])), list = (l) => l.map((q) => q.join(" ")).join(", ");
  const ok = a.length > 0 && a.length === b.length && a.every(([m, x], k) => m === b[k][0] && Math.abs(x - b[k][1]) <= 6);
  tell(name, ok, ok ? `${a.length} requests sent or prepared, all alike` : `${list(a)} AGAINST ${list(b)}`);
}
const shapes = seen.map((s) => [...new Set(s.flat().filter(([m]) => !WRITES.test(m)).map((q) => q.join(" ")))].sort());
const only = [0, 1].map((n) => shapes[n].filter((k) => !shapes[1 - n].includes(k)));
tell("everything read", !only.flat().length && shapes[0].length > 5, only.flat().length ? `only one visitor asked: ${only.map((o) => o.join(", ") || "nothing").join(" AGAINST ")}` : `${shapes[0].length} kinds of questions, all alike`);
console.log(failed || wrong ? `${failed + wrong} FAILED` : "ALL PASSED");
process.exit(failed || wrong ? 1 : 0);

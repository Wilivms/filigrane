/**
 * What Zama's relayer really receives from two lenders of one vault, word for word. Real passkey accounts, on a real network: each
 * lends, closes the page, and comes back twice, once with nothing new and once after the vault published a new answer.
 * The proof wanted: coming back sends the relayer one question, the same for both lenders, which names nobody.
 *
 *   node test/relayer.mjs https://filigrane-nu.vercel.app nym docs/routing/relayer.json
 *
 * Needs BSC testnet: on a local node the page has no relayer (see worry.mjs).
 */
import { writeFileSync } from "node:fs";
import { DIRECT, base, failed, page, rpc, sleep } from "./browser.mjs";
import { LISTEN } from "./listen.mjs";

if (rpc) throw new Error("This test needs the real relayer.");
const nym = process.argv[3] === "nym", file = process.argv[4], S = "()=>{}";
// With the private connection, or as with it: the same rules of the page, without the time of the mixnet.
const ROUTE = nym ? "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}" : DIRECT;
const later = () => { let go; const p = new Promise((r) => (go = r)); return Object.assign(p, { go }); };
const here = [later(), later()], terms = later(), lent = [later(), later()], first = later(), back = [later(), later()], second = later();
const out = { date: new Date().toISOString(), site: base, route: nym ? "nym" : "direct", vault: null, lenders: [], visits: {} };
const act = ({ run, check }, who) => async (what, code) => {
  const from = Date.now(), r = await run(`(async()=>{for(let i=0;;i++)try{return await (${code})}catch(e){if(i===2)return 'ERROR '+Model.error(e)+' | '+e.message;await new Promise(r=>setTimeout(r,4000))}})()`);
  return check(`${who}: ${what}, ${((Date.now() - from) / 1000).toFixed(1)} s${/ERROR/.test(r) ? `: ${r}` : ""}`, !/ERROR/.test(r));
};
const ready = (until) => until(`window.Model?.loaded&&!Model.partial${nym ? "&&Model.net.state==='ready'" : ""}`, 300);

const fund = page(0, async (hand) => {
  const { run, until, check } = hand, does = act(hand, "fund");
  await check("fund: the page is ready", until("window.Model?.loaded&&!Model.partial", 60)); // it does without Nym, in every run
  await run("Model.enterGuest('fund')"); await until("Model.account()&&Model.account()===Model.ME.fund", 60);
  await does("opens a vault", `Model.open(true,${S})`); await does("pledges $100K", `Model.deposit(0,100,${S})`);
  out.vault = await run("Model.own");
  for (const to of await Promise.all(here)) await does("proposes terms", `Model.propose({to:'${to}',rank:1,days:60,rate:3},${S})`);
  terms.go(); await Promise.all(lent);
  await does("checks the coverage, which publishes an answer", `Model.check('${out.vault}',${S})`); first.go();
  await Promise.all(back);
  // The next answer comes a third of the grace period later at the earliest.
  await sleep((await run("Math.min(1800,(Model.db.delays.grace??300)/3)")) * 1_000 + 20_000);
  await does("checks it again", `Model.check('${out.vault}',${S})`); second.go();
}, "#borrow", DIRECT, false);

const lenders = [0, 1].map((n) => page(0, async (hand) => {
  const { run, until, check, cdp } = hand, who = `lender ${n + 1}`, does = act(hand, who), mine = "Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0)";
  const open = async (button) => { await run("document.querySelector('#acc').click()"); await until(`document.querySelector('#in ${button}:not(:disabled)')`, 60); await run(`document.querySelector('#in ${button}').click()`); return check(`${who}: the passkey opens the account`, until("Model.method()==='passkey'&&Model.ME.lender&&!document.querySelector('#in').open", 90)); };
  /** Everything for the relayer during one visit, until nothing leaves for 20 seconds. */
  const visit = async (name, seen) => {
    if (name) { await cdp("Page.navigate", { url: "about:blank" }); await sleep(500); await cdp("Page.navigate", { url: `${base}/#positions` }); await sleep(1_000); await check(`${who}: the page is ready, ${name}`, ready(until)); await open("[data-a=old]"); }
    if (seen) await check(`${who}: ${seen[0]}`, until(seen[1], 240));
    for (let k = -1, now; (now = await run("window.__relayer.length")) !== k; await sleep(nym ? 20_000 : 8_000)) k = now;
    const sent = await run("window.__relayer");
    (out.visits[name || "first visit, with a loan"] ??= [])[n] = sent.filter((r) => r.method === "POST" || r.error).map((r) => ({ ...r, url: new URL(r.url).pathname }));
  };
  try {
    await check(`${who}: the page is ready`, ready(until));
    if (!(await open("[data-a=new]"))) return;
    const me = await run("Model.ME.lender"); out.lenders[n] = me; here[n].go(me);
    await terms; await run("Model.play('lender')");
    for (let k = 0; k < 60 && !(await run("Model.db.offers.some(o=>o.to===Model.ME.lender)")); k++) { await run("Model.refresh().then(()=>0,()=>0)"); await sleep(1_000); }
    await does("lends", `Model.lend(Model.db.offers.find(o=>o.to===Model.ME.lender).id,${10 + n},${S})`);
    await visit("", ["reads its loan", mine]); lent[n].go();
    await first; await visit("back after an answer", ["reads its loan and the answer: covered", `${mine}&&Model.db.loans.some(l=>l.who===Model.ME.lender&&l.told?.covered)`]); back[n].go();
    await second; await visit("back after a second answer", ["reads the new answer", `${mine}&&Model.db.loans.some(l=>l.who===Model.ME.lender&&l.told?.covered)`]);
  } finally { for (const p of [here[n], lent[n], back[n]]) p.go(); }
}, "#lend", ROUTE + LISTEN, false));
await Promise.all([fund, ...lenders]);
if (file) writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);

let bad = failed;
const rule = (name, ok) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${name}`); };
for (const [name, [a = [], b = []]] of Object.entries(out.visits)) {
  console.log(`${name}: ${a.length} and ${b.length} questions, ${[...new Set([...a, ...b].map((r) => `${r.url} {${Object.keys(JSON.parse(r.body || "{}")).join(", ")}}`))].join(" ; ")}`);
  if (!name.startsWith("back") || !nym) continue;
  rule(`${name}: both asked something`, a.length > 0 && b.length > 0);
  rule(`${name}: only public answers are asked`, [...a, ...b].every((r) => r.url.endsWith("/public-decrypt")));
  rule(`${name}: no account, no key and no signature in them`, ![...a, ...b].some((r) => out.lenders.some((l) => JSON.stringify(r).toLowerCase().includes(l.slice(2).toLowerCase())) || /signature|publicKey|userAddress/i.test(r.body)));
  const words = (l) => JSON.stringify([...new Set(l.map((r) => `${r.url} ${JSON.stringify(r.headers)} ${r.body}`))].sort());
  rule(`${name}: word for word the same for both`, words(a) === words(b));
}
console.log(bad ? `${bad} FAILED` : "ALL PASSED");
process.exit(bad ? 1 : 0);

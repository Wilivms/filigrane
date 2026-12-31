/**
 * Measures the site through the Nym network and without it, for docs/ROUTING-REPORT.md. Real uses, on BSC testnet: the page is
 * driven as a visitor would, with accounts of its own. Writes one JSON file. `npm run report` in scripts runs everything.
 *
 * On a local node it is a test of the same uses, without Nym: `npm run test:uses`.
 *
 *   node test/routes.mjs http://localhost:8123 nym|direct loads|uses|address <file> [runs]
 */
import { writeFileSync } from "node:fs";
const [, , , route, part, file, runs = "10"] = process.argv, N = Number(runs), nym = route === "nym";
const { page, pass, rpc, sleep } = await import("./browser.mjs");
const FIRST = nym ? "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}" : "";
const out = { route, part, date: new Date().toISOString(), runs: N, measures: {}, failures: [], hosts: {} };
const save = () => writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
const add = (what, ms) => { (out.measures[what] ??= []).push(Math.round(ms)); save(); console.log(`${route} ${what}: ${(ms / 1000).toFixed(1)} s`); };
const failed = (what, why) => { out.failures.push({ what, why: String(why).split("\n")[0].slice(0, 160) }); save(); console.log(`${route} ${what} FAILED: ${why}`); };
/** Which servers the page used. The visitor's address never enters the file. */
const hosts = async (run) => { for (const [host, r, count, bad] of JSON.parse(await run("JSON.stringify([...Model.net.flows.values()].map(f=>[f.host,f.route,f.count,f.failed]))"))) { const h = (out.hosts[`${host} (${r})`] ??= { requests: 0, failed: 0 }); h.requests += count; h.failed += bad; } save(); };

// The address that one and the same server sees. The real one never enters the file: 203.0.113.7 is an address kept for examples.
if (part === "address")
  await page(0, async ({ run, until }) => {
    if (!(await until("window.Model?.loaded", 180))) return failed("open the page", "not read");
    const seen = await run("Model.trace()").catch(() => null), real = await fetch("https://api.ipify.org").then((r) => r.text());
    if (!seen) return failed("ask for the address", "no answer");
    out.address = { service: "api.ipify.org", sees: seen === real.trim() ? "203.0.113.7" : seen, same: seen === real.trim() };
    console.log(`${route} the server sees ${out.address.sees}`);
  }, "#attack", FIRST, false);

if (part === "loads")
  for (let i = 0; i < N; i++) await page(0, async ({ run, until }) => {
    const from = Date.now();
    if (nym && !(await until("window.Model?.net?.state==='ready'", 100))) return failed("open the page", "the tunnel did not open");
    if (nym) add("tunnel and first contacts", Date.now() - from);
    if (!(await until("window.Model?.loaded", 120))) return failed("open the page", "the vault was not read");
    add("open the page and read the demo vault", Date.now() - from);
    if (!(await until("!Model.partial", 120))) return failed("read every vault", "too slow");
    add("read every vault", Date.now() - from);
    // How many times the page was opened again to change a tunnel that did not work.
    out.retries = (out.retries ?? 0) + Number(await run("performance.getEntriesByType('navigation')[0]?.type==='reload'?1:0"));
    await hosts(run);
  }, "#activity", FIRST, false);

if (part === "uses")
  await page(0, async ({ run, until }) => {
    if (!(await until("window.Model?.loaded&&!Model.partial", 180))) return failed("open the page", "not read");
    const act = async (what, code, timed = true) => {
      const r = JSON.parse(await run(`(async()=>{const t=performance.now();try{const v=await Promise.race([(${code}),new Promise((_,no)=>setTimeout(()=>no(new Error('nothing after five minutes')),300000))]);return JSON.stringify([performance.now()-t,v??null])}catch(e){return JSON.stringify([performance.now()-t,null,Model.error(e)])}})()`));
      if (r[2]) failed(what, r[2]); else if (timed) add(what, r[0]); else console.log(`${route} (${what})`);
      if (r[2] && (await run("Model.net.state==='failed'"))) throw new Error("the private connection stopped"); // what follows would only fail too
      return r[2] ? undefined : r[1];
    };
    const S = "()=>{}", as = async (seat) => { await run(`Model.play('${seat}')`); await until(`Model.account()===Model.ME.${seat}`, 30); await run("Model.refresh()"); };
    await run("Model.enterGuest('fund')");
    await until("Model.account()&&Model.account()===Model.ME.fund", 60);
    if (!rpc) for (let i = 0; i < N; i++) for (const [name, ms, error] of (await act("probe", `Model.probe(${S})`, false)) ?? []) if (error) failed(name.toLowerCase(), error); else add(name.toLowerCase(), ms);
    // A vault of its own, a lender that lends N times, then the three other lenders that a vote needs.
    const loans = N, votes = Math.ceil(N / 4);
    await act("create a vault", `Model.open(true,${S})`);
    await act("deposit", `Model.deposit(0,100,${S})`);
    for (let i = 0; i < loans; i++) await act("propose terms", `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:3},${S})`);
    await as("lender");
    await act("get test dollars", `Model.faucet(${S})`, false);
    for (let i = 0; i < loans; i++) await act("lend", `Model.lend(Model.db.offers.find(o=>o.to===Model.account()).id,1,${S})`);
    for (let i = 0; i < N; i++) await act("decrypt my loan", "Model.again()");
    await as("fund");
    await act("three more lenders", `Model.practice(${S})`, false);
    const v = await run("Model.own");
    for (let i = 0; i < votes; i++) {
      // The page also plays three lenders who vote: the time between two of its steps is one vote.
      const others = await act("ask for a vote", `(async()=>{const at=[];await Model.ask(1,1,s=>{if(/are voting/.test(s))at.push(performance.now())});return at})()`, false);
      for (let k = 1; k < (others?.length ?? 0); k++) add("vote", others[k] - others[k - 1]);
      await as("lender");
      await act("vote", `Model.vote('${v}',0,${S})`);
      await as("fund");
      await act("count the votes", `Model.conclude('${v}',${S})`);
      for (let k = 0; k < Math.ceil(N / votes) && out.offers !== N; k++) {
        if ((await act("ask lenders in secret", `Model.openTender({amount:10,rate:5,days:60,minutes:15,invite:[Model.ME.lender]},${S})`)) === undefined) continue;
        await as("lender");
        await act("answer a tender", `Model.offer(Model.db.tenders.find(t=>t.v==='${v}'),1,3,0,${S})`);
        out.offers = (out.offers ?? 0) + 1;
        await as("fund");
        await act("cancel the tender", `Model.cancelTender('${v}',${S})`, false);
        await act("pay the offers back", `Model.countTender('${v}',${S})`, false);
      }
      // The contract makes the fund wait between two votes.
      if (i < votes - 1) { const ends = await run(`(Model.books('${v}')?.exc?.ends??0)+Model.db.delays.voteCooldown*1000-Date.now()`); if (rpc) await pass(Math.ceil(Math.max(0, ends) / 1000) + 2); else await sleep(Math.max(0, ends) + 5_000); await run("Model.refresh()"); }
    }
    await hosts(run);
  }, "#activity", FIRST, false);
save();
process.exit(rpc && out.failures.length ? 1 : 0); // on a local node nothing may fail


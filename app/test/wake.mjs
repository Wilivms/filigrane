/**
 * The page in front of a demo that sleeps. On a local node filled by `npm run seed`, an hour after its last vote, with
 * the server (`npm run keep`) and the site (`npm run serve`) running:
 *
 *   npm run test:wake -- http://localhost:8123
 *
 * AWAY=1 : the server is down. The page must work, and promise nothing.
 */
import { failed, page, rpc } from "./browser.mjs";

if (!rpc) throw new Error("local node only");
const text = "document.querySelector('main').innerText";
// The call waits for `__go`, so that the page can be looked at before the demo wakes. The server then hears it three seconds
// late, because a local round opens before anyone could read that it is opening.
const HOLD = "{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{if(String(i).includes('/api/wake')){while(!window.__go)await new Promise(r=>setTimeout(r,50));if(!window.__slow)return f(i,o);setTimeout(()=>f(i,o),3e3);return new Response('{\"state\":\"awake\"}')}return f(i,o)}}";
await page(0, async ({ run, until, check, sleep }) => {
  await check("the demo sleeps: no vote, no round", run("!Model.db.votes.some(v=>v.ends>Date.now())&&!Model.db.sale?.open"));
  await check("the home page reads Lender A at once", run("Model.peek('lenderA').then(p=>p.lenders.find(l=>l.name==='Lender A').claim>0)"));
  await check("and Lender B is refused", run("Model.peek('lenderA').then(p=>Model.tryAs('lenderA',p.lenders.find(l=>l.name==='Lender B').handle)).then(r=>!!r.said)"));
  for (const kind of ["read", "take", "copy", "force"]) await check(`the Attack page works: ${kind}`, run(`Model.attack('${kind}',()=>{}).then(r=>!!r.said)`));
  // The message can be short: every state of the page is noted.
  await run("window.__said='';setInterval(()=>{window.__said+=document.querySelector('main').innerText},30)");
  if (!process.env.AWAY) await run("location.hash='auctions'");
  await sleep(300);
  await run(`window.__slow=${!process.env.AWAY};window.__go=1`);
  if (process.env.AWAY) {
    await until("performance.now()>9000", 12);
    await run("location.hash='auctions'");
    await check("the server is down: the page promises nothing", until(`/Bids are closed/.test(${text})&&!/is opening/.test(${text})`, 10));
    return;
  }
  await check("the round opens", until("Model.db.sale?.open", 20));
  await check("until then, the page said that it was opening", run("/A new sale is opening. This takes a few seconds/.test(window.__said)&&!/sleeps/.test(window.__said)"));
  await check("and the page shows it", until(`/Sealed bids close in/.test(${text})`, 5));
  await run("location.hash='positions'");
  await check("the vote is open too, and shown", until(`Model.db.votes.length&&/points more/.test(${text})`, 20));
}, "#attack", HOLD);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

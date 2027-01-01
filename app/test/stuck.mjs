/**
 * A question to Zama's relayer that stays in its queue and never gets an answer. The library would wait for an hour, and the page
 * with it. The page has to give up after a minute and ask again, in other words: the same ones get the same stuck job. Needs BSC testnet: node test/stuck.mjs <the site, or a build of it>
 */
import { failed, page } from "./browser.mjs";

/** The first job never ends: each time the page comes back for it, the relayer says "queued". */
const STUCK = `{const f=window.fetch.bind(window);let job=null;window.__stuck=0;window.fetch=async(i,o)=>{const u=String(i?.url??i),m=(o?.method??i?.method??'GET').toUpperCase();
  if(job&&u.includes(job)&&m==='GET'){window.__stuck++;return new Response(JSON.stringify({status:'queued',requestId:'00000000-0000-4000-8000-000000000000'}),{status:202,headers:{'content-type':'application/json','retry-after':'3'}})}
  const r=await f(i,o);if(!job&&m==='POST'&&/user-decrypt/.test(u)){job=(await r.clone().json()).result?.jobId??null}return r}}`;
const LIMIT = 90; // seconds: the page waits 60 for an answer, and its next pass comes within 8
await Promise.all([
  page(0, async ({ until, check, click }) => {
    await check("the card of the home page asks for a loan", (await click("main button", "Lender A", 30)) && until("window.__stuck>=2", 60));
    await check("it gives up, and offers to ask again", until("document.querySelector('[data-again2]')", LIMIT));
    await check("asked again, the loan is read", (await click("[data-again2]")) && until("/\\d/.test(document.querySelector('#wl [data-o=\"Lender A\"]')?.textContent)", 45));
  }, "#home", STUCK, false),
  page(0, async ({ run, until, check }) => {
    await until("window.Model?.loaded&&!Model.partial", 60); await run("void Model.viewAs('lenderA')");
    await check("an account reads its loan", until("window.__stuck>=2", 60));
    const from = Date.now();
    await check("the page gives up, and asks again by itself", until("Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0)", LIMIT));
    console.log(`     after ${((Date.now() - from) / 1000).toFixed(0)} s`);
    await check("and has read everything", until("Model.db.reading==='all'", 30));
  }, "#positions", STUCK, false),
]);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

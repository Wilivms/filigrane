/**
 * What goes wrong at the worst moment of a loan: two clicks instead of one, a tab closed while the transaction travels, another page opened, the same
 * account in two tabs, a service of Zama that refuses, a node that answers nonsense. Whatever happens, one wish makes one loan.
 *
 *   npm run test:failures -- http://localhost:8123      on a local node. ONLY=twice, closed, elsewhere, tabs, zama or node runs one part.
 */
import { DIRECT, ask, circulate, failed, page, rpc, sleep } from "./browser.mjs";

if (!rpc) throw new Error("This test breaks things on purpose: run it on a local node.");
const S = "()=>{}", mine = "Model.db.loans.filter(l=>l.who===Model.ME.lender)", offer = "Model.db.offers.find(o=>o.to===Model.ME.lender)";
const ready = `location.hash==='#lend'&&!!document.getElementById('amt')&&[...document.querySelectorAll('#lend .tk .btn')].some(b=>!b.disabled)`;
const said = "[...document.querySelectorAll('main .tk')].map(e=>e.innerText).join(' ').slice(0,300)";
const text = async (t) => console.log(`     ${String(await t.run(said).catch(String)).replace(/\s+/g, " ")}`);

/** A fund with $100K of collateral offers loans to the other seat of the visitor, which opens Lend. */
async function offered({ run, until, check }, ranks = [1]) {
  await run("Model.enterGuest('fund')");
  await until("Model.ME.fund&&!Model.partial", 30);
  for (const code of [`Model.open(true,${S})`, `Model.deposit(0,100,${S})`, ...ranks.map((rank) => `Model.propose({to:Model.ME.lender,rank:${rank},days:60,rate:2},${S})`)]) {
    const r = await run(`(${code}).then(String,e=>'ERROR '+Model.error(e))`);
    if (r !== "1") await check(`the fund prepares: ${r}`, false);
  }
  await run("document.querySelector('#seat [data-r=lender]').click();location.hash='lend'");
  await check("the lender sees the offer", until(`Model.account()===Model.ME.lender&&${offer}&&${ready}`, 60));
}
/** After a reload the page opens on the side of the fund, and offers to continue as the lender. */
async function back(tab) {
  await tab.until("window.Model?.loaded&&Model.ME.lender&&Model.account()", 60);
  await sleep(1500);
  if ((await tab.run("Model.account()!==Model.ME.lender"))) await tab.click("main button", "Continue as the lender", 15);
  return tab.until("Model.account()===Model.ME.lender", 15);
}
/** What the chain says: the loans of this lender, and the sum of them. */
const loans = ({ run }) => run(`Model.refresh().then(()=>JSON.stringify(${mine}.map(l=>l.claim)))`).then(JSON.parse);
const one = async (t, amount) => { await t.until(`${mine}.length>0&&${mine}[0].claim!==null`, 60); await sleep(4000); const l = await loans(t); return t.check(`one loan, of the amount asked: ${JSON.stringify(l)}`, l.length === 1 && Math.abs(l[0] - amount * 1.02) < 0.01); };
const button = (t) => t.run(`(()=>{const b=[...document.querySelectorAll('#lend .tk form .btn')].find(b=>!b.disabled);b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
const press = async (t, [x, y], count = 1) => { for (const type of ["mousePressed", "mouseReleased"]) await t.cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: count }); };
const fill = (t, k) => t.run(`{const e=document.getElementById('amt');e.value=${k};e.dispatchEvent(new Event('input',{bubbles:true}))}`);

/** An impatient hand: a double click, then a third one, then Enter in the field. */
async function twice(t) {
  await offered(t);
  await fill(t, 20);
  const at = await button(t);
  await press(t, at); await press(t, at, 2); await press(t, at);
  await t.run("document.getElementById('amt')?.form.requestSubmit()");
  await one(t, 20);
}

/** The tab closes just after each transaction of a loan has left, or just before. Later the visitor comes back. */
const CUT = `window.__left=null;{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(!/eth_sendRawTransaction/.test(b)||window.__left===null)return f(i,o);if(window.__left>0){window.__left--;return f(i,o)}if(window.__after)await f(i,o);window.__closed=true;return new Promise(()=>{})}}`;
const closed = (after, n) => async (t) => {
  const site = process.argv[2] ?? "http://localhost:8123";
  await offered(t);
  await fill(t, 20);
  await t.run(`window.__after=${after};window.__left=${n}`);
  await press(t, await button(t));
  await t.check("the tab closes in the middle", t.until("window.__closed", 60));
  await t.cdp("Page.navigate", { url: "about:blank" });
  await sleep(3000);
  await t.cdp("Page.navigate", { url: `${site}/#lend` });
  await t.check("the accounts come back with the tab", back(t));
  await sleep(2500);
  if ((await loans(t)).length) console.log("     the loan was already made");
  else {
    if (!(await t.check("the offer is still there", t.until(ready, 60)))) return text(t);
    await fill(t, 20);
    await press(t, await button(t));
  }
  await one(t, 20);
};

/** The loan leaves and is made, but from then on no answer comes back. The page does not know: it must not say that nothing moved. */
const DEAF = `window.__deaf=null;{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(window.__deaf===null||!/jsonrpc/.test(b))return f(i,o);if(window.__deaf<=0)return new Response('{}',{status:503});const a=await f(i,o);if(/eth_sendRawTransaction/.test(b)&&--window.__deaf<=0)return new Response('{}',{status:503});return a}}`;
async function unsure(t) {
  await offered(t);
  await fill(t, 20);
  await t.run("window.__deaf=3");
  await press(t, await button(t));
  await t.until("window.__deaf===0", 60);
  await t.check("the page gives up in the end", t.until("[...document.querySelectorAll('#lend .tk form .btn')].some(b=>!b.disabled)", 150));
  await text(t);
  const words = await t.run("document.querySelector('#lend .tk .say').innerText");
  await t.run("window.__deaf=null");
  await one(t, 20);
  await t.check(`and it did not say that nothing moved: ${words}`, !/Nothing (moved|was sent)/.test(words));
}

/** A browser can duplicate a tab, accounts included. Both lend at the same moment, one offer each. */
async function tabs(t) {
  await offered(t, [1, 2]); // a fund keeps one offer for each rank and each lender
  const kept = await t.run("JSON.stringify(Object.entries(sessionStorage))");
  const two = await t.tabTo("#home");
  await two.until("document.readyState==='complete'", 30);
  await two.run(`for(const [k,v] of ${kept})sessionStorage.setItem(k,v);location.hash='lend';location.reload()`);
  await t.check("the second tab has the same account", (await back(two)) && two.until("Model.db.offers.filter(o=>o.to===Model.ME.lender).length===2", 60));
  const take = (n, k) => `Model.lend(Model.db.offers.filter(o=>o.to===Model.ME.lender).map(o=>o.id).sort()[${n}],${k},${S}).then(String,e=>'ERROR '+Model.error(e))`;
  const out = await Promise.all([t.run(take(0, 20)), two.run(take(1, 10))]);
  console.log(`     first tab: ${out[0]}. Second tab: ${out[1]}`);
  // One may be told to start again, in words. Then it does.
  for (const [n, tab, k] of [[0, t, 20], [1, two, 10]]) if (out[n] !== "1") {
    await t.check("the tab that failed says why in words", !/0x|undefined|\[object|nonce/i.test(out[n]) && out[n].length > 15);
    await sleep(3000);
    await tab.run("Model.refresh()");
    const left = await tab.run("Model.db.offers.filter(o=>o.to===Model.ME.lender).length");
    if (left) console.log(`     again: ${await tab.run(take(0, k))}`);
  }
  await sleep(3000);
  for (const tab of [t, two]) { await tab.run("Model.refresh()"); await tab.until(`${mine}.length&&${mine}.every(l=>l.claim!==null)`, 30); }
  const sums = await Promise.all([t, two].map((tab) => tab.run(`${mine}.reduce((n,l)=>n+l.claim,0)`)));
  await t.check(`both tabs read both loans, $20.4K, and $10.2K less the fifth that stays in the vault: ${sums}`, sums.every((x) => Math.abs(x - 28.56) < 0.01));
  await t.check("the offers are both used", (await t.run("Model.db.offers.filter(o=>o.to===Model.ME.lender).length")) === 0);
}

/** The service that decrypts refuses in the middle, then comes back. */
async function zama(t) {
  await offered(t);
  await fill(t, 20);
  await t.run("window.__down=true");
  await press(t, await button(t));
  await t.until("[...document.querySelectorAll('#lend .tk .btn')].some(b=>!b.disabled)||Model.db.loans.some(l=>l.who===Model.ME.lender)", 120);
  await text(t);
  await t.run("window.__down=false");
  await sleep(1500);
  if (!(await loans(t)).length) { await t.until(ready, 30); await fill(t, 20); await press(t, await button(t)); }
  await one(t, 20);
}

/** The node sends back an empty page, an error, another chain's number or no answer to half of the questions, in the middle of a loan. */
const MAD = `{const f=window.fetch.bind(window);window.__mad=false;let n=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(!window.__mad||!/jsonrpc/.test(b)||n++%2)return f(i,o);const k=(n>>1)%4;return k===0?new Response('<html>busy</html>',{headers:{'content-type':'text/html'}}):k===1?new Response('{"jsonrpc":"2.0","id":1,"error":{"code":-32005,"message":"limit exceeded"}}',{status:200}):k===2?new Response('',{status:502}):new Response('too many',{status:429})}}`;
async function node(t) {
  await offered(t);
  await fill(t, 20);
  await t.run("window.__mad=true");
  await press(t, await button(t));
  await sleep(1000);
  const ended = await t.until("[...document.querySelectorAll('#lend .tk form .btn')].some(b=>!b.disabled)||Model.db.loans.some(l=>l.who===Model.ME.lender)", 150);
  await t.check("the loan ends, or the page gives the button back", ended);
  await text(t);
  await t.run("window.__mad=false");
  await sleep(6000);
  if (!(await loans(t)).length) { await t.until(ready, 40); await fill(t, 20); await press(t, await button(t)); }
  await one(t, 20);
}

/** A loan is still on its way when the visitor opens another page and types an address there. The end of the loan must not erase it. */
const HELD = `window.__held=false;{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/eth_sendRawTransaction/.test(b))while(window.__held)await new Promise(r=>setTimeout(r,100));return f(i,o)}}`;
async function elsewhere(t) {
  await offered(t);
  await fill(t, 20);
  await t.run("window.__held=true");
  await press(t, await button(t));
  await sleep(2500);
  await t.run("location.hash='activity'");
  await t.until("document.querySelector('#activity [data-access=give]')", 20);
  await t.run("document.querySelector('#activity [data-access=give]').click()");
  const address = "0x" + "a1".repeat(20), typed = "document.getElementById('aw')?.value";
  await t.run(`{const e=document.getElementById('aw');e.focus();e.value='${address}';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()}`);
  await t.check("the loan is still on its way", t.run(`!${mine}.length`));
  await t.run("window.__held=false");
  await t.check("then it is made", t.until(`${mine}.length>0`, 60));
  await sleep(5000);
  await t.check("and what was typed on the other page is still there", t.run(`${typed}==='${address}'`));
  await t.run("location.hash='lend'");
  await one(t, 20);
}

await circulate();
const only = process.env.ONLY, parts = { twice: [twice, ""], 
  "closed before the first transaction": [closed(false, 0), CUT], "closed after the first transaction": [closed(true, 0), CUT], "closed before the second transaction": [closed(false, 1), CUT], "closed after the second transaction": [closed(true, 1), CUT], "closed before the third transaction": [closed(false, 2), CUT], "closed after the third transaction": [closed(true, 2), CUT],
  elsewhere: [elsewhere, HELD], unsure: [unsure, DEAF],  tabs: [tabs, ""], zama: [zama, ""], node: [node, MAD] };
for (const [name, [work, first]] of Object.entries(parts)) if (!only || name.startsWith(only)) { console.log(`-- ${name}`); await page(0, work, "#positions", DIRECT + first); }
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

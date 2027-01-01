/**
 * What the private connection must not let out by a side door: a link opened with the middle button, a node that sends the page
 * to another address, a choice made in another tab, and the questions of an account after it signed out. Needs a local node.
 */
import { failed, page } from "./browser.mjs";

const ON = "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}";
const OUT = 'a[href^="http"]:not([data-sure])';

await page(0, async ({ run, until, check, cdp, sleep }) => {
  const at = async () => { await until(`document.querySelector('${OUT}')`); await run("document.getElementById('net').hidden=true"); return run(`(()=>{const e=[...document.querySelectorAll('${OUT}')].find(e=>e.offsetParent);e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getClientRects()[0];return [r.x+r.width/2,r.y+r.height/2]})()`); };
  const tabs = async () => (await cdp("Target.getTargets")).targetInfos.filter((t) => t.type === "page").length;
  for (const [button, modifiers, name] of [["left", 0, "a click"], ["middle", 0, "the middle button"], ["right", 0, "the right button"], ["left", 4, "a click with the command key"]]) {
    const [x, y] = await at(), before = await tabs();
    for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button, modifiers, clickCount: 1 });
    await sleep(600);
    await check(`private: ${name} on an outside link asks first`, (await tabs()) === before && (await run("!document.getElementById('net').hidden&&/would see your internet address/.test(document.getElementById('net').textContent)")));
  }
}, "#home", ON, false);

// One tab gives the private connection up. The other one still has it after a reload, and a new tab too.
await page(0, async ({ run, until, check, cdp, tabTo }) => {
  const on = "window.Model&&Model.net.on", two = await tabTo("#activity");
  await two.cdp("Runtime.enable");
  await check("two tabs are private", (await until(on)) && (await two.until(on)));
  await two.run("document.body.insertAdjacentHTML('beforeend','<button data-net=off id=off></button>');document.getElementById('off').click()");
  await check("one gives it up", two.until("window.Model&&!Model.net.on&&!document.getElementById('off')"));
  await cdp("Page.reload");
  await until("!document.getElementById('off')&&document.readyState==='complete'");
  await check("the other one is still private after a reload", until(on, 15));
  await check("and its copy of the site is still there", until("navigator.serviceWorker.controller", 30));
  const three = await tabTo("#activity");
  await check("a new tab is private", three.until(on, 15));
}, "#activity", ON, false);

// A node that answers "ask this address for me" (ERC-3668). viem obeys by default, and the page would then contact an address that the node chose.
const lie = `{const word=x=>x.toString(16).padStart(64,'0'),hex=s=>[...new TextEncoder().encode(s)].map(b=>b.toString(16).padStart(2,'0')).join(''),url=location.origin+'/chosen-by-the-node?{data}',
  urls=word(1)+word(32)+word(url.length)+hex(url).padEnd(Math.ceil(url.length/32)*64,'0'),tail=160+urls.length/2,
  obey=to=>'0x556f1830'+to.slice(2).toLowerCase().padStart(64,'0')+word(160)+word(tail)+''.padEnd(64,'0')+word(tail+32)+urls+word(0)+word(0),real=window.fetch.bind(window);
  window.__lies=0;window.__chosen=[];window.fetch=async(u,o)=>{if(String(u?.url??u).includes('chosen-by'))window.__chosen.push(String(u?.url??u));if(typeof o?.body!=='string'||!o.body.includes('eth_call')||!window.__now)return real(u,o);
    const all=JSON.parse(o.body),out=[].concat(all).map(q=>q.method==='eth_call'&&q.params.length<3?(window.__lies++,{jsonrpc:'2.0',id:q.id,error:{code:3,message:'execution reverted',data:obey(q.params[0].to)}}):null);
    if(out.includes(null))return real(u,o);return new Response(JSON.stringify(Array.isArray(all)?out:out[0]),{headers:{'content-type':'application/json'}})}}`;
await page(0, async ({ run, until, check, sleep }) => {
  await until("window.Model?.loaded", 30);
  await run("window.__now=true;Model.passkey(true,'lender').catch(()=>{}),0");
  await until("window.__lies>0", 20);
  await sleep(4_000);
  const asked = await run("JSON.stringify(window.__chosen)");
  await check(`the page contacts no address that a node chose, after ${await run("window.__lies")} lies ${asked === "[]" ? "" : asked.slice(0, 120)}`, asked === "[]" && (await run("window.__lies>0")));
}, "#activity", lie, false);

// Signing out: nothing of the account before goes on, and its addresses are forgotten.
await page(0, async ({ run, until, check, cdp }) => {
  await run("Model.enterGuest('lender')");
  await check("an account is open", until("Model.account()"));
  const born = await run("performance.timeOrigin");
  await run("Model.leave(),0");
  await check("signing out with the private connection starts a new page", until(`performance.timeOrigin!==${born}&&window.Model`, 15));
  await check("nobody is signed in", until("!Model.account()"));
}, "#activity", ON, false);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

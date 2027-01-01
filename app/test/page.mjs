/**
 * The page in a real browser, with a wrong clock and with a decryption service that is down. Nothing is sent onchain.
 *
 *   npm run test:page -- http://localhost:8123        the site must be served there, built for a chain with a seeded demo
 *
 * CHROME gives the path of the browser. ONLY=down, ONLY=rights, ONLY=bare, ONLY=early, ONLY=eyes, ONLY=phone, ONLY=wide, ONLY=hurry, ONLY=passkey or ONLY=300 (one clock) runs one part.
 */
import { DIRECT, failed, page } from "./browser.mjs";

const text = "document.querySelector('main').innerText";
const read = "Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0)";

async function looking({ run, until, check, press }) {
  const from = Date.now();
  await press("Look as Lender A");
  await check(`Lender A reads its loan`, until(read, 30));
  const seconds = ((Date.now() - from) / 1000).toFixed(1);
  await check(`the first amount shows after ${seconds} s, five at most`, Number(seconds) <= 5);
  await check("the page then says that the amounts are real", until(`/real amounts/.test(${text})`, 5));
  await check("only the shared vault is shown, with nothing left private", run("Model.db.loans.filter(l=>l.who===Model.ME.lender).every(l=>l.v===Model.featured&&l.claim!==null)"));
  await check("no action is offered", run("![...document.querySelectorAll('.app .btn,.app input,.app [data-pay]')].some(b=>b.offsetParent&&!/Open a test account|Stop looking|Look as/.test(b.textContent))"));
  await check("one sentence says why", run(`/You are only looking/.test(${text})`));
  const tried = await run("Model.peek('lenderA').then(p=>Model.tryAs('lenderA',p.lenders.find(l=>l.name==='Lender B').handle)).then(JSON.stringify,e=>'ERROR '+e.message)");
  await check(`the loan of Lender B is refused, by an access error: ${tried}`, !/ERROR/.test(tried) && !!JSON.parse(tried).said && JSON.parse(tried).own > 0);
  const itself = await run("Model.peek('lenderA').then(p=>Model.tryAs('lenderA',p.lenders.find(l=>l.name==='Lender A').handle)).then(JSON.stringify,e=>'ERROR '+e.message)");
  await check("its own loan is never shown as a refusal", /ERROR/.test(itself) || JSON.parse(itself).said === null);
}
async function down({ run, until, check, press }) {
  await run("window.__down=true");
  await press("Look as Lender A");
  await check("decryption is down: the page says so and offers to try again", until(`/could not be decrypted/.test(${text}) && /Try again/.test(${text})`, 30));
  await check("and it does not speak of real amounts", run(`!/real amounts/.test(${text})`));
  const tried = await run("Model.peek('lenderA').catch(()=>null).then(()=>Model.tryAs('lenderA','0x'+'12'.repeat(32))).then(JSON.stringify,e=>'ERROR '+e.message)");
  await check(`a failure is not a refusal: ${tried}`, /ERROR.*could not/.test(tried));
  await run("window.__down=false");
  await press("Try again");
  await check("after Try again, the loan is read", until(read, 30));
}
/** The chain does not answer when the page asks what this reader may read. That is not a "no": the page says that it failed. */
async function rights({ run, until, check, press }) {
  await run("{const f=window.fetch.bind(window);window.__mute=true;window.__asked=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(window.__mute&&/3f462dbe/i.test(b)){window.__asked++;return new Response('{}',{status:503})}return f(i,o)}}");
  await press("Look as Lender A");
  await check("the right to read is asked without an answer: the page says so and offers to try again", until(`/could not be decrypted/.test(${text}) && /Try again/.test(${text})`, 30));
  await check("the question was really asked", run("window.__asked>0"));
  await check("and it does not speak of real amounts", run(`!/real amounts/.test(${text})`));
  await run("window.__mute=false");
  await press("Try again");
  await check("after Try again, the loan is read", until(read, 30));
}
/** The fonts, or the pictures of the note, never come, or come late. The pages must open all the same, with what is there. */
async function bare({ run, until, check, press, cdp, sleep }) {
  await cdp("Network.enable");
  await cdp("Network.setCacheDisabled", { cacheDisabled: true });
  for (const [what, urls] of [["the fonts", ["*.woff2"]], ["the pictures", ["*/img/*"]]]) {
    await cdp("Network.setBlockedURLs", { urls });
    await cdp("Page.reload");
    await sleep(500);
    await until("window.Model?.loaded", 60);
    await check(`without ${what}, the page opens`, until("document.body.dataset.p==='positions'", 10));
    await press("Look as Lender A");
    await check("and Lender A reads its loan", until(read, 30));
  }
  await cdp("Network.setBlockedURLs", { urls: [] });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{if(/img\\//.test(String(i)))await new Promise(r=>setTimeout(r,15e3));return f(i,o)};const g=FontFaceSet.prototype.load;FontFaceSet.prototype.load=function(...a){return new Promise(r=>setTimeout(r,15e3)).then(()=>g.apply(this,a))}}" });
  const from = Date.now();
  await cdp("Page.reload");
  await sleep(500);
  await check("when they are 15 seconds late, the page does not wait for them", until("document.body.dataset.p==='positions'", 10));
  await sleep(Math.max(0, 19_000 - (Date.now() - from)));
  await check("they take their place when they arrive", run("Scene.drawn===3"));
}
/** On a phone, what a visitor presses is on the first screen, together with the note that answers. */
async function phone({ run, until, check, cdp }) {
  const seen = "(e=>{const r=e.getBoundingClientRect();return r.top>=document.querySelector('header').offsetHeight-1&&r.bottom<=document.querySelector('#tabs').getBoundingClientRect().top})";
  for (const [width, height] of [[393, 696], [360, 640]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
    await run("Scene.onresize()");
    for (const tab of ["home", "play", "lend", "borrow", "positions", "auctions", "attack"]) {
      await run(`location.hash='${tab}'`);
      await check(`${width} px, ${tab}: the first button and the note are on the first screen`, until(`document.body.dataset.p==='${tab}'&&[...document.querySelectorAll('#${tab} .btn')].filter(e=>e.offsetWidth).slice(0,1).some(${seen})&&${seen}(document.querySelector('#${tab} .slot'))`, 10));
      await check(`${width} px, ${tab}: nothing goes past the edge`, run("document.documentElement.scrollWidth<=innerWidth"));
    }
  }
  const tabs = "[...document.querySelectorAll('#tabs a')].filter(a=>a.offsetWidth).map(a=>a.textContent).join()";
  await check("a visitor finds the story in the tabs", run(`/^Play,Lend,Borrow/.test(${tabs})`));
  await run("location.hash='activity'");
  await check("Activity starts with eight lines", until("document.querySelectorAll('#activity .tb [data-id]').length===8", 10));
  await run("document.querySelector('[data-more]').click()");
  await check("and shows the rest when asked", run("document.querySelectorAll('#activity .tb [data-id]').length===Model.db.ops.length"));
  await cdp("Emulation.clearDeviceMetricsOverride");
}
/** On a computer: the main button is in sight on a small laptop, the menu fits, and each page keeps to what it is about. */
async function wide({ run, until, check, cdp }) {
  for (const [width, height] of [[1440, 800], [1366, 650], [960, 700]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await run("Scene.onresize();location.hash='home'");
    await check(`${width} x ${height}: the story starts without scrolling`, until("document.body.dataset.p==='home'&&document.querySelector('.who .btn').getBoundingClientRect().bottom<=innerHeight", 10));
    await check(`${width} x ${height}: the menu fits`, run("(()=>{const [a,b,c]=['.logo','#tabs','#seat'].map(q=>document.querySelector(q).getBoundingClientRect());return a.right<=b.left&&b.right<=c.left+1&&document.documentElement.scrollWidth<=innerWidth})()"));
  }
  await run("location.hash='play'");
  await check("the menu shows where the story is", until("document.querySelector('#tabs a[aria-current]')?.textContent==='Play'", 5));
  await run("location.hash='activity'");
  await check("Activity starts with twelve lines", until("document.querySelectorAll('#activity .tb [data-id]').length===12", 10));
  await run("location.hash='attack'");
  await check("neither loan is called refused before the guess", until("document.querySelectorAll('[data-g]').length===2&&!/refused/i.test([...document.querySelectorAll('[data-g]')].map(e=>e.innerText).join())", 20));
  await run("document.querySelector('#attack [data-id=trace]').click()");
  await check("the servers are listed with the attack that is about them", until("/Where the requests of this page went/.test(document.querySelector('#attack').innerText)", 5));
  await cdp("Emulation.clearDeviceMetricsOverride");
}
/** The page is still reading every vault when the visitor changes eyes: that reading must not bring the other vaults back. */
async function early({ run, until, check, press }) {
  const others = await run("Model.db.loans.some(l=>l.v!==Model.featured)");
  await check("the visitor sees loans in several vaults", others);
  await run("{const f=window.fetch.bind(window);window.fetch=async(i,o)=>{await new Promise(r=>setTimeout(r,window.__late??0));return f(i,o)};window.__late=400;window.__seen=[];setInterval(()=>{if(Model.viewing()?.role)window.__seen.push(Model.db.loans.some(l=>l.v!==Model.featured)&&Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0))},20)}");
  await run("void Model.refresh?.()");
  await press("Look as Lender A");
  await check("Lender A reads its loan", until(read, 30));
  await new Promise((r) => setTimeout(r, 4000));
  await check("the other vaults never come back", run("window.__seen.length>50&&!window.__seen.includes(true)"));
}
/** Votes and sales are public: whoever looks as somebody sees the same ones as a visitor, and is never told that one is opening. */
async function eyes({ run, until, check, press, sleep }) {
  const open = "JSON.stringify([Model.db.votes.map(x=>x.v).sort(),Model.db.sale?.v,Model.db.parts.map(x=>x.v).sort()])"; // the last closed sale is left out: a lender sees its own, if it is more recent
  await check("a vote and a sale are open", until("Model.db.votes.some(x=>x.ends>Date.now())&&Model.db.sale?.open", 40));
  const visitor = JSON.parse(await run(open)).flat(), all = async () => { const now = JSON.parse(await run(open)).flat(); return visitor.every((v) => now.includes(v)); }; // an old vault of the lender may come on top
  await press("Look as Lender A");
  await check("Lender A reads its loan", until(read, 30));
  for (const [role, page] of [["lenderA", "positions"], ["lenderB", "positions"], ["fund", "positions"], ["lenderA", "auctions"], ["fund", "auctions"]]) {
    await run(`Model.viewing()?.role==='${role}'||Model.viewAs('${role}')`);
    await run(`location.hash='${page}'`);
    await sleep(300);
    const right = page === "positions" ? `/points more/.test(${text})&&!/is opening/.test(${text})` : `/Sealed bids close in/.test(${text})&&!/Nothing is for sale|is opening/.test(${text})`;
    await check(`${role} sees them on ${page}, at once`, run(right));
    await run("Model.refresh()");
    await check("and after a new reading", (await run(right)) && (await all()));
    await check("only the loans of the shared vault are listed, and nothing can be sent", run("Model.db.loans.every(l=>l.v===Model.featured)&&![...document.querySelectorAll('.app form')].some(f=>f.offsetParent)"));
  }
}
/** A passkey account reads its own balance. On chain 97 this uses a little of the test gas of visitors. */
async function passkey({ run, until, check, press }) {
  await run("location.hash='lend'");
  await until("document.querySelector('.app .tk .btn')", 10);
  await press("Open a test account");
  await run("document.querySelector('#in [data-a=new]').click()");
  await check("a passkey account opens", until("Model.kind()==='passkey'", 30));
  await until("document.querySelector('[data-faucet]')", 20);
  await press("Get test dollars");
  await check("it reads its balance", until("Model.db.cash.lender>100", 90));
  await check("and nothing failed", run(`!/could not be decrypted/.test(${text})`));
}
/** A passkey or a wallet opens with the private connection only. If it cannot open, giving it up is a clear choice of the visitor, for this tab. Reads nothing through Nym, so it also runs where Nym is blocked. */
async function door({ run, until, check, sleep }) {
  const said = (words) => `/${words}/.test(document.querySelector('#in').innerText)`, ready = "window.Model?.net&&document.querySelector('#in')?.open";
  await run("document.querySelector('#acc').click()");
  await check("the visitor is told that a passkey always uses it", run(said("Always on with a passkey or a wallet")));
  await run("window.__old=1;document.querySelector('#in [data-a=new]').click()");
  await check("a passkey turns it on, and the window comes back", until(`!window.__old&&${ready}&&Model.net.on`, 30));
  await check("no passkey is made before it is open", run("Model.net.state==='ready'||document.querySelector('#in [data-a=new]').disabled"));
  await check("and nothing left directly", run("![...Model.net.flows.values()].some(f=>f.route==='direct')&&!!document.querySelector('meta[http-equiv=Content-Security-Policy]')"));
  await run("location.reload()"); await sleep(1500);
  await check("a reload for another tunnel keeps the window", until(`${ready}&&Model.net.on`, 30));
  await run("window.__old=1;{const b=document.createElement('button');b.dataset.net='off';document.body.append(b);b.click()}"); // the button of a connection that does not open
  await check("giving it up reloads the page without it", until("!window.__old&&window.Model?.loaded&&!Model.net.on", 60));
  await until("document.querySelector('#in').open", 10);
  await check("the window says that it is off", run(said("Off in this tab")));
  await run("document.querySelector('#in [data-a=new]').click()");
  await check("then the passkey opens", until("Model.kind()==='passkey'&&!document.querySelector('#in').open", 30));
  await run("document.querySelector('#acc').click()");
  await check("its window says what the servers see", run(said("the servers see your internet address")));
}
/** The program of the page comes three seconds after its picture, as on a slow phone. A button pressed in between is not forgotten. */
const LATE = "{const a=Element.prototype.append;Element.prototype.append=function(...x){return /app.js$/.test(x[0]?.src)?void setTimeout(()=>a.apply(this,x),3000):a.apply(this,x)}}";
async function hurry({ check, until, click, run }) {
  await check("the page is drawn, and its program is not here yet", run("!!document.querySelector('#views button')&&!document.querySelector('#views').onclick"));
  await click("#views button", "Lender A");
  await check("the button pressed too early works in the end", until("document.querySelector('#views').onclick&&document.querySelectorAll('#views button')[1].getAttribute('aria-pressed')==='true'", 20));
}
const only = process.env.ONLY, parts = { 0: looking, 20: looking, 300: looking, "-300": looking, down, rights, bare, early, passkey };
// Alone and first: a transaction of another part moves the clock of a local node, and ends the vote and the sale.
if (!only || only === "eyes") await page(0, eyes);
if (!only || only === "phone") await page(0, phone, "#home");
if (!only || only === "door") await page(0, door, "#lend");
if (!only || only === "hurry") await page(0, hurry, "#home", LATE, false);
if (!only || only === "wide") await page(0, wide, "#home");
await Promise.all(Object.entries(parts).filter(([name]) => !only || name === only).map(([name, work]) => page(["down", "rights", "bare", "early"].includes(name) ? 0 : name === "passkey" ? 300 : Number(name), work, "#positions", name === "passkey" ? DIRECT : "")));
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

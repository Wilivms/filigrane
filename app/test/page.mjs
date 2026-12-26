/**
 * The page in a real browser, with a wrong clock and with a decryption service that is down. Nothing is sent onchain.
 *
 *   npm run test:page -- http://localhost:8123        the site must be served there, built for a chain with a seeded demo
 *
 * CHROME gives the path of the browser. ONLY=down, ONLY=early, ONLY=passkey or ONLY=300 (one clock) runs one part.
 */
import { failed, page } from "./browser.mjs";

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
const only = process.env.ONLY, parts = { 0: looking, 20: looking, 300: looking, "-300": looking, down, early, passkey };
await Promise.all(Object.entries(parts).filter(([name]) => !only || name === only).map(([name, work]) => page(["down", "early"].includes(name) ? 0 : name === "passkey" ? 300 : Number(name), work)));
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

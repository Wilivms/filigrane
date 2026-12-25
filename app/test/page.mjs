/**
 * The page in a real browser, with a wrong clock and with a decryption service that is down. Nothing is sent onchain.
 *
 *   npm run test:page -- http://localhost:8123        the site must be served there, built for a chain with a seeded demo
 *
 * CHROME gives the path of the browser. ONLY=down, ONLY=passkey or ONLY=300 (one clock) runs one part.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] ?? "http://localhost:8123";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const path = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let failed = 0, next = 9500 + (process.pid % 300);

// A local node keeps its own time, often far from the real one: clocks are counted from its last block.
const rpc = { 97: null, 31337: "http://127.0.0.1:8545" }[(await fetch(`${base}/deployment.json`).then((r) => r.json())).chainId];
const block = rpc && (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) }).then((r) => r.json())).result;
const ahead = block ? Number(block.timestamp) * 1000 - Date.now() : 0;

/** `clock`: seconds the page is ahead of the chain. */
async function page(clock, work) {
  const port = next++, chrome = spawn(path, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "filigrane-"))}`, "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
  const say = [];
  try {
    let tab;
    for (let i = 0; i < 60 && !tab; i++) { await sleep(250); tab = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null); }
    const ws = new WebSocket(tab.webSocketDebuggerUrl), wait = new Map();
    let id = 0;
    await new Promise((r) => (ws.onopen = r));
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)?.(d.result); };
    const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const run = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
    const until = async (code, seconds = 45) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await run(`!!(${code})`).catch(() => false)) return true; return false; };
    const check = async (name, ok) => { ok = await ok; if (!ok) failed++; say.push(`${ok ? "ok  " : "FAIL"} clock ${clock >= 0 ? "+" : ""}${clock} s: ${name}`); return ok; };
    const press = (label) => run(`(()=>{const b=[...document.querySelectorAll('main button')].find(b=>b.offsetParent&&!b.disabled&&b.textContent.trim().startsWith(${JSON.stringify(label)}));b?.click();return !!b})()`);
    await cdp("Page.enable");
    await cdp("WebAuthn.enable");
    await cdp("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } });
    // A wrong clock from the first line of the page, and a switch that cuts the decryption service: Zama's relayer, or the
    // contract that plays it on a local node.
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{const now=Date.now.bind(Date);Date.now=()=>now()+${Math.round(clock * 1000 + ahead)};const f=window.fetch.bind(window);window.fetch=async(i,o)=>{if(window.__down){const u=String(i instanceof Request?i.url:i),b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/user-decrypt/.test(u)||/901f8942346f7ab3a01f6d7613119bca447bb030/i.test(b)&&/eth_call/.test(b))return new Response('{}',{status:503});}return f(i,o)}}` });
    await cdp("Page.navigate", { url: `${base}/#positions` });
    if (!(await check("the page reads the chain", until("window.Model?.loaded", 60)))) return;
    await work({ run, until, check, press });
    ws.close();
  } catch (error) { failed++; say.push(`FAIL clock ${clock}: ${error.message}`); } finally { chrome.kill(); console.log(say.join("\n")); }
}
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
const only = process.env.ONLY, parts = { 0: looking, 20: looking, 300: looking, "-300": looking, down, passkey };
await Promise.all(Object.entries(parts).filter(([name]) => !only || name === only).map(([name, work]) => page(name === "down" ? 0 : name === "passkey" ? 300 : Number(name), work)));
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

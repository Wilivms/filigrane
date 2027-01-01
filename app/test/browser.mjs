/** The page in a real Chrome, driven from Node. Shared by the page tests. CPU=6 slows the processor six times, LATENCY=400 adds 400 ms to each request. */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const base = process.argv[2] ?? "http://localhost:8123";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const path = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
/** Runs before the page: this tab has given up the private connection, so a passkey or a wallet opens without it. */
export const DIRECT = "try{sessionStorage.setItem('filigrane.open','1')}catch(e){}";
export let failed = 0;
/** The browsers of this test. A test that is stopped takes them along: one left behind keeps its port and its old page. */
const open = new Set();
process.on("exit", () => open.forEach((c) => c.kill("SIGKILL")));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(1));

// A local node keeps its own time, often far from the real one: clocks are counted from its last block.
export const rpc = { 97: null, 31337: "http://127.0.0.1:8545" }[(await fetch(`${base}/deployment.json`).then((r) => r.json())).chainId];
/** One question to the local node. */
export const ask = async (method, params = []) => (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json())).result;
const block = rpc && (await ask("eth_getBlockByNumber", ["latest", false]));
const ahead = block ? Number(block.timestamp) * 1000 - Date.now() : 0;

/** The first mint of a token costs less gas than the next ones. Two pages that make it at the same time would both count on the lower price, and one would fail. On BSC testnet the tokens already circulate, so a fresh node does the same before the pages open. */
export async function circulate() {
  const { cash, assets } = (await fetch(`${base}/deployment.json`).then((r) => r.json())).factories.demo, from = (await ask("eth_accounts"))[9], word = (x) => x.toString(16).padStart(64, "0");
  for (const to of [cash, ...assets.map((a) => a.token)]) {
    // Several tests can start together, with the same account: only one of two equal transactions is taken, and the other asks again.
    let receipt = null;
    for (let n = 0; receipt?.status !== "0x1" && n < 100; n++) {
      const hash = await ask("eth_sendTransaction", [{ from, to, data: `0x2893c5b0${word(BigInt(from))}${word(1_000_000n)}`, gas: "0x1e8480" }]); // mint(address,uint64)
      for (let k = 0; hash && !receipt && k < 20; k++) { receipt = await ask("eth_getTransactionReceipt", [hash]); if (!receipt) await sleep(100); }
      if (receipt?.status !== "0x1") { receipt = null; await sleep(100 + Math.random() * 200); }
    }
    if (receipt?.status !== "0x1") throw new Error(`The first mint of ${to} failed.`);
  }
}

/** Lets time go by on the local node. */
export async function pass(seconds) {
  await ask("evm_increaseTime", [seconds]);
  await ask("evm_mine");
}

/** Speaks to one tab. `click` moves a real mouse: a button that is hidden, covered or switched off is not pressed. */
async function attach(tab) {
  const ws = new WebSocket(tab.webSocketDebuggerUrl), wait = new Map();
  let id = 0;
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) wait.get(d.id)?.(d.result); };
  const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => { const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (code, seconds = 45) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await run(`!!(${code})`).catch(() => false)) return true; return false; };
  const click = async (selector, label = "", seconds = 10) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) {
      const at = await run(`(()=>{const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>!e.disabled&&e.textContent.trim().startsWith(${JSON.stringify(label)}));if(!e)return null;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,t=document.elementFromPoint(x,y);return r.width&&t&&(t===e||e.contains(t))?[x,y]:null})()`).catch(() => null);
      if (!at) continue;
      for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      return true;
    }
    return false;
  };
  return { ws, cdp, run, until, click };
}

/** `clock`: seconds the page is ahead of the chain. `first`: code that runs before the page. `ready`: wait until the chain is read. */
export async function page(clock, work, at = "#positions", first = "", ready = true) {
  const profile = mkdtempSync(join(tmpdir(), "filigrane-")), chrome = spawn(path, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...(process.env.OPEN_LOCAL ? ["--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets,LocalNetworkAccessChecksWebRTC,BlockInsecurePrivateNetworkRequests"] : []), ...(process.env.NETLOG ? [`--log-net-log=${process.env.NETLOG}`, "--net-log-capture-mode=Default"] : []), ...(process.env.PROXY ? [`--proxy-server=${process.env.PROXY}`] : []), "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
  open.add(chrome);
  try {
    let tab, port; // Chrome picks a free port and writes it down: with a number of our own, two tests at the same time could drive the same browser
    for (let i = 0; i < 60 && !tab; i++) { await sleep(250); try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { continue; } tab = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null); }
    const { ws, cdp, run, until, click } = await attach(tab);
    /** Another tab of the same browser: it shares what the browser keeps, not what the first tab keeps. */
    const tabTo = async (hash) => attach(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(`${base}/${hash}`)}`, { method: "PUT" }).then((r) => r.json()));
    const check = async (name, ok) => { ok = await ok; if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} clock ${clock >= 0 ? "+" : ""}${clock} s: ${name}`); return ok; };
    // Buttons change with what the page has read. One that never comes is a failure: what follows would mean nothing.
    const once = async (label) => (await until(`(()=>{const b=[...document.querySelectorAll('main button')].find(b=>b.offsetParent&&!b.disabled&&b.textContent.trim().startsWith(${JSON.stringify(label)}));b?.click();return !!b})()`, 5)) || (console.log("     the page:", await run("JSON.stringify([...document.querySelectorAll('main button')].filter(b=>b.offsetParent).map(b=>b.textContent.trim()+(b.disabled?' (off)':'')))+' '+document.querySelector('main').innerText.slice(0,1500)").catch(String)), check(`the button "${label}" is there`, false));
    /** As a person does: when the page answers that another transaction is still running, wait and press again. */
    const press = async (label) => { for (let n = 0; ; n++) { const there = await once(label); if (!there || n > 30 || !(await run("(()=>{const e=[...document.querySelectorAll('main .say')].find(e=>/Another transaction is still running/.test(e.textContent));if(e)e.textContent='';return !!e})()"))) return there; await sleep(1000); } };
    await cdp("Page.enable");
    if (process.env.LIFT) await cdp("Page.setBypassCSP", { enabled: true }); // for a local node behind a page whose policy only allows the mixnet
    if (process.env.CPU) await cdp("Emulation.setCPUThrottlingRate", { rate: Number(process.env.CPU) });
    if (process.env.LATENCY) { await cdp("Network.enable"); await cdp("Network.emulateNetworkConditions", { offline: false, latency: Number(process.env.LATENCY), downloadThroughput: 2e5, uploadThroughput: 1e5 }); }
    await cdp("WebAuthn.enable");
    await cdp("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true } });
    // A wrong clock from the first line of the page, and a switch that cuts the decryption service: Zama's relayer, or the
    // contract that plays it on a local node.
    await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{const now=Date.now.bind(Date);Date.now=()=>now()+${Math.round(clock * 1000 + ahead)};const f=window.fetch.bind(window);window.fetch=async(i,o)=>{if(window.__down){const u=String(i instanceof Request?i.url:i),b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/user-decrypt/.test(u)||/901f8942346f7ab3a01f6d7613119bca447bb030/i.test(b)&&/eth_call/.test(b))return new Response('{}',{status:503});}return f(i,o)}}${first}` });
    await cdp("Page.navigate", { url: `${base}/${at}` });
    const hand = { run, until, check, press, click, tabTo, cdp, sleep, pass };
    if (!ready) return void (await until("document.readyState==='complete'", 30), await work(hand), ws.close());
    // The chain is often read before the page is drawn, which also takes the fonts and the pictures of the note.
    if (!(await check("the page reads the chain", until("window.Model?.loaded", Number(process.env.OPENS ?? 60))))) return;
    if (!(await check("the page is drawn", until(`document.body.dataset.p===${JSON.stringify(at.slice(1) || "home")}`, 30)))) return;
    await work(hand);
    ws.close();
  } catch (error) { failed++; console.log(`FAIL clock ${clock}: ${error.message}`); } finally { const gone = new Promise((r) => chrome.once("exit", r)); chrome.kill(); await gone; rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); }
}

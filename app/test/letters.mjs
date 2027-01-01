/**
 * The letters of a real guardian, through the real Nym network, to the page of its owner in a real Chrome. The vault is on a local
 * node, so everything else stays on this computer.
 *
 *   npm run test:letters -- http://localhost:8124      with ALSO=http://127.0.0.1:8545 node test/serve.mjs 8124, and a local node
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.argv[2] ??= "http://localhost:8124";
const { failed, page, rpc, ask, sleep, circulate, base, DIRECT } = await import("./browser.mjs");
if (!rpc) throw new Error("This test needs a local node.");
const people = await ask("eth_accounts"), EVERY = 6;
const PRIVATE = "localStorage.setItem('filigrane.private','1');";
const wallet = (n) => `window.ethereum={request:async({method,params})=>{if(method==='eth_requestAccounts'||method==='eth_accounts')return ['${people[n]}'];if(method==='eth_chainId')return '0x7a69';if(method!=='eth_signTypedData_v4')throw Object.assign(new Error('this wallet only signs'),{code:4200});const r=await fetch('${rpc}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[params[0],JSON.parse(params[1])]})}).then(r=>r.json());if(r.error)throw new Error(r.error.message);return r.result}};`;
/** Counts the questions to Zama's relayer that name this account: on a local node, may this account read a value? A published answer names nobody. */
const COUNT = "window.__secret=0;{const f=window.fetch.bind(window);let g=null;Object.defineProperty(window,'fetch',{configurable:true,get:()=>g??f,set(n){g=(i,o)=>{if(/1e2f86ba/.test(String(o?.body??'')))window.__secret++;return n(i,o)}}})}";
const send = async (from, to, data) => { const hash = await ask("eth_sendTransaction", [{ from, to, data, gas: "0x7a1200" }]); for (let n = 0; n < 60; n++) { const r = await ask("eth_getTransactionReceipt", [hash]); if (r) return r.status === "0x1"; await sleep(100); } return false; };
const signIn = async ({ run, until }) => { await run("if(Model.net.on)Object.defineProperty(Model.net,'state',{configurable:true,get:()=>'ready',set(){}});document.querySelector('#acc').click()"); await until("document.querySelector('#in [data-a=wallet]')", 10); await run("document.querySelector('#in [data-a=wallet]').click()"); return until("Model.method()==='signs'", 40); };
await circulate();
// The guardian reads the vault through the usual Multicall3, which a local node does not have.
const { multicall3Bytecode } = await import("../node_modules/viem/_esm/constants/contracts.js");
await ask("anvil_setCode", ["0xcA11bde05977b3631167028862bE2a173976CA11", await ask("eth_call", [{ data: multicall3Bytecode }, "latest"])]);

const FOLDER = mkdtempSync(join(tmpdir(), "filigrane-guardian-")), scripts = new URL("../../scripts", import.meta.url).pathname;
const env = { ...process.env, FOLDER, CHAIN_ID: "31337", RPC_URL: rpc, EVERY: String(EVERY) }, main = [join(scripts, "node_modules/.bin/tsx"), "src/guardian/main.ts"];
const cli = (...args) => { const r = spawnSync(main[0], [main[1], ...args], { cwd: scripts, env, encoding: "utf8", timeout: 60_000 }); return r.stdout + r.stderr; };
let guardian = null, log = "";
const watch = () => { guardian = spawn(main[0], [main[1]], { cwd: scripts, env, stdio: ["ignore", "pipe", "pipe"] }); for (const s of [guardian.stdout, guardian.stderr]) s.on("data", (d) => (log += d)); };
const stop = async () => { const gone = new Promise((r) => guardian.once("exit", r)); guardian.kill(); await gone; };
let vault = "", lender = "", open; const invited = new Promise((r) => (open = r)); let known; const met = new Promise((r) => (known = r));

try {
  await Promise.all([page(0, async ({ run, until, check }) => {
    await check("the fund signs in", signIn({ run, until }));
    await run("Model.play('fund')"); await until("Model.account()===Model.ME.fund", 20);
    for (const code of ["Model.open(false,()=>{})", "Model.deposit(0,300,()=>{})"]) await check(code, (await run(`(${code}).catch(e=>Model.error(e))`)) === 1);
    vault = await run("Model.own"); await met;
    await check("terms for the lender", (await run(`Model.propose({to:'${lender}',rank:1,days:30,rate:4},()=>{}).catch(e=>Model.error(e))`)) === 1); open();
  }, "#borrow", DIRECT + wallet(9)), page(0, async (t) => {
    const { run, until, check, click, cdp } = t, body = "document.querySelector('main').innerText", panel = "document.querySelector('#positions .tk').innerText";
    await check("the lender signs in, with the private connection", signIn({ run, until })); await run("Model.play('lender')");
    lender = await run("Model.ME.lender"); known(); await invited;
    await until("Model.db.offers.some(o=>o.to===Model.ME.lender)", 40);
    await check("it lends", (await run("Model.lend(Model.db.offers.find(o=>o.to===Model.ME.lender).id,10,()=>{}).catch(e=>Model.error(e))")) === 1);
    await until("Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0)", 40);
    // The owner sets the guardian up, as docs/GUARDIAN.md says.
    const [reader, guard] = cli("init", vault, lender).match(/0x[0-9a-fA-F]{40}/g).slice(-2);
    await ask("anvil_setBalance", [guard, "0x8ac7230489e80000"]);
    await check("the lender gives it its two keys", (await run(`Model.protect('${vault}','${reader}','${guard}',30,()=>{}).catch(e=>Model.error(e))`)) === 1);
    const said = cli("pair"), code = /^\S+@\S+#\S+$/m.exec(said)?.[0];
    await check("the program shows a pairing code", !!code); if (!code) return console.log(said);
    await check("the file of the letters is for its owner only", (statSync(join(FOLDER, "letters.bin")).mode & 0o077) === 0);
    await check("asked again, it is the same", cli("pair").includes(code));
    watch();
    // With the mouse: Positions, Guard, the code, the button.
    await run("location.hash='positions'"); await sleep(500);
    await check("Guard is there", click("#positions .tk button", "Guard"));
    await check("it asks for the code", until("document.querySelector('#gp')", 20));
    await run(`{const i=document.querySelector('#gp');i.focus();i.value='not a code'}`); await click("[data-pair]");
    await check("a wrong code is refused", until(`/not a pairing code/.test(${panel})`, 5));
    await run(`{const i=document.querySelector('#gp');i.value=${JSON.stringify(code)}}`); await sleep(2_500); await click("[data-pair]");
    const from = Date.now(), L = `Model.letters('${vault}')`;
    await check(`the first letter came in ${await until(`Number.isFinite(${L}?.heard)`, 80).then((ok) => (ok ? ((Date.now() - from) / 1000).toFixed(1) + " s" : "more than 80 s"))}`, run(`Number.isFinite(${L}?.heard)`));
    if (process.env.DEBUG) console.log(await run(`JSON.stringify(${L})`), log);
    await check("the browser enforced its policy meanwhile", run("(()=>{const m=document.querySelector('meta[http-equiv=Content-Security-Policy]');return !!m&&/wss:\\/\\/\\*:9001/.test(m.content)&&/worker-src 'self' blob:/.test(m.content)})()"));
    // Somebody checks the coverage. The page would have to ask Zama to read the answer: the guardian has read it already.
    // A page that has just acted reads by itself, since the chain has shown the action to everyone. So this is a new visit.
    await cdp("Page.reload"); await sleep(500); await until("window.Model?.loaded", 40); await signIn(t);
    await check("after a reload, the letters come without pairing again", until(`Number.isFinite(${L}?.heard)`, 80));
    await until("Model.db.reading==='all'", 20); await sleep(500); await run("window.__secret=0;0");
    await check("somebody checks the coverage", send(people[8], vault, "0xfbee7e32"));
    await check("the letter brings the answer", until(`${L}?.news?.covered===true`, 60));
    await run("Model.refresh()"); await sleep(1_500);
    await check(`the page has it, and has asked nothing to Zama's network in its name: ${await run("window.__secret")} questions, reading "${await run("Model.db.reading")}"`, (await run("window.__secret")) === 0 && (await run("Model.db.reading")) === "all");
    await run("location.hash='positions'"); await click("#positions .tk button", "Guard"); await until(`/It says/.test(${panel})`, 40);
    await check("the panel says what it says", run(`/Its last letter/.test(${panel})&&/Covered/.test(${panel})`));
    if (process.env.SHOTS) for (const [w, h] of [[1280, 900], [390, 844]]) { await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 }); await sleep(500); (await import("node:fs")).writeFileSync(`${process.env.SHOTS}/letters-${w}.png`, Buffer.from((await cdp("Page.captureScreenshot", { captureBeyondViewport: true })).data, "base64")); }
    await cdp("Emulation.clearDeviceMetricsOverride");
    // The guardian stops: its silence is a message too.
    await stop(); await check("the guardian stops, and the page says that it is silent", until(`${L}?.state==='silent'`, EVERY * 2.5 + 15));
    await run("document.activeElement?.blur()"); await check("without opening the panel", until(`/Your guardian is silent/.test(${body})`, 45));
    // It starts again with the same address, and the page finds it. A reload pairs again by itself.
    watch(); const back = Date.now();
    await check(`it starts again and is heard after ${await until(`${L}?.state==='heard'`, 100).then(() => ((Date.now() - back) / 1000).toFixed(0))} s`, run(`${L}?.state==='heard'`));
    await check("no letter was refused", run(`${L}.refused===0`));
    await run(`Model.unpair('${vault}')`); await check("the lender stops the letters", run(`${L}===null`));
  }, "#lend", DIRECT + PRIVATE + COUNT + wallet(3))]);
} finally { guardian?.kill(); if (failed || process.env.DEBUG) console.log(log); rmSync(FOLDER, { recursive: true, force: true }); }
const { failed: f } = await import("./browser.mjs"); console.log(f ? `${f} FAILED` : "ALL PASSED"); process.exit(f ? 1 : 0);

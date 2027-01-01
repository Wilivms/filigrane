/**
 * What the servers see of four lenders of one vault, in real browsers on a local node. A journal stands in front of the node and
 * writes every request down; worry-attack.mjs then tries to tell from it who worries.
 *
 *   anvil --port 8547 ...  ;  npm run test:worry -- http://localhost:8123 out.json       (the page asks port 8545: the journal)
 *
 * On a local node the page has no relayer: it asks the chain who may read a value, then reads it. These questions name the
 * same account and the same values as a request to Zama's relayer, so they are written down as such. A published answer is asked
 * without an account, here and there: these are written down apart, as "public".
 */
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";

const NODE = process.env.NODE_URL ?? "http://127.0.0.1:8547", out = process.argv[3] ?? "worry.json";
/** persistAllowed(bytes32,address) and plaintexts(bytes32) */
const SECRET = /^0x(1e2f86ba|f7c21ff0)/;
/** isAllowedForDecryption(bytes32): the question that comes before a published value is read. */
const PUBLISHED = /^0x(c0d02943)([0-9a-f]{64})/, published = new Set();
let silent = false; // the relayer gives no published answer
const journals = new Map(); // one per browser, which signs its requests with its name
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-private-network": "true" };
const server = createServer(async (request, response) => {
  if (request.method === "OPTIONS") return response.writeHead(204, CORS).end();
  const body = await new Response(request).text(), at = Date.now();
  if (request.headers["x-test"] === undefined) for (const q of [JSON.parse(body)].flat()) {
    if (/signTypedData|^anvil_|^evm_/.test(q.method)) continue; // the wallet of the test, not a request of the page
    const call = q.params?.[0], data = String(call?.data ?? call?.input ?? "");
    const open = q.method === "eth_call" && PUBLISHED.exec(data); if (open) published.add(open[2]);
    const secret = q.method === "eth_call" && SECRET.test(data), free = open || (secret && data.startsWith("0xf7c21ff0") && published.has(data.slice(10, 74)));
    (journals.get(request.headers["user-agent"]) ?? []).push({ at, to: free ? "public" : secret ? "relayer" : "node", method: q.method, text: JSON.stringify(q.params ?? []).toLowerCase(), bytes: data.length / 2 });
  }
  if (silent && /c0d02943|573a745e/.test(body)) return response.writeHead(503, CORS).end();
  try { const answer = await fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, body }); response.writeHead(answer.status, { ...CORS, "content-type": "application/json" }).end(await answer.text()); } catch { response.writeHead(502, CORS).end(); }
});
await new Promise((r) => server.listen(8545, "127.0.0.1", r));

process.env.LIFT = "1"; process.env.OPENS = "15";
const browser = await import("./browser.mjs"), { page, rpc, sleep, circulate, DIRECT } = browser; // `failed` changes: it is read at the end
if (!rpc) throw new Error("This test needs a local node.");
const direct = async (method, params = []) => (await fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json())).result;
const people = await direct("eth_accounts");
/** The page as it is with the private connection, except that this node is on the same computer: the mixnet cannot reach it, so the page asks it directly, and its policy, which forbids that, is lifted. */
const PRIVATE = process.env.OLD ? "" : "localStorage.setItem('filigrane.private','1');";
const wallet = (n) => `window.ethereum={request:async({method,params})=>{if(method==='eth_requestAccounts'||method==='eth_accounts')return ['${people[n]}'];if(method==='eth_chainId')return '0x7a69';if(method!=='eth_signTypedData_v4')throw Object.assign(new Error('this wallet only signs'),{code:4200});const r=await fetch('${rpc}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[params[0],JSON.parse(params[1])]})}).then(r=>r.json());if(r.error)throw new Error(r.error.message);return r.result}};`;
const send = async (from, to, data) => { const hash = await direct("eth_sendTransaction", [{ from, to, data, gas: "0x7a1200" }]); for (let n = 0; n < 60; n++) { const r = await direct("eth_getTransactionReceipt", [hash]); if (r) return r.status === "0x1"; await sleep(100); } return false; };
await circulate();

/** Pages wait for each other at named points. */
const gates = new Map(), gate = (name) => gates.get(name) ?? gates.set(name, (() => { let open; const p = new Promise((r) => (open = r)); return { p, open }; })()).get(name);
const signIn = async ({ run, until }) => { await run("if(Model.net.on)Object.defineProperty(Model.net,'state',{configurable:true,get:()=>'ready',set(){}});document.querySelector('#acc').click()"); await until("document.querySelector('#in [data-a=wallet]')", 10); await run("document.querySelector('#in [data-a=wallet]').click()"); return until("Model.method()==='signs'", 40); };
const LENDERS = 4, who = [], traces = {};
let vault = "";

const fund = page(0, async ({ run, until, check, cdp }) => {
  await run("Model.play('fund')"); await run("document.querySelector('#seat [data-r=fund]')?.click()");
  await check("the fund signs in", signIn({ run, until }));
  await run("Model.play('fund')"); await until("Model.account()===Model.ME.fund", 20);
  for (const code of ["Model.open(false,()=>{})", "Model.deposit(0,300,()=>{})"]) await check(code, (await run(`(${code}).catch(e=>Model.error(e))`)) === 1);
  vault = await run("Model.own");
  await Promise.all(Array.from({ length: LENDERS }, (_, n) => gate(`in ${n}`).p));
  for (const to of who) await check(`terms for ${to.slice(0, 8)}`, (await run(`Model.propose({to:'${to}',rank:1,days:30,rate:4},()=>{}).catch(e=>Model.error(e))`)) === 1);
  gate("terms").open();
  await cdp("Page.navigate", { url: "about:blank" });
}, "#borrow", DIRECT + wallet(9));
/** Someone with a vault of its own in the same group, and no part in this one. It has to ask for the new answer too: else the question would name this vault. */
const neighbour = page(0, async ({ run, until, check, cdp }) => {
  const journal = []; journals.set("neighbour", journal); await cdp("Emulation.setUserAgentOverride", { userAgent: "neighbour" });
  await run("Model.play('fund')"); await run("document.querySelector('#seat [data-r=fund]')?.click()"); await signIn({ run, until }); await run("Model.play('fund')"); await until("Model.account()===Model.ME.fund", 20);
  await gate("terms").p; await check("a neighbour opens its vault", (await run("Model.open(false,()=>{}).catch(e=>Model.error(e))")) === 1);
  const all = (await direct("eth_call", [{ to: (await (await fetch(new URL("deployment.json", process.argv[2] ?? "http://localhost:8123"))).json()).factories.demo.address, data: "0x8220ef5b" }, "latest"])).slice(130).match(/.{64}/g).map((w) => `0x${w.slice(24)}`), place = async (v) => Math.floor(all.indexOf(v.toLowerCase()) / 8);
  await check("in the same group", (await place(await run("Model.own"))) === (await place(vault)));
  await gate("reopen then").p; journal.length = 0; await run("Model.refresh()"); await sleep(3_000);
  const asked = (log) => JSON.stringify(log.filter((l) => l.to === "public").map((l) => l.text));
  await check("the neighbour asks for the answer of the other vault too", journal.some((l) => l.to === "public"));
  await gate("reopen after a check 0").p; await check("in the same words", asked(journal) === asked(traces["0 reopen after a check"][0].log));
  await cdp("Page.navigate", { url: "about:blank" });
}, "#borrow", DIRECT + PRIVATE + wallet(1));
const lenders = Array.from({ length: LENDERS }, (_, n) => page(0, async ({ run, until, check, cdp, click }) => {
  const mine = `Model.db.loans.some(l=>l.who===Model.ME.lender&&l.claim>0)`, close = () => cdp("Page.navigate", { url: "about:blank" });
  const journal = []; journals.set(`lender ${n}`, journal); await cdp("Emulation.setUserAgentOverride", { userAgent: `lender ${n}` });
  const visit = async () => { await cdp("Page.navigate", { url: `${process.argv[2] ?? "http://localhost:8123"}/#positions` }); await sleep(300); await until("window.Model?.loaded", 30); await signIn({ run, until }); await until(mine, 20); };
  /** Until the page has asked nothing for a while. */
  const quiet = async () => { for (let n = -1; n !== journal.length; ) { n = journal.length; await sleep(1_500); } };
  /** Everything the page asks during `act`. */
  const record = async (name, act) => { journal.length = 0; const from = Date.now(); await act(); traces[`${n} ${name}`] = [{ who: String(n), log: journal.map(({ at, ...l }) => ({ at: at - from, ...l })) }]; };
  await signIn({ run, until }); await run("Model.play('lender')");
  who[n] = await run("Model.ME.lender"); gate(`in ${n}`).open();
  await gate("terms").p;
  await until("Model.db.offers.some(o=>o.to===Model.ME.lender)", 40);
  await check(`lender ${n} lends`, (await run(`Model.lend(Model.db.offers.find(o=>o.to===Model.ME.lender).id,${10 + n},()=>{}).catch(e=>Model.error(e))`)) === 1);
  await check(`lender ${n} reads its loan`, until(mine, 40)); await close();
  gate(`lent ${n}`).open(); await Promise.all(Array.from({ length: LENDERS }, (_, k) => gate(`lent ${k}`).p)); await sleep(500);
  /** The four lenders do the same thing at the same time, each in its own browser. */
  const all = async (name, act, before) => { await record(name, act); gate(`${name} ${n}`).open(); await Promise.all(Array.from({ length: LENDERS }, (_, k) => gate(`${name} ${k}`).p)); if (before) await (n === 0 ? before().then(() => gate(`${name} then`).open()) : gate(`${name} then`).p); };
  /** Half an hour later, prices have fallen or are back, and a stranger checks. */
  const someoneChecks = (shock, later = 1_900) => async () => { const { factories } = await (await fetch(new URL("deployment.json", process.argv[2] ?? "http://localhost:8123"))).json(); await direct("evm_increaseTime", [later]); for (const { feed: address } of factories.demo.assets) { const operator = `0x${(await direct("eth_call", [{ to: address, data: "0x570ca735" }, "latest"])).slice(26)}`; await direct("anvil_impersonateAccount", [operator]); await send(operator, address, "0x1251335d" + shock.toString(16).padStart(64, "0")); }
    if (!(await send(people[8], vault, "0xfbee7e32"))) await check("somebody checks the coverage", false); };
  await all("settle", async () => { await visit(); await quiet(); await close(); });
  await all("reopen", async () => { await visit(); await quiet(); await close(); }, someoneChecks(100));
  const short = "Model.db.loans.some(l=>l.who===Model.ME.lender&&l.alarm?.short)";
  await all("reopen after a check", async () => { await visit(); await check(`lender ${n} reads the new answer by itself: not covered`, until(short, 20)); await quiet(); await check(`lender ${n} reads its loan again`, run(mine)); await check(`lender ${n}: nothing waits`, run("Model.db.reading==='all'")); if (process.env.SHOTS && n === 0) for (const [w, h] of [[1280, 900], [390, 844]]) { await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 }); await sleep(400); writeFileSync(`${process.env.SHOTS}/heard-${w}.png`, Buffer.from((await cdp("Page.captureScreenshot", { captureBeyondViewport: true })).data, "base64")); } await close(); });
  await all("poll", async () => { await visit(); await quiet(); journal.length = 0; await run("Model.refresh()"); await quiet(); }, someoneChecks(10_000));
  // The page is still open when the next answer comes.
  await all("hear", async () => { await run("Model.refresh()"); await check(`lender ${n} hears that it is covered again`, until(`!(${short})`, 20)); await quiet(); await close(); });
  // Prices fall and a second check comes at once: the vault publishes nothing so soon. The page must not pass the old answer for the last one.
  gate(`soon ${n}`).open(); await Promise.all(Array.from({ length: LENDERS }, (_, k) => gate(`soon ${k}`).p));
  if (n === 0) { await someoneChecks(100, 0)(); gate("sooner").open(); } await gate("sooner").p;
  await visit(); await check(`lender ${n}: a later check is not read yet, and the page says so`, until("Model.db.reading==='later'&&!!document.querySelector('[data-again]')", 20));
  await check(`lender ${n}: the old answer keeps its date, and gives no right to a proof`, until(`!(${short})&&Model.db.loans.some(l=>l.who===Model.ME.lender&&l.told?.covered)`, 20)); await close();
  // The published answer does not come: the button that reads with the account is back, with its warning, and it works.
  gate(`deaf ${n}`).open(); await Promise.all(Array.from({ length: LENDERS }, (_, k) => gate(`deaf ${k}`).p));
  if (n === 0) { await someoneChecks(100)(); silent = true; gate("silence").open(); } await gate("silence").p;
  await visit(); await check(`lender ${n}, without the published answer: the page says so`, until("Model.db.reading==='later'&&/not read yet/.test(document.querySelector('main').innerText)&&/shows Zama/.test(document.querySelector('main').innerText)", 60));
  await check(`lender ${n} presses Read it`, click("[data-again]")); await check(`lender ${n} has the answer`, until(short, 30));
}, "#positions", DIRECT + PRIVATE + wallet(n + 2)));
// A page that fails leaves the others waiting for it.
const watch = setInterval(async () => { if ((await import("./browser.mjs")).failed) { console.log("Stopped: a page failed."); process.exit(1); } }, 1_000);
await Promise.all([fund, neighbour, ...lenders]); clearInterval(watch);
writeFileSync(out, JSON.stringify({ vault, who, traces }));
for (const [name, list] of Object.entries(traces)) { const l = list[0].log, me = who[Number(name[0])]?.slice(2).toLowerCase(); console.log(name.padEnd(26), "requests", String(l.length).padStart(4), " name this account:", l.filter((x) => x.to === "node" && x.text.includes(me)).length, " to the relayer:", l.filter((x) => x.to === "relayer").length, " without a name:", l.filter((x) => x.to === "public").length); }
// The page as it is now must name nobody when it is opened again. The first visit does.
if (!process.env.OLD) { const { failed: f } = await import("./browser.mjs"); const named = Object.entries(traces).filter(([name, [{ log }]]) => / (reopen|poll|hear)/.test(name) && (log.some((x) => x.text.includes(who[Number(name[0])].slice(2).toLowerCase())) || log.some((x) => x.to === "relayer"))); console.log(named.length ? `FAIL these visits name their lender: ${named.map(([n]) => n)}` : "ok   opened again, the page reads each new answer, and names nobody to the node nor to the relayer"); if (f || named.length) process.exit(1); }
// Word for word and in the same order to the relayer, the same things to the node. Only the number of its polls follows the time a page stays open.
const { differences } = await import("./worry-attack.mjs"), some = differences(traces);
console.log(some.length ? `FAIL the lenders do not ask the same things: ${some.slice(0, 3).join(" | ")}` : "ok   in the same situation the four lenders ask the same things, word for word"); if (some.length) process.exit(1);
console.log(browser.failed ? `${browser.failed} FAILED` : "ALL PASSED"); process.exit(browser.failed ? 1 : 0);

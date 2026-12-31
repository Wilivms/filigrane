/**
 * Nym is blocked, as in some companies: a new visitor presses "Create one with a passkey" with a real mouse, is told clearly,
 * presses "Go on without it", and uses the account in this tab. A new tab asks for the private connection again. On BSC
 * testnet it opens a vault, with the test gas of visitors.
 *
 *   npm run test:blocked -- https://filigrane-nu.vercel.app      SHOTS=folder keeps pictures. SILENT=1: the network does not refuse, it never answers
 */
import { writeFileSync } from "node:fs";
import { proxy } from "./proxy.mjs";
const way = await proxy();
way.refuse = (to) => /nymtech|:9001$/.test(to);
way.silent = process.env.SILENT === "1";
process.env.PROXY = way.url;
const { page, sleep } = await import("./browser.mjs");
const said = (words) => `/${words}/.test(document.querySelector('#in').innerText)`;
await page(0, async ({ run, until, check, click, tabTo, cdp }) => {
  const shot = async (what) => { if (!process.env.SHOTS) return; for (const [w, h] of [[1280, 900], [390, 844]]) { await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(700); writeFileSync(`${process.env.SHOTS}/blocked-${what}-${w}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); } await cdp("Emulation.clearDeviceMetricsOverride"); await sleep(300); };
  await until("window.Model?.loaded", 60);
  await click("#acc");
  await run("window.__old=1");
  await click("#in [data-a=new]");
  await check("the page reloads with the private connection, and the window comes back", until("!window.__old&&window.Model?.net?.on&&document.querySelector('#in')?.open", 60));
  const from = Date.now();
  await check("the window says that it does not open, and that nothing goes out", until(`window.Model?.net?.state==='failed'&&document.querySelector('#in').open&&${said("does not open, and nothing goes out")}`, 200));
  console.log(`     after ${Math.round((Date.now() - from) / 1000)} s, ${way.refused} attempts refused`);
  await check("no passkey can be made meanwhile, and nothing left directly", run("document.querySelector('#in [data-a=new]').disabled&&![...Model.net.flows.values()].some(f=>f.route==='direct')"));
  await shot("message");
  await run("window.__old=1");
  await check("\"Go on without it\" can be pressed", click("#in [data-net=off]", "Go on without it"));
  await check("the page comes back without it, with the window", until(`!window.__old&&window.Model?.loaded&&!Model.net.on&&document.querySelector('#in').open&&${said("Off in this tab")}`, 60));
  await shot("without");
  await click("#in [data-a=new]");
  await check("the passkey opens its accounts", until("Model.method()==='passkey'&&!document.querySelector('#in').open", 60));
  await run("Model.play('fund')"); await until("Model.account()===Model.ME.fund", 20);
  const out = await run("Model.open(true,()=>{}).catch(e=>'ERROR '+Model.error(e))");
  await check(`the account works in this tab: it opens a vault, ${out}`, out === 1);
  await click("#acc");
  await check("its window says what the servers see", until(said("the servers see your internet address"), 10));
  await shot("account");
  const other = await tabTo("#lend");
  await check("a new tab has not given it up", other.until("window.Model?.loaded&&sessionStorage.getItem('filigrane.open')===null", 60));
  await other.click("#acc");
  await check("it says that a passkey always uses the private connection", other.until(said("Always on with a passkey or a wallet"), 10));
  await other.run("window.__old=1");
  await other.click("#in [data-a=new]");
  await check("and a passkey turns it on again there", other.until("!window.__old&&window.Model?.net?.on&&document.querySelector('#in')?.open", 60));
  await check("while the first tab keeps its account", run("Model.method()==='passkey'&&!Model.net.on"));
  other.ws.close();
}, "#lend", "", false);
const bad = (await import("./browser.mjs")).failed;
console.log(bad ? `${bad} FAILED` : "ALL PASSED");
process.exit(bad ? 1 : 0);

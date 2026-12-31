/**
 * The tunnel dies while the page is open, as when a computer sleeps for an hour: the page must say so, not show old figures
 * as if all was well. Chrome goes out through a small proxy of this test, which is then closed. Needs the real Nym network.
 *
 *   node test/cut.mjs http://localhost:8123
 */
import { proxy } from "./proxy.mjs";
const way = await proxy();
process.env.PROXY = way.url;
const { page } = await import("./browser.mjs");
await page(0, async ({ run, until, check }) => {
  if (!(await check("the page is read through Nym", until("window.Model?.loaded&&Model.net.state==='ready'", 240)))) return;
  await check("a tunnel that works is not called dead", (async () => !(await until("Model.net.state!=='ready'", 45)))());
  // Another account must not leave by the same exit: its server could link the two by the address they come from.
  const before = await run("Model.net.tried");
  await run("Model.enterGuest('lender')");
  const one = await run("Model.trace().catch(()=>null)");
  await run("window.__same=1;Model.leave()");
  await check("signing out opens another tunnel, in the same page", until(`Model.net.state==='ready'&&Model.net.tried>${before}&&window.__same===1`, 90));
  const two = await run("Model.trace().catch(()=>null)");
  console.log(`     ${!one || !two ? "the address was not seen" : one === two ? "the same exit, by chance" : "another exit"}`);
  way.cut();
  const from = Date.now();
  await check("within 40 seconds the page says that the private connection stopped", until("Model.net.error==='stopped'&&!document.getElementById('net').hidden&&/stopped/.test(document.getElementById('net').textContent)", 40));
  console.log(`     after ${Math.round((Date.now() - from) / 1000)} s: ${await run("document.getElementById('net').textContent")}`);
  await check("it then says that it finds no other", until("Model.net.state==='failed'&&/stopped/.test(document.getElementById('net').textContent)", 60));
  await run("window.__same=1");
  way.open();
  await check("the network comes back: another tunnel opens by itself, and the page was not reloaded", until("Model.net.state==='ready'&&window.__same===1", 120));
  await check("and the page reads again through it", run("Model.refresh().then(()=>true)"));
  await check("nothing left directly", run("![...Model.net.flows.values()].some(f=>f.route==='direct')"));
}, "#activity", "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}", false);
const bad = (await import("./browser.mjs")).failed;
console.log(bad ? `${bad} FAILED` : "ALL PASSED");
process.exit(bad ? 1 : 0);

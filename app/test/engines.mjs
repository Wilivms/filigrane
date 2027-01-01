/**
 * The same site in the engines of Firefox and of Safari, on a computer and on a phone. WebKit as Playwright builds it is the engine
 * of Safari, not the application: the real one is still tried by hand.
 *
 *   npm i --no-save playwright && npx playwright install firefox webkit
 *   node test/engines.mjs http://localhost:8123                      a local node: the whole story of the Play page
 *   node test/engines.mjs https://filigrane-nu.vercel.app            BSC testnet: reads and decrypts through Nym, sends nothing
 */
import { devices, firefox, webkit } from "playwright";

const site = process.argv[2] ?? "http://localhost:8123", local = (await fetch(`${site}/deployment.json`).then((r) => r.json())).chainId === 31337;
let failed = 0;
async function visit(name, engine, phone) {
  const browser = await engine.launch(), context = await browser.newContext(!phone ? { viewport: { width: 1280, height: 900 } } : name === "webkit" ? devices["iPhone 15"] : { viewport: { width: 390, height: 844 } });
  if (!local) await context.addInitScript("if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}");
  const page = await context.newPage(), from = Date.now(), outside = new Set(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => { const u = new URL(r.url()); if (/^http/.test(u.protocol) && u.origin !== new URL(site).origin) outside.add(u.host); });
  const check = (what, ok) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}, ${phone ? "phone" : "computer"}: ${what} (${((Date.now() - from) / 1000).toFixed(1)} s)`); return ok; };
  // Playwright's own way to wait uses eval, which the policy of the page forbids.
  const until = async (code, seconds) => { for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (await page.evaluate(`!!(${code})`).catch(() => false)) return true; return false; };
  try {
    await page.goto(`${site}/#${local ? "play" : "positions"}`);
    if (local) {
      const told = "JSON.parse(sessionStorage.getItem('filigrane.story')||'{}')";
      for (const [i, label] of ["Let the fund ask", "Offer $40K", "Let it choose"].entries()) {
        await page.locator("#play .tk .btn:enabled", { hasText: label }).first().click({ timeout: 60_000 });
        if (!check(label, await until(`(${told}.n||0)===${i + 1}`, 150))) return;
      }
      check("the visitor reads what it lent", await until(`(${told}.out||[])[2]>0`, 120));
      for (const name of ["lend", "borrow", "positions", "auctions", "activity", "attack", "home"]) {
        await page.evaluate(`location.hash='${name}'`);
        await page.waitForTimeout(500);
        const over = await page.evaluate("document.documentElement.scrollWidth-innerWidth");
        if (over > 1) check(`${name} is ${over} px too wide`, false);
      }
    } else {
      if (!check("a tunnel opens", await until("window.Model?.net?.state==='ready'", 120))) return;
      check("the vaults are read through it", await until("Model.loaded", 90));
      check("a loan is decrypted through it", (await page.evaluate("Model.peek('lenderA').then(p=>p.lenders.some(l=>l.claim>0),e=>e.message)")) === true);
      check("nothing went around it", (await page.evaluate("[...Model.net.flows.values()].every(f=>f.route==='nym')")) && [...outside].every((h) => h === "validator.nymtech.net"));
    }
    check(`no error in the page ${errors.join(" | ")}`, !errors.length);
  } catch (error) { check(error.message.split("\n")[0], false); } finally { await browser.close(); }
}
for (const phone of [false, true]) for (const [name, engine] of [["firefox", firefox], ["webkit", webkit]]) await visit(name, engine, phone);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

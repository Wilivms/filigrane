/**
 * A visitor with two hands: a real mouse and a real keyboard, nothing else. Every button must be on the screen, uncovered and on,
 * and every field must take what is typed. The fund opens its vault, pledges, asks in secret; the lender answers, finishes the
 * choice and reads its loan; the fund repays and takes its collateral back. On a computer and on a phone. Needs a local node.
 *
 *   npm run test:hands -- http://localhost:8123      SHOTS=folder keeps a picture of each step
 */
import { writeFileSync } from "node:fs";
import { DIRECT, ask, circulate, failed, page, rpc, sleep } from "./browser.mjs";

if (!rpc) throw new Error("Run it on a local node.");
const hands = (width, height) => async ({ run, until, check, click, cdp }) => {
  const phone = width < 700, tag = phone ? "phone" : "computer", main = "document.querySelector('main').innerText";
  await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: phone });
  await sleep(1_500); // while Chrome changes the size of its window, a click lands beside the button
  let shots = 0;
  const shot = async () => { if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/hands-${tag}-${++shots}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); };
  const see = async (what, code, seconds = 60) => { const ok = await check(`${tag}: ${what}`, until(code, seconds)); await shot(); if (!ok) { console.log("    ", await run("JSON.stringify({loans:Model.db.loans.map(l=>[l.who===Model.ME.lender,l.claim,l.rank]),tenders:Model.db.tenders,cash:Model.db.cash})")); console.log(`     ${(await run(main)).replace(/\s+/g, " ").slice(0, 900)}`); throw new Error("the visitor is stuck"); } };
  const press = async (selector, label = "", what = label) => { if (!(await click(selector, label, 20))) { await see(`the button "${what}" can be pressed`, "false", 0); } };
  /** Three clicks select what a field holds, then the keyboard writes over it. */
  const type = async (id, text) => {
    const at = await run(`(()=>{const e=document.getElementById('${id}');e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)===e?[x,y]:null})()`);
    if (!at) return see(`the field ${id} can be reached`, "false", 0);
    for (let n = 1; n <= 3; n++) for (const kind of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type: kind, x: at[0], y: at[1], button: "left", clickCount: n });
    await cdp("Input.insertText", { text: String(text) });
    if ((await run(`document.getElementById('${id}').value`)) !== String(text)) await see(`the field ${id} takes ${text}`, "false", 0);
  };
  const seat = async (name) => { await press("#seat button", name); await until(`Model.account()===Model.ME.${name === "Fund" ? "fund" : "lender"}`, 20); };
  const tab = async (name) => { await press("#tabs a", name); await until(`document.body.dataset.p==='${name.toLowerCase()}'`, 10); await sleep(600); };
  const own = "Model.db.loans.filter(l=>l.who===Model.ME.lender)";

  await press("#acc", "", "account");
  await press("#in button", "Start now");
  await see("two test accounts open", "Model.ME.fund&&Model.ME.lender&&!Model.partial&&!document.querySelector('#in').open");
  await seat("Fund"); // first: on a phone, the tabs are those of the seat
  await tab("Borrow");
  await press("main button", "Create my vault");
  await see("the fund has its vault", "Model.own&&document.querySelector('#amt')");
  await type("amt", 100);
  await press("main .tk form .btn");
  await see("it pledges $100K of bitcoin", "Model.books(Model.own)?.rows[0].held>99&&!document.querySelector('main .tk form .btn')?.disabled");
  await press("main button", "Ask my lenders in secret");
  await until("document.getElementById('na')", 10);
  await type("na", 20); await type("nr", 5); await type("nm", 2);
  await type("ni", await run("Model.ME.lender"));
  await press("main .tk form .btn", "Ask for 20K");
  await see("it asks for $20K at 5% at most", "Model.db.tenders.some(t=>t.v===Model.own&&t.state==='open')&&/are asked/.test(document.querySelector('#borrow').innerText)");
  await seat("Lender");
  await tab("Lend");
  await see("the lender is asked, without the sum", "document.getElementById('ta')&&Model.db.tenders.some(t=>t.admitted&&t.asked===null)");
  await type("ta", 15); await type("tr", 3);
  await press("main .tk form .btn", "Offer 15K at 3%");
  await see("its offer is in", "Model.db.tenders.some(t=>t.mine)");
  await sleep(1500);
  await press("#lend .tk .btn", "Finish the choice");
  // The page plays two more lenders, 10K each: the lower rate is served first, and the visitor lends the 10K that are left.
  await see("the choice is made, and it reads what it lent: $10K at 3%", `${own}.some(l=>Math.abs(l.claim-10.3)<.01)`, 90);
  await tab("Positions");
  await see("Positions shows the loan", "/10\\.3K/.test(document.querySelector('#positions').innerText)");
  await seat("Fund"); // first: on a phone, the tabs are those of the seat
  await tab("Borrow");
  await see("the fund reads what it owes", "/10\\.3K/.test(document.querySelector('#borrow').innerText)");
  const loan = await run(`${own}[0].id`);
  await press(`#borrow .tb [data-id="l${loan}"]`);
  await see("it chooses the loan to repay", "/^Repay/.test(document.querySelector('#borrow .tk').innerText)", 10);
  await type("amt", 10.3);
  await press("main .tk form .btn", "Repay");
  await see("it repays", `/Repaid 10.3K/.test(${main})`, 90);
  await press("#borrow .tb [data-id=a0]");
  await until("document.querySelector('#amt')", 10);
  await press("#borrow .tk button", "Withdraw");
  await type("amt", 50);
  await press("main .tk form .btn", "Withdraw");
  await see("and takes back the collateral that the others do not need", "Math.abs(Model.books(Model.own)?.rows[0].held-50)<1", 90);
};
await circulate();
const only = process.env.ONLY;
if (!only || only === "computer") await page(0, hands(1280, 900), "#home", DIRECT);
if (!only || only === "phone") await page(0, hands(390, 844), "#home", DIRECT);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

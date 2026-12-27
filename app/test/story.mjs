/**
 * The story of the Play page and the guest accounts, in a real browser on a local node. Transactions are really sent there.
 *
 *   npm run test:story -- http://localhost:8123       built for chain 31337, with a seeded demo
 *
 * ONLY=story, ONLY=lost, ONLY=vote, ONLY=large, ONLY=slow, ONLY=late, ONLY=dates or ONLY=access runs one part.
 */
import { ask, failed, page, rpc } from "./browser.mjs";

if (!rpc) throw new Error("This test breaks things on purpose: run it on a local node.");

/**
 * `__lose`: transactions leave, but their answer never comes back, as when a phone loses its network at the wrong moment.
 * It is the number of transactions that still go through normally. `__mute` cuts the decryption of private amounts, and nothing else.
 */
const CUT = `{const f=window.fetch.bind(window);window.__lose=null;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(window.__mute&&/0xd28e4071/.test(b))return new Response('{}',{status:503});const a=await f(i,o);if(/eth_sendRawTransaction/.test(b)&&window.__lose!==null){if(window.__lose>0)window.__lose--;else return new Response('{}',{status:503})}return a}}`;
const STEPS = ["Pledge $100K", "Lend $50K", "Try to lend $40K"];
const told = "(JSON.parse(sessionStorage.getItem('filigrane.story')||'{}').n||0)";
const mine = "Model.db.loans.filter(l=>l.v===Model.own)";
const ops = (kind) => `Model.db.ops.filter(o=>o.v===Model.own&&o.kind==='${kind}').length`;
const loan = "Model.story.see('fund').then(x=>[x.collateral,x.lenderA,x.lenderB].map(Math.round).join())";
const said = "document.querySelector('#play .tk .say').innerText"; // what the page answers
const idle = "[...document.querySelectorAll('#play .tk .btn')].some(b=>!b.disabled)";

async function reload(t) {
  await t.cdp("Page.reload");
  await t.sleep(500);
  await t.until("window.Model?.loaded && Model.account()", 60);
  await t.run(CUT);
}
async function step(t, n) {
  await t.until(idle, 30);
  await t.press(STEPS[n]);
  return t.until(`${told}===${n + 1}`, 120);
}
/** The answer of a step, once it is decrypted. 1 is yes. */
const out = (n) => `(JSON.parse(sessionStorage.getItem('filigrane.story')||'{}').out||[])[${n}]`;
const answered = (t, n) => t.until(`${out(n)}>0`, 60);

// Lender A is owed its $50K and 2% of interest.

/** The story from one end to the other, with a reload after each step. */
async function story(t) {
  const { check, run, until, press } = t;
  await run(CUT);
  await check("the fund pledges, without any account", step(t, 0));
  const who = await run("JSON.stringify([Model.ME,Model.own])");
  await reload(t);
  await check("a reload keeps the accounts and the vault", (await run("JSON.stringify([Model.ME,Model.own])")) === who && /0x/.test(await run("Model.own")));
  await check("Lender A lends", step(t, 1));
  await reload(t);
  await run("window.__mute=true"); // the answer is late: the page must not guess it
  await check("Lender B's loan is onchain", step(t, 2));
  await check("until the answer comes, the page does not say refused", run("!/The loan was refused|0, refused/.test(document.querySelector('#play').innerText)&&/Accepted or refused/.test(document.querySelector('#play h1').innerText)"));
  await check("it shows what the public sees of both loans", run("document.querySelectorAll('#play .duel dl').length===2&&/Private/.test(document.querySelector('#play .duel').innerText)"));
  await reload(t); // __mute is gone
  await check("Lender B gets its answer, even after a reload", answered(t, 2));
  await check("it is a refusal, decrypted by Lender B: " + (await run(out(2))), (await run(out(2))) === 2);
  await check("the two answers before it are yes", (await answered(t, 0)) && (await answered(t, 1)) && (await run(`${out(0)}===1&&${out(1)}===1`)));
  await until(`${mine}.length===2`, 20);
  const amounts = await run(loan);
  await check(`Lender A is accepted and Lender B refused: ${amounts}`, amounts === "100,51,0");
  await check("the page says so", until("/The loan was refused/.test(document.querySelector('#play').innerText)", 10));
  for (const [w, told] of [["lenderA", true], ["fund", true], ["lenderB", false], ["public", false]]) {
    await run(`document.querySelector('#play [data-e=${w}]').click()`);
    await until(w === "public" ? "/two loans that look the same/.test(document.querySelector('#pn').innerText)" : "/Decrypted for this account/.test(document.querySelector('#pn').innerText)&&!/Decrypting/.test(document.querySelector('#play').innerText)", 20);
    const said = await run("/51K is the \\$50K lent, plus 2% of interest/.test(document.querySelector('#pn').innerText)");
    await check(`${w}: ${told ? "the page says why it reads $51K and not $50K" : "nothing is said about the loan of Lender A"}`, said === told && (told || !(await run("/51K/.test(document.querySelector('#play').innerText)"))));
  }
  await check("the vault is still the same", (await run("JSON.stringify([Model.ME,Model.own])")) === who);
  await check("one deposit and two loans, no more", (await run(`[${ops("Deposit")},${ops("Lend")}].join()`)) === "1,2");
  for (const w of ["lenderA", "lenderB"]) {
    const seen = await run(`Model.story.see('${w}').then(x=>JSON.stringify(x))`), x = JSON.parse(seen);
    await check(`${w} reads its loan and nothing else: ${seen}`, x[w] === (w === "lenderA" ? 51 : 0) && Object.entries(x).every(([k, v]) => k === w || v === null));
    const pried = await run(`Model.story.pry('${w}').then(r=>JSON.stringify(r.said),e=>'ERROR '+e.message)`);
    await check(`${w} is refused the loan of its rival: ${pried}`, !/ERROR|null/.test(pried));
  }
  await run("Model.leave()");
  await check("signing out deletes the accounts and the story", (await run("Object.keys(sessionStorage).filter(k=>/^filigrane/.test(k)).join()")) === "");
  await t.cdp("Page.reload"); await t.sleep(500); await until("window.Model?.loaded", 60); await t.sleep(1500);
  await check("and a reload does not bring them back", run("!Model.account()&&!Model.guest()"));
  await check("the page then starts from the first step", until(`/${STEPS[0].replace("$", "\\$")}/.test(document.querySelector('#play').innerText)`, 10));
}

/** Each step loses the network at the worst moment, then the visitor presses the button again. */
async function lost(t) {
  const { check, run, until, press } = t;
  await run(CUT);
  // The amount cannot be read after the transaction, or the answer to the transaction itself is lost.
  const again = async (n, name, cut, mend) => {
    await until(idle, 30);
    await run(cut);
    await run(`${said}=''`);
    await press(STEPS[n]);
    await check(`${name}: the step fails and says it`, (await until(`${idle}&&${said}`, 90)) && (await run(told)) === n);
    console.log(`     ${await run(said)}`);
    await run(mend);
  };
  await again(0, "the answer to the creation of the vault is lost", "window.__lose=0", "window.__lose=null");
  await again(0, "the answer to a later transaction is lost", "window.__lose=1", "window.__lose=null");
  await run("window.__mute=true");
  await check("then the pledge works, even if its answer cannot be decrypted", step(t, 0));
  await check("the page offers to read the answer again", until("document.querySelector('#play [data-hear]')", 90));
  await run("window.__mute=false;document.querySelector('#play [data-hear]').click()");
  await check("and the answer comes", answered(t, 0));
  await check("one deposit", (await until(`${ops("Deposit")}>0`, 20)) && (await run(ops("Deposit"))) === 1);
  await until(idle, 30);
  await t.sleep(4000); // the next steps are ready
  await again(1, "the answer to the loan is lost", "window.__lose=0", "window.__lose=null");
  await reload(t);
  await check("then Lender A lends, even after a reload", step(t, 1));
  await reload(t); // nothing is ready any more: the offer and the encryption are found again, or done again
  await again(2, "the answer to the loan is lost", "window.__lose=0", "window.__lose=null");
  await check("then Lender B's loan is found", step(t, 2));
  await check("and its answer is read", (await answered(t, 2)) && (await run(out(2))) === 2);
  await until(`${mine}.length===2`, 20);
  const amounts = await run(loan);
  await check(`one loan each, the second refused: ${amounts}`, amounts === "100,51,0" && (await run(ops("Lend"))) === 2);
  await check("each lender got one offer", (await run("Model.db.offers.filter(o=>o.v===Model.own).length")) === 0);
  const seen = JSON.parse(await run("sessionStorage.getItem('filigrane.story')")).seen;
  await check("both transactions can still be compared", seen[1]?.gas > 1e6 && seen[2]?.gas > 1e6 && /^0x/.test(seen[2]?.hash));
}

/** After the story, the same vault opens a vote. One of the test lenders fails on the way. */
async function vote(t) {
  const { check, run, until } = t;
  await run(CUT);
  for (const n of [0, 1, 2]) await step(t, n);
  await answered(t, 2);
  await until(`${mine}.length===2`, 20);
  await check("three test lenders are missing", (await run("Model.missing().lenders")) === 3);
  // Test money, then an offer, a right and a loan for each lender: the second loan is lost.
  await run("window.__lose=8");
  await check("the second test lender fails", /ERROR/.test(await run("Model.practice(()=>{}).then(String,e=>'ERROR '+e.message)")));

  await run("window.__lose=null");
  const again = await run("Model.practice(()=>{}).then(String,e=>'ERROR '+e.message)"), loans = await run(ops("Lend"));
  await check(`pressing again adds the missing ones only: ${again}`, again === "1");
  await check(`five lenders tried once each, the test lenders included: ${loans} loans`, loans === 5);
  await check("the fund asks for an exception and the test lenders vote", (await run("Model.ask(5,2,()=>{}).then(String,e=>'ERROR '+e.message)")) === "1");
  await run("Model.play('lender')");
  await check("Lender A votes", (await run("Model.vote(Model.own??Model.db.loans.find(l=>l.who===Model.ME.lender).v,1,()=>{}).then(String,e=>'ERROR '+e.message)")) === "1");
  const v = "Model.db.loans.find(l=>l.who===Model.ME.lender).v";
  await t.pass(1200);
  const end = await run(`Model.conclude(${v},()=>{}).then(String,e=>'ERROR '+e.message)`);
  await check(`the exception is accepted: ${end}`, end === "1");
}

/** More than one million dollars at once: what is created in public is a round sum, not the amount. */
async function large(t) {
  const { check, run } = t;
  await step(t, 0);
  const from = Number(await ask("eth_blockNumber")), who = (await run("Model.ME.fund")).slice(2).toLowerCase();
  const said = await run("Model.addCash(1234.567,()=>{}).then(String,e=>'ERROR '+e.message)");
  await check(`the fund adds $1,234,567 to its vault: ${said}`, said === "1");
  const minted = [];
  for (let n = from + 1; n <= Number(await ask("eth_blockNumber")); n++)
    for (const { input } of (await ask("eth_getBlockByNumber", [`0x${n.toString(16)}`, true])).transactions) if (input.length === 138 && input.includes(who)) minted.push(BigInt(`0x${input.slice(74)}`));
  await check(`created in public: ${minted.map((m) => m / 1_000_000n).join()} dollars`, minted.length === 1 && minted[0] === 10n ** 13n);
}

/** Zama's network can take 10 to 40 seconds to decrypt. No step waits for it, and the end is never guessed. */
async function slow(t) {
  const { check, run, until } = t, began = Date.now();
  await run("{const f=window.fetch.bind(window);window.__asked=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/0xd28e4071/.test(b)){window.__asked++;await new Promise(r=>setTimeout(r,9e3))}return f(i,o)}}");
  for (const n of [0, 1, 2]) {
    const from = Date.now(), ok = await step(t, n), seconds = (Date.now() - from) / 1000;
    await check(`${STEPS[n]} is over after ${seconds.toFixed(1)} s, while each decryption takes 9 more`, ok && seconds < 8);
    await check("the page says that the answer is being decrypted", run("/Decrypting, \\d+\\ss|decrypting the answer/.test(document.querySelector('#play').innerText)"));
    await check("and shows what the public sees of the transaction", run("/Amount/.test(document.querySelector('#play').innerText)&&/Private/.test(document.querySelector('#play').innerText)&&/\\dM/.test(document.querySelector('#play').innerText)"));
  }
  // The page sets its clock on the chain when it is wrong: here it moves by 100 seconds. The time given to the permits stays the
  // one of the chain, as in the real page: a permit signed after this would start in the future, and be refused for good.
  await run("{const now=Date.now,chain=window.chainNow;Date.now=()=>now()+1e5;window.chainNow=()=>chain()-1e5}");
  await new Promise((r) => setTimeout(r, 1500));
  const shown = await run("Math.max(...[...document.querySelectorAll('#play [data-since]')].map(q=>Number(/\\d+/.exec(q.textContent))))"), real = (Date.now() - began) / 1000;
  await check(`the seconds shown are real ones, even when the clock moves: ${shown} for ${real.toFixed(0)}`, shown <= real + 1);
  await check("no refusal is shown before the answer", run(`${out(2)}===undefined&&!/The loan was refused|0, refused/.test(document.querySelector('#play').innerText)`));
  await check("the refusal comes from a decryption", (await answered(t, 2)) && (await run("window.__asked")) > 0 && (await until("/The loan was refused/.test(document.querySelector('#play').innerText)", 5)));
}

/** The public node is made of several machines. Just after a transaction, the one that answers may not know it yet. */
async function late(t) {
  const { check, run, until, press } = t;
  await run("{const f=window.fetch.bind(window);let at=0;window.__behind=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/eth_estimateGas|eth_fillTransaction/.test(b)&&Date.now()-at<1000){window.__behind++;const q=JSON.parse(b),e=x=>({jsonrpc:'2.0',id:x.id,error:{code:3,message:'execution reverted'}});return new Response(JSON.stringify(Array.isArray(q)?q.map(e):e(q)),{headers:{'content-type':'application/json'}})}const a=await f(i,o);if(/eth_sendRawTransaction/.test(b))at=Date.now();return a}}");
  for (const n of [0, 1, 2]) await check(`${STEPS[n]}, with a node that is late`, step(t, n));
  await check(`the node was late ${await run("window.__behind")} times`, (await run("window.__behind")) > 5);
  // A real failure is still shown, and stays on the screen when the page reads the chain again.
  await run("Model.leave()"); await t.cdp("Page.reload"); await t.sleep(500); await until("window.Model?.loaded", 60); await t.sleep(1000);
  await run("Model.story.pledge=()=>Promise.reject(new Error('The network is down.'))");
  await press(STEPS[0]);
  await until(`/network is down/.test(${said})`, 10);
  await run("Model.onchange()");
  await check("a failure stays on the screen", run(`/network is down/.test(${said})`));
}

/** The contract sells a loan only to a lender with the same due date, to the second. Two offers of the same day must agree. */
async function dates(t) {
  const { check, run } = t;
  await step(t, 0);
  const offer = (to, days, rank = 2) => run(`Model.propose({to:'${to}',rank:${rank},days:${days},rate:2},()=>{}).then(String,e=>'ERROR '+e.message)`);
  const others = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222", "0x3333333333333333333333333333333333333333"];
  const sent = [await offer(others[0], 30)];
  await t.pass(3);
  sent.push(await offer(others[1], 30), await offer(others[2], 4 / 1440));
  await check(`three offers sent just after the first step: ${sent}`, sent.join() === "1,1,1");
  const due = JSON.parse(await run("JSON.stringify(Model.db.offers.filter(o=>o.v===Model.own&&/^0x(1|2|3)\\1{39}$/.test(o.to)).sort((a,b)=>a.n-b.n).map(o=>o.due-Date.now()))")).map((ms) => ms / 1000);
  const same = await run("new Set(Model.db.offers.filter(o=>o.v===Model.own&&/^0x(1|2|3)\\1{39}$/.test(o.to)).sort((a,b)=>a.n-b.n).slice(0,2).map(o=>o.due)).size===1");
  await check(`two loans of 30 days end together: ${due.map(Math.round)}`, due.length === 3 && same && Math.abs(due[0] / 86_400 - 30) <= 0.51);
  await check("a loan of 4 minutes still lasts 4 minutes", due[2] > 200 && due[2] < 260);
}

/** The fund lets an auditor read. New data arrives all the time: it must not take the button that ends the access away. */
async function access(t) {
  const { check, run, until } = t;
  await step(t, 0);
  await run("location.hash='activity'");
  await until("document.querySelector('#activity [data-access=give]')", 20);
  await run("document.querySelector('#activity [data-access=give]').click()");
  const panel = "document.querySelector('#activity .tk')", end = `${panel}.querySelector('[data-x]')`;
  await run("{const a=document.getElementById('aw');a.value='0x1111111111111111111111111111111111111111';a.dispatchEvent(new Event('input',{bubbles:true}))}");
  await run(`${panel}.querySelector('form').requestSubmit()`);
  await check("the access is given", until(`${end}&&!${end}.hidden`, 60));
  await run("document.activeElement.blur();Model.onchange()");
  await check("the button that ends it stays when new data arrives", run(`!!${end}&&!${end}.hidden`));
  await run(`${end}?.click()`);
  await check("the access is ended", until(`/Ended/.test(${panel}.innerText)`, 60));
  await run("document.activeElement.blur();Model.onchange()");
  await check("the answer to an action stays when new data arrives", run(`/Ended/.test(${panel}.innerText)`));
  // Another tab is another screen: what arrives there shows at once.
  await run("location.hash='borrow'");
  await t.sleep(800);
  await run("document.querySelector('#borrow .tk').innerHTML='old';Model.onchange()");
  await check("another tab is not held", run("document.querySelector('#borrow .tk').innerText!=='old'"));
  await run("location.hash='activity'");
  await t.sleep(800);
  await run("document.querySelector('#activity [data-id]').click();Model.onchange()");
  await check("choosing a line of the list shows it again", run(`!${panel}.querySelector('form')`));
}

const only = process.env.ONLY, parts = { story, lost, vote, large, slow, late, dates, access };
for (const [name, work] of Object.entries(parts)) if (!only || name === only) await page(0, work, "#play");
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

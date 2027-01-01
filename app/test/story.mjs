/**
 * The story of the Play page and the guest accounts, in a real browser on a local node. Transactions are really sent there.
 *
 *   npm run test:story -- http://localhost:8123       built for chain 31337, with a seeded demo
 *
 * ONLY=story, ONLY=rate, ONLY=poor, ONLY=lost, ONLY=vote, ONLY=large, ONLY=slow, ONLY=behind, ONLY=late, ONLY=dates or ONLY=access runs one part.
 */
import { ask, failed, page, rpc } from "./browser.mjs";

if (!rpc) throw new Error("This test breaks things on purpose: run it on a local node.");

/**
 * `__lose`: transactions leave, but their answer never comes back, as when a phone loses its network at the wrong moment.
 * It is the number of transactions that still go through normally. `__mute` cuts the decryption of private amounts, and nothing else.
 */
const CUT = `{const f=window.fetch.bind(window);window.__lose=null;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(window.__mute&&/0xd28e4071/.test(b))return new Response('{}',{status:503});const a=await f(i,o);if(/eth_sendRawTransaction/.test(b)&&window.__lose!==null){if(window.__lose>0)window.__lose--;else return new Response('{}',{status:503})}return a}}`;
const STEPS = ["Let the fund ask", "Offer $40K at", "Let it choose"];
const vault = "(Model.own??Model.db.tenders.find(t=>t.admitted)?.v)"; // a lender owns none: it looks at the one that asked
const told = "(JSON.parse(sessionStorage.getItem('filigrane.story')||'{}').n||0)";
const ops = (kind) => `Model.db.ops.filter(o=>o.v===${vault}&&o.kind==='${kind}').length`;
const loan = "Model.story.see('fund').then(x=>[x.loans.you,x.loans.lenderB,x.loans.lenderC].join())";
const LENT = "20.6,40.8,0"; // $60K asked: B is first with $40K at 2%, the visitor gets the $20K left at 3%, C asked for 4%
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
/** The answer of a step, once it is decrypted. 1 is yes. The last one is what the visitor lent. */
const out = (n) => `(JSON.parse(sessionStorage.getItem('filigrane.story')||'{}').out||[])[${n}]`;
const answered = (t, n) => t.until(`${out(n)}>0`, 60);

/** The first step, then the seat of the fund. */
async function fund(t) {
  await step(t, 0);
  await t.run("document.querySelector('#seat [data-r=fund]').click()");
  await t.until("Model.account()===Model.ME.fund", 10);
}

/** The story from one end to the other, with a reload after each step. */
async function story(t) {
  const { check, run, until, press } = t;
  await run(CUT);
  await check("the fund asks, without any account", step(t, 0));
  await until(`/0x/.test(${vault})`, 20);
  const who = await run(`JSON.stringify([Model.ME,${vault}])`);
  await check("the visitor sits among the lenders", run("Model.account()===Model.ME.lender"));
  await reload(t);
  await until(`/0x/.test(${vault})`, 20);
  await check("a reload keeps the accounts and the vault", (await run(`JSON.stringify([Model.ME,${vault}])`)) === who && /0x/.test(await run(vault)));
  await check("the visitor answers", step(t, 1));
  await reload(t);
  await check("the rate is kept", (await run("JSON.parse(sessionStorage.getItem('filigrane.story')).rate")) === 3);
  await run("window.__mute=true"); // the answer is late: the page must not guess it
  await check("the contract chooses", step(t, 2));
  await check("until the answer comes, the page does not say who was chosen", run("!/You lent|Nothing\\b/.test(document.querySelector('#play').innerText)&&/Who was chosen/.test(document.querySelector('#play h1').innerText)"));
  await reload(t); // __mute is gone
  await check("the visitor gets the answer, even after a reload", answered(t, 2));
  await check("$20.6K, decrypted by the visitor: " + (await run(out(2))), (await run(out(2))) === 20.6);
  await check("the two answers before it are yes", (await answered(t, 0)) && (await answered(t, 1)) && (await run(`${out(0)}===1&&${out(1)}===1`)));
  const amounts = await run(loan);
  await check(`the lowest rate is served first, the highest gets nothing: ${amounts}`, amounts === LENT);
  await check("the page says so", until("/You lent a part of it/.test(document.querySelector('#play').innerText)", 10));
  await check("it shows the three offers as the public sees them", until("document.querySelectorAll('#play .duel').length===1&&(document.querySelector('#play .duel').innerText.match(/Private/g)||[]).length===3", 10));
  // Each one reads its own line. The fund reads what it owes, and never the rate of an offer.
  const own = { public: [], you: ["3%", "20.6K"], lenderB: ["2%", "40.8K"], lenderC: ["4%", "Nothing"], fund: ["5% at most", "60K", "20.6K", "40.8K", "Nothing"] };
  for (const [w, mine] of Object.entries(own)) {
    await run(`document.querySelector('#play [data-e=${w}]').click()`);
    await until("!/Reading/.test(document.querySelector('#play .tb').innerText)", 20);
    const table = await run("document.querySelector('#play .tb').innerText"), others = [...new Set(Object.values(own).flat())].filter((x) => !mine.includes(x));
    await check(`${w} sees ${mine.join(", ") || "nothing"} and no more`, mine.every((x) => table.includes(x)) && !others.some((x) => new RegExp(`(^|\\s)${x}(\\s|$)`).test(table)));
  }
  await check("the vault is still the same", (await run(`JSON.stringify([Model.ME,${vault}])`)) === who);
  await check("one deposit and three offers, no more", (await run(`[${ops("Deposit")},${ops("Tender offer")}].join()`)) === "1,3");
  for (const w of ["you", "lenderB", "lenderC"]) {
    const x = JSON.parse(await run(`Model.story.see('${w}').then(x=>JSON.stringify(x))`));
    await check(`${w} decrypts its rate and its loan, nothing else`, x.asked === null && x.top === null && [x.rates, x.loans].every((o) => Object.entries(o).every(([k, v]) => (k === w ? v !== null : v === null))));
    const pried = await run(`Model.story.pry('${w}').then(r=>JSON.stringify(r.said),e=>'ERROR '+e.message)`);
    await check(`${w} is refused the rate of its rival: ${pried}`, !/ERROR|null/.test(pried));
  }
  await run("Model.leave()");
  await check("signing out deletes the accounts and the story", (await run("Object.keys(sessionStorage).filter(k=>/^filigrane/.test(k)).join()")) === "");
  await t.cdp("Page.reload"); await t.sleep(500); await until("window.Model?.loaded", 60); await t.sleep(1500);
  await check("and a reload does not bring them back", run("!Model.account()&&!Model.guest()"));
  await check("the page then starts from the first step", until(`/${STEPS[0]}/.test(document.querySelector('#play').innerText)`, 10));
}

/** The rate decides: the lowest lends all of it, the highest nothing. */
async function rate(t) {
  const { check, run, until } = t;
  await check("the fund asks", step(t, 0));
  await run("{const g=document.getElementById('rt');g.value=5;g.dispatchEvent(new Event('input',{bubbles:true}))}");
  await until("Model.db.cash.lender===200&&document.getElementById('rt')", 20);
  const before = await run("Model.db.cash.lender");
  await check("the button says the rate that was chosen", until("/at 5%/.test(document.querySelector('#play .tk .btn').textContent)", 5));
  await step(t, 1);
  await step(t, 2);
  await check("the highest rate lends nothing", until(`${out(2)}===0`, 60));
  await check("and the page says it", until("/You lent nothing/.test(document.querySelector('#play h1').innerText)", 10));
  const amounts = await run(loan);
  await check(`the two others lend it all: ${amounts}`, amounts === "0,40.8,20.8");
  await check(`the money is back: ${before}K`, before === 200 && until(`Model.db.cash.lender===${before}`, 20));
}

/** The fund has almost no gas left before the last step: it is the fund that must be filled, not the lender who is looking. */
async function poor(t) {
  const { check, run, until } = t;
  await check("the fund asks", step(t, 0));
  await check("the visitor answers", step(t, 1));
  await until("Model.db.tenders.some(t=>t.offers===3)", 60);
  const fund = await run("Model.ME.fund");
  await ask("anvil_setBalance", [fund, "0x1"]);
  await check("the choice is made with a fund that has no gas left", step(t, 2));
  await check("the visitor reads what it lent", answered(t, 2));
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
  await check("then the fund asks, even if the answer cannot be decrypted", step(t, 0));
  await check("the page offers to read the answer again", until("document.querySelector('#play [data-hear]')", 90));
  await run("window.__mute=false;document.querySelector('#play [data-hear]').click()");
  await check("and the answer comes", answered(t, 0));
  await check("one deposit", (await until(`${ops("Deposit")}>0`, 20)) && (await run(ops("Deposit"))) === 1);
  await until(idle, 30);
  await t.sleep(4000); // the next steps are ready
  await again(1, "the answer to the offer is lost", "window.__lose=0", "window.__lose=null");
  await reload(t);
  await check("then the offer is found, even after a reload", step(t, 1));
  await reload(t); // nothing is ready any more: what is onchain is found again
  // Nobody needs the answer to a count: the page looks at the vault, and goes on.
  await run("window.__lose=0");
  await check("the count ends, even if the answer to each of its transactions is lost", step(t, 2));
  await run("window.__lose=null");
  await check("and the loan is read", (await answered(t, 2)) && (await run(out(2))) === 20.6);
  const amounts = await run(loan);
  await check(`one offer each, and one choice: ${amounts}`, amounts === LENT && (await run("Model.refresh().then(()=>" + ops("Tender offer") + ")")) === 3);
  const seen = JSON.parse(await run("sessionStorage.getItem('filigrane.story')")).seen;
  await check("the transactions can still be opened", seen[1]?.gas > 1e6 && /^0x/.test(seen[2]?.hash));
  if (!(await check("the three offers can be compared", until("document.querySelectorAll('#play .duel').length===1", 20)))) console.log(`     ${await run("JSON.stringify(Model.story.traces())")}`);
}

/** After the story, the same vault opens a vote. One of the test lenders fails on the way. */
async function vote(t) {
  const { check, run, until } = t;
  await run(CUT);
  for (const n of [0, 1, 2]) await step(t, n);
  await answered(t, 2);
  await run("Model.refresh()");
  await run("Model.play('fund')");
  await until("Model.account()===Model.ME.fund", 10);
  await check("two lenders lent, two are missing", until("Model.missing()?.lenders===2", 20));
  // An offer, a right and a loan for each lender: one of them is lost on the way.
  await run("window.__lose=4");
  await check("the second test lender fails", /ERROR/.test(await run("Model.practice(()=>{}).then(String,e=>'ERROR '+e.message)")));

  await run("window.__lose=null");
  const again = await run("Model.practice(()=>{}).then(String,e=>'ERROR '+e.message)"), loans = await run(`[${ops("Lend")},Model.missing().lenders].join()`);
  await check(`pressing again adds the missing ones only: ${again}`, again === "1");
  await check(`two more loans, one each, and nobody is missing: ${loans}`, loans === "2,0");
  await check("the fund asks for an exception and the test lenders vote", (await run("Model.ask(5,2,()=>{}).then(String,e=>'ERROR '+e.message)")) === "1");
  await run("Model.play('lender')");
  await check("the visitor votes", (await run("Model.vote(Model.own??Model.db.loans.find(l=>l.who===Model.ME.lender).v,1,()=>{}).then(String,e=>'ERROR '+e.message)")) === "1");
  const v = "Model.db.loans.find(l=>l.who===Model.ME.lender).v";
  await t.pass(1200);
  const end = await run(`Model.conclude(${v},()=>{}).then(String,e=>'ERROR '+e.message)`);
  await check(`the exception is accepted: ${end}`, end === "1");
}

/** More than one million dollars at once: what is created in public is a round sum, not the amount. */
async function large(t) {
  const { check, run } = t;
  await fund(t);
  const from = Number(await ask("eth_blockNumber")), who = (await run("Model.ME.fund")).slice(2).toLowerCase();
  const said = await run("Model.addCash(1234.567,()=>{}).then(String,e=>'ERROR '+e.message)");
  await check(`the fund adds $1,234,567 to its vault: ${said}`, said === "1");
  const minted = [];
  for (let n = from + 1; n <= Number(await ask("eth_blockNumber")); n++)
    for (const { input } of (await ask("eth_getBlockByNumber", [`0x${n.toString(16)}`, true])).transactions) if (input.length === 138 && input.includes(who)) minted.push(BigInt(`0x${input.slice(74)}`));
  await check(`created in public: ${minted.map((m) => m / 1_000_000n).join()} dollars`, minted.length === 1 && minted[0] === 10n ** 13n);
}

/** Zama's network can take 10 to 40 seconds to decrypt. No step waits for it, and the end is never guessed. */
/** A node that is one block late answers a reading with an error, once in a while. The same question a moment later is answered: a step must not stop for that. */
const BEHIND = `{const f=window.fetch.bind(window),says=[[-32602,'BlockOutOfRangeError: block height is 138 but requested was 137'],[-32000,'header not found'],[-32000,'missing trie node 6a1f (path ) state is not available']];window.__late=0;let n=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/"eth_/.test(b)&&!/"eth_send/.test(b)&&++n%4===0){const [code,message]=says[window.__late++%3],q=JSON.parse(b),no=({id})=>({jsonrpc:'2.0',id,error:{code,message}});return new Response(JSON.stringify(Array.isArray(q)?q.map(no):no(q)),{headers:{'content-type':'application/json'}})}return f(i,o)}}`;
async function behind(t) {
  const { check, run } = t;
  for (const n of [0, 1, 2]) await check(`${STEPS[n]}, while one reading in four fails`, step(t, n));
  const late = await run("window.__late");
  await check(`the node was late ${late} times`, late > 10);
}
async function slow(t) {
  const { check, run, until } = t, began = Date.now();
  // Well under the 10 seconds after which the page gives a question up: at 9, a busy computer crossed that line one time in forty.
  await run("{const f=window.fetch.bind(window);window.__asked=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/0xd28e4071/.test(b)){window.__asked++;await new Promise(r=>setTimeout(r,6e3))}return f(i,o)}}");
  for (const n of [0, 1, 2]) {
    const from = Date.now(), ok = await step(t, n), seconds = (Date.now() - from) / 1000;
    await check(`${STEPS[n]} is over after ${seconds.toFixed(1)} s, while each decryption takes 6 more`, ok && seconds < 5.5);
    await check("the page says that the answer is being decrypted", run("/Decrypting, \\d+\\ss|decrypting the answer/.test(document.querySelector('#play').innerText)"));
    if (n < 2) await check("and shows what the public sees of the transactions", run("/Amount/.test(document.querySelector('#play').innerText)&&/Private/.test(document.querySelector('#play').innerText)&&/\\dM/.test(document.querySelector('#play').innerText)"));
  }
  // The page sets its clock on the chain when it is wrong: here it moves by 100 seconds. The time given to the permits stays the
  // one of the chain, as in the real page: a permit signed after this would start in the future, and be refused for good.
  await run("{const now=Date.now,chain=window.chainNow;Date.now=()=>now()+1e5;window.chainNow=()=>chain()-1e5}");
  await new Promise((r) => setTimeout(r, 1500));
  const shown = await run("Math.max(...[...document.querySelectorAll('#play [data-since]')].map(q=>Number(/\\d+/.exec(q.textContent))))"), real = (Date.now() - began) / 1000;
  await check(`the seconds shown are real ones, even when the clock moves: ${shown} for ${real.toFixed(0)}`, shown <= real + 1);
  await check("no result is shown before the answer", run(`${out(2)}===undefined&&!/You lent/.test(document.querySelector('#play').innerText)`));
  const came = (await answered(t, 2)) && (await run("window.__asked")) > 0 && (await until("/You lent a part/.test(document.querySelector('#play').innerText)", 5));
  // A failure has to explain itself: this one took a day to be understood.
  if (!came) console.log("     the page:", await run("JSON.stringify({kept:sessionStorage.getItem('filigrane.story'),asked:window.__asked,offers:Model.story.traces().map(t=>t.what),text:document.querySelector('#play').innerText.slice(0,1500)})"), "answer:", await run("Model.story.answer(2).then(String,e=>'ERROR '+(e.stack||e))"));
  await check("the result comes from a decryption", came);
}

/** The public node is made of several machines. Just after a transaction, the one that answers may not know it yet. */
async function late(t) {
  const { check, run, until, press } = t;
  await run("{const f=window.fetch.bind(window);let at=0;window.__behind=0;window.fetch=async(i,o)=>{const b=String(o?.body??(i instanceof Request?await i.clone().text():''));if(/eth_estimateGas|eth_fillTransaction/.test(b)&&Date.now()-at<1000){window.__behind++;const q=JSON.parse(b),all=[q].flat(),no=x=>/^eth_(estimateGas|fillTransaction)$/.test(x.method),e=x=>({jsonrpc:'2.0',id:x.id,error:{code:3,message:'execution reverted'}}),rest=all.filter(x=>!no(x)),got=rest.length?await f(i instanceof Request?i.url:i,{...o,method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(rest)}).then(r=>r.json()):[],out=all.map(x=>no(x)?e(x):got.find(g=>g.id===x.id));return new Response(JSON.stringify(Array.isArray(q)?out:out[0]),{headers:{'content-type':'application/json'}})}const a=await f(i,o);if(/eth_sendRawTransaction/.test(b))at=Date.now();return a}}");
  for (const n of [0, 1, 2]) await check(`${STEPS[n]}, with a node that is late`, step(t, n));
  await check(`the node was late ${await run("window.__behind")} times`, (await run("window.__behind")) > 5);
  // A real failure is still shown, and stays on the screen when the page reads the chain again.
  await run("Model.leave()"); await t.cdp("Page.reload"); await t.sleep(500); await until("window.Model?.loaded", 60); await t.sleep(1000);
  await run("Model.story.ask=()=>Promise.reject(new Error('The network is down.'))");
  await press(STEPS[0]);
  await until(`/network is down/.test(${said})`, 10);
  await run("Model.onchange()");
  await check("a failure stays on the screen", run(`/network is down/.test(${said})`));
}

/** The contract sells a loan only to a lender with the same due date, to the second. Two offers of the same day must agree. */
async function dates(t) {
  const { check, run } = t;
  await fund(t);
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
  await fund(t);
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

/** Zama can take the dollar token out of its list. New money stops, and what is lent can still come back. */
async function withdrawn(t) {
  const { check, run, until } = t, list = "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43";
  await ask("anvil_setCode", [list, "0x60206000f3"]); // answers false
  await fund(t);
  const tried = async (code) => run(`(${code}).then(()=>'went through',e=>Model.error(e))`);
  await check("no offer is sent", /withdrawn this dollar token/.test(await tried("Model.propose({to:'0x1111111111111111111111111111111111111111',rank:1,days:60,rate:2},()=>{})")));
  await check("no tender is opened", /withdrawn this dollar token/.test(await tried("Model.openTender({amount:10,rate:5,days:60,minutes:60,invite:[]},()=>{})")));
  await check("collateral still moves", until("Model.deposit(0,10,()=>{}).then(r=>r===1)", 30));
  await ask("anvil_setCode", [list, "0x"]);
}

const only = process.env.ONLY, parts = { withdrawn, story, rate, poor, lost, vote, large, slow, behind, late, dates, access };
for (const [name, work] of Object.entries(parts)) if (!only || name === only) await page(0, work, "#play", name === "behind" ? BEHIND : "");
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

/**
 * The accounts that sign without sending, in a real browser on a local node: a wallet that only signs, and a passkey that the
 * chain checks itself. Each one plays a whole blind tender on the Borrow and Lend pages: it asks as the fund, answers as a lender,
 * and reads what it lent.
 *
 *   npm run test:accounts -- http://localhost:8123      on a node freshly loaded, with P-256 (anvil --hardfork osaka). ONLY=wallet, ONLY=passkey or ONLY=spare runs one part. SHOTS=folder keeps pictures.
 */
import { writeFileSync } from "node:fs";
import { DIRECT, ask, circulate, failed, page, rpc } from "./browser.mjs";

if (!rpc) throw new Error("This test signs with the accounts of a local node.");
/** A browser wallet that keeps its keys in the local node. It answers questions and signs. Anything that sends is written down and refused. */
const address = (await ask("eth_accounts"))[Number(process.env.WALLET ?? 7)];
const WALLET = `window.__asked=[];window.ethereum={request:async({method,params})=>{window.__asked.push(method);if(method==='eth_requestAccounts'||method==='eth_accounts')return ['${address}'];if(method==='eth_chainId')return '0x7a69';if(method!=='eth_signTypedData_v4')throw Object.assign(new Error('this wallet only signs'),{code:4200});
  const r=await fetch('${rpc}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:[params[0],JSON.parse(params[1])]})}).then(r=>r.json());if(r.error)throw new Error(r.error.message);return r.result}};`;

const text = (id) => `document.querySelector('#${id}').innerText`;
/** The fund asks for $30K at 5% at most, the visitor offers $20K at 3%. The two lenders of the page offer $15K each, one below and one above. */
async function tender(t, name) {
  const { run, until, check, press, cdp, sleep } = t;
  const shot = async (what) => { if (!process.env.SHOTS) return; for (const [w, h] of [[1280, 900], [390, 844]]) { await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(700); writeFileSync(`${process.env.SHOTS}/${name}-${what}-${w}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); } await cdp("Emulation.clearDeviceMetricsOverride"); };
  const fill = (values) => run(`{for(const [k,v] of Object.entries(${JSON.stringify(values)})){const e=document.getElementById(k);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}}`);
  const said = "[...document.querySelectorAll('main .tk .say')].map(e=>e.innerText).join(' ')";
  await run("Model.play('fund')");
  await run("document.querySelector('#seat [data-r=fund]').click();location.hash='borrow'");
  await until("Model.loaded&&Model.account()===Model.ME.fund", 20);
  for (const [what, code] of [["opens its vault", "Model.open(true,()=>{})"], ["pledges $100K", "Model.deposit(0,100,()=>{})"]]) { const out = await run(`(${code}).catch(e=>Model.error(e))`); await check(`the fund ${what}: ${out}`, out === 1); }
  await press("Ask my lenders in secret");
  await until("document.getElementById('na')", 10);
  await shot("ask");
  await fill({ na: 30, nr: 5 });
  await press("Ask for 30K");
  await check(`the fund asks from Borrow: ${await run(said)}`, until("Model.db.tenders.some(t=>t.state==='open'&&t.v===Model.own)", 90));
  await until("/are asked/.test(document.querySelector('#borrow').innerText)", 60);
  await check("the fund reads what it asked, and no offer", run("(()=>{const t=Model.db.tenders.find(t=>t.v===Model.own);return t.asked===30&&t.rate===5&&t.offers===2&&!t.mine})()"));
  // A node that prices the second offer in the block of the first one says too little: 10% more is then not enough.
  const vault = (await run("Model.own")).toLowerCase(), last = Number(await ask("eth_blockNumber")), offers = [];
  for (let n = last; n > last - 30 && n > 0 && offers.length < 2; n--) for (const t of (await ask("eth_getBlockByNumber", [`0x${n.toString(16)}`, true])).transactions) if (t.to === vault && t.input.startsWith("0x20cfcc0f")) offers.push(Number(t.gas) / Number((await ask("eth_getTransactionReceipt", [t.hash])).gasUsed));
  await check(`the offers of the page keep a margin of gas: ${offers.map((x) => x.toFixed(2))}`, offers.length === 2 && offers.every((x) => x > 1.15));
  await shot("asked");
  await run("document.querySelector('#seat [data-r=lender]').click();location.hash='lend'");
  await check("the lender sees the tender on Lend", until(`Model.account()===Model.ME.lender&&/Funds asking for money/.test(${text("lend")})&&document.getElementById('tr')`, 60));
  await check("without the sum or the highest rate", run("(()=>{const t=Model.db.tenders.find(t=>t.admitted);return t.asked===null&&t.rate===null})()"));
  await shot("offer");
  await fill({ ta: 20, tr: 3 });
  await press("Offer 20K at 3%");
  if (!(await check("the offer goes in", until("Model.db.tenders.some(t=>t.mine)", 90)))) return void console.log(`     ${await run(said)}`);
  // Everyone has answered: the choice can start at once. The program of the demo does it, or anyone.
  await check("then the choice is being made", until("Model.db.tenders.some(t=>t.admitted&&t.state==='count')||Model.db.loans.some(l=>l.who===Model.ME.lender)", 30));
  await shot("count");
  await run("document.activeElement.blur();location.hash='activity'"); await sleep(400); await run("location.hash='lend'");
  if (await until("document.querySelector('#lend .tk .btn')?.textContent==='Finish the choice'", 15)) await press("Finish the choice");
  await check("the lender reads what it lent: the $15K left by the lower rate, with 3%", until("Model.db.loans.some(l=>l.who===Model.ME.lender&&Math.abs(l.claim-15.45)<.01)", 120));
  if (name === "wallet") await guardian(t, shot);
  await check("and nothing failed", run("!/could not be decrypted/.test(document.querySelector('main').innerText)"));
}
/** The lender gives a guardian its two keys, then takes them back. The chain is asked, not the page. */
async function guardian({ run, until, check, press }, shot) {
  const keys = ["0x" + "a1".repeat(20), "0x" + "b2".repeat(20)], lent = "Model.db.loans.find(l=>l.who===Model.ME.lender)";
  await run("location.hash='positions'");
  await until("document.querySelector('#positions .tk [data-w=Guard]')", 20);
  await run("document.querySelector('#positions .tk [data-w=Guard]').click()");
  await until("document.getElementById('gg')", 20);
  await shot?.("guard");
  await run(`{const f=(i,v)=>{const e=document.getElementById(i);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))};f('gr','${keys[0]}');f('gg','${keys[1]}')}`);
  await press("Protect this loan for 30 days");
  await check("the guardian gets its two keys", until(`/yes, three things only/.test(${text("positions")})`, 60));
  await check("and the chain agrees", run(`Model.guardian(${lent}.v).then(g=>!!g&&g.acts&&g.until>Date.now()+29*864e5)`));
  await press("Stop the guardian");
  await check("then loses them at once", until("document.getElementById('gg')", 60));
}
/** Opens the account dialog, and presses one of its buttons. */
const dialog = async ({ run, until }, ...picks) => { await run("document.querySelector('#acc').click()"); for (const p of picks) { await until(`document.querySelector('#in ${p}')`, 5); await run(`document.querySelector('#in ${p}').click()`); } };
const says = (words) => `/${words}/.test(document.querySelector('#in').innerText)`;

async function wallet(t) {
  const { run, until, check } = t;
  await dialog(t, "[data-a=wallet]");
  if (!(await check("a wallet that only signs opens two accounts", until("Model.method()==='signs'&&Model.ME.fund!==Model.ME.lender&&!document.querySelector('#in').open", 30)))) return;
  await tender(t, "wallet");
  const asked = await run("window.__asked.join()");
  await check(`the wallet never sent anything: ${[...new Set(asked.split(","))]}`, !/send/i.test(asked) && /signTypedData/.test(asked));
  console.log(`     signatures asked: ${asked.split("eth_signTypedData_v4").length - 1}`);
  await dialog(t);
  await check("the dialog says how it works", run(says("Your wallet only signs, and the page sends")));
}

async function passkey(t) {
  const { run, until, check } = t;
  await dialog(t, "[data-a=new]");
  if (!(await check("a passkey opens two accounts that the chain checks", until("Model.method()==='passkey'&&!document.querySelector('#in').open", 30)))) return;
  await tender(t, "passkey");
}

/** Two passkeys open the same accounts. */
async function spare(t) {
  const { run, until, check } = t;
  await dialog(t, "[data-a=new]");
  await until("Model.method()==='passkey'", 30);
  const me = await run("JSON.stringify(Model.ME)");
  await dialog(t, "[data-a=second]");
  if (!(await check("a second passkey is added", until(says("Second passkey added"), 90)))) return void console.log(`     ${await run("document.querySelector('#in .err').innerText")}`);
  await run("document.querySelector('#in .x').click();Model.leave()");
  await dialog(t, "[data-a=old]");
  await check("a sign-in finds the same accounts", until(`Model.method()==='passkey'&&JSON.stringify(Model.ME)===${JSON.stringify(me)}`, 30));
}
const only = process.env.ONLY, parts = { wallet: [wallet, WALLET], passkey: [passkey, ""], spare: [spare, ""] };
await circulate();
await Promise.all(Object.entries(parts).filter(([name]) => !only || name === only).map(([, [work, first]]) => page(0, work, "#lend", DIRECT + first)));
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

/**
 * A visitor with post-quantum accounts, in a real browser: opens them, pledges, lends, is refused a second loan, reads its
 * own amounts, and finds everything again after a reload. The site must be served at the address given, on a local node
 * where `npm run accounts` was run, or on chain 97 (this uses the test gas of visitors).
 *
 *   ONLY=rescue npm run test:quantum -- https://filigrane-nu.vercel.app file.json     a real recovery and a real cancellation, with their transactions
 *   npm run test:quantum -- http://localhost:8123       ONLY=phone, ONLY=wide, ONLY=passkey or ONLY=rescue runs one part. SHOTS=folder keeps pictures.
 */
import { writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbi } from "viem";
import { DIRECT, ask, base, circulate, failed, page, pass as elapse, rpc } from "./browser.mjs";

const chain = createPublicClient({ transport: http(rpc ?? "https://bsc-testnet-rpc.publicnode.com") });
const EVENTS = parseAbi(["event RecoveryKeySet(bytes32 recoveryKey)", "event RecoveryStarted(bytes32 indexed newKeyHash, uint256 readyAt)", "event RecoveryCancelled(bytes32 indexed newKeyHash)", "event KeyReplaced(bytes32 indexed oldKeyHash, bytes32 indexed newKeyHash)"]);

const text = "document.querySelector('main').innerText";
const work = (width, height) => async ({ run, until, check, cdp, sleep }) => {
  await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  await sleep(300);
  const shot = async (name) => process.env.SHOTS && writeFileSync(`${process.env.SHOTS}/${width}-${name}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
  const fits = () => run("(()=>{const d=document.querySelector('#in');return d.scrollHeight<=d.clientHeight+1&&d.scrollWidth<=d.clientWidth&&document.documentElement.scrollWidth<=innerWidth})()");
  const click = (what) => run(`document.querySelector('#in ${what}').click()`);
  const step = async (name, code, wanted = 1) => { const from = Date.now(), out = await run(`(${code}).catch(e=>'ERROR '+Model.error(e)+' | '+e.message)`); return check(`${name}, ${((Date.now() - from) / 1000).toFixed(1)} s${out === wanted ? "" : `: ${out}`}`, out === wanted); };
  const loaded = () => run("performance.getEntriesByType('resource').filter(r=>/postquantum/.test(r.name)).length");

  await run("location.hash='borrow'");
  await sleep(900);
  await run("document.querySelector('#acc').click()");
  await check("the dialog fits on the screen", fits());
  await sleep(700); // the dialog has finished opening
  await shot("dialog");
  await check("the library is not loaded before the choice", (await loaded()) === 0);
  await click("[data-kind=pq]");
  await check("one sentence says what changes", run("/made to resist quantum computers/.test(document.querySelector('#in').innerText)"));
  await check("the second dialog fits too", fits());
  await shot("choice");
  await click("[data-a=guest]");
  if (!(await check("a post-quantum account opens", until("Model.isPostQuantum()&&Model.account()&&!document.querySelector('#in').open", 60)))) return;
  const before = await run("JSON.stringify(Model.ME)"), { lender, fund } = JSON.parse(before);
  await check(`two different accounts, fund ${fund}, lender ${lender}`, lender !== fund);
  await run("Model.play('fund')");
  await until("Model.loaded&&Model.account()===Model.ME.fund", 20);
  await step("the fund opens its vault", "Model.open(true,()=>{})");
  await step("it pledges $100K", "Model.deposit(0,100,()=>{})");
  const offer = "Model.propose({to:Model.ME.lender,rank:1,days:60,rate:2},()=>{})", take = (k) => `(async()=>{const o=Model.db.offers.find(o=>o.to===Model.ME.lender);return Model.lend(o.id,${k},()=>{})})()`;
  await step("it sends an offer to its lender", offer);
  await run("Model.play('lender')");
  await check("the lender sees the offer", until("Model.db.offers.some(o=>o.to===Model.ME.lender&&o.rate===2)", 60));
  // Its test dollars and its permission leave at the same time, from the same carrier. On a real network neither is in a block when the other one is numbered.
  if (rpc) {
    await run("{const f=window.fetch;window.fetch=async(u,i)=>{if(/eth_sendRaw/.test(i?.body??''))await new Promise(r=>setTimeout(r,2500));return f(u,i)};window.fast=()=>{window.fetch=f}}");
    await ask("evm_setAutomine", [false]);
    await ask("evm_setIntervalMining", [3]);
  }
  await step("the lender lends $50K", take(50));
  if (rpc) { await run("fast()"); await ask("evm_setIntervalMining", [0]); await ask("evm_setAutomine", [true]); }
  await run("Model.play('fund')");
  await until("Model.account()===Model.ME.fund", 5);
  await step("the fund sends a second offer", offer);
  await run("Model.play('lender')");
  await until("Model.db.offers.some(o=>o.to===Model.ME.lender&&o.rate===2)", 60);
  await step("$60K more is refused, and only the lender and the fund know", take(60), 2);
  await run("location.hash='positions'");
  const mine = "Model.db.loans.some(l=>l.who===Model.ME.lender&&Math.abs(l.claim-51)<.01)";
  await check("the lender reads its loan with its interest", until(mine, 60));
  await sleep(1500);
  await shot("positions");
  // The lender lets the other account read, which only signs too: refused before, open after, and it can still not act.
  const look = "Model.viewAs(Model.ME.lender).then(()=>1,e=>e.message)";
  const owner = await run("Model.ME.lender");
  await run("Model.play('fund')");
  await until("Model.account()===Model.ME.fund", 5);
  await check("without the access, the other account reads nothing", /did not give you access/.test(await run(look)));
  await run("Model.play('lender')");
  await until("Model.account()===Model.ME.lender", 5);
  await step("the lender gives its right to read for two hours", "Model.shareAccess(Model.ME.fund,Date.now()+72e5,()=>{}).then(()=>1)");
  await run("Model.play('fund')");
  await until("Model.account()===Model.ME.fund", 5);
  await check("a post-quantum account opens what another one shares with it", (await run(look)) === 1);
  await check("and reads its loan with its interest", until(`Model.viewing()?.address===${JSON.stringify(owner)}&&Model.db.loans.some(l=>Math.abs(l.claim-51)<.01)`, 60));
  await shot("shared");
  const acted = await run("Model.shareAccess('0x1111111111111111111111111111111111111111',Date.now()+72e5,()=>{}).then(()=>'acted',e=>e.message)");
  await check(`but cannot act for it: ${acted}`, /only looking/.test(acted));
  await run("Model.viewAs(null)");
  await run("Model.play('lender')");
  await until("Model.account()===Model.ME.lender", 5);
  await step("the lender ends the access", "Model.endAccess(Model.ME.fund,()=>{}).then(()=>1)");
  await run("Model.play('fund')");
  await until("Model.account()===Model.ME.fund", 5);
  await check("and the other account reads nothing again", /did not give you access/.test(await run(look)));
  await run("Model.play('lender')");
  await until("Model.account()===Model.ME.lender", 5);
  await run("location.reload()");
  await sleep(1500);
  await check("after a reload, the same accounts come back", until(`window.Model?.isPostQuantum?.()&&JSON.stringify(Model.ME)===${JSON.stringify(before)}`, 90));
  await run("document.querySelector('#acc').click()");
  await check("the dialog names them", until("/post-quantum accounts/.test(document.querySelector('#in').innerText)", 5));
  await shot("account");
  await click(".x");
  await run("Model.play('lender')");
  await check("and the lender reads its loan again", until(mine, 60));
  await check("nothing failed", run(`!/could not be decrypted/.test(${text})`));
  await run("Model.leave()");
  await check("signing out forgets them", run("!sessionStorage.getItem('filigrane.guest')&&!sessionStorage.getItem('filigrane.guest.post-quantum')"));
};
/** The same passkey gives the same two accounts back, and they are not the ordinary ones. */
async function passkey({ run, until, check }) {
  const enter = async (kind, which) => {
    await run("document.querySelector('#acc').click()");
    if (kind) await run("document.querySelector('#in [data-kind=pq]').click()");
    await run(`document.querySelector('#in [data-a=${which}]').click()`);
    await check(`a passkey opens ${kind ? "post-quantum" : "ordinary"} accounts`, until(`Model.kind()==='passkey'&&!Model.guest()&&Model.isPostQuantum()===${kind}&&!document.querySelector('#in').open`, 30));
    const me = await run("JSON.stringify(Model.ME)");
    await run("Model.leave()");
    return me;
  };
  const first = await enter(true, "new"), again = await enter(true, "old"), ordinary = await enter(false, "old");
  await check("the same ones the next time", first === again);
  await check("and not the ordinary ones", !Object.values(JSON.parse(ordinary)).some((a) => first.includes(a)));
}
/** The key is lost: new accounts ask for the old ones with the recovery file, wait, and get them back. Then a thief who has the file is stopped. */
const rescue = (width, height) => async ({ run, until, check, cdp, sleep }) => {
  // On BSC testnet a transaction takes longer, and the five minutes go by for real.
  const LONG = rpc ? 60 : 240, pass = rpc ? elapse : (s) => sleep(s * 1000 + 15_000), from = rpc ? 0n : await chain.getBlockNumber();
  await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  const shot = async (name) => process.env.SHOTS && (await sleep(500), writeFileSync(`${process.env.SHOTS}/${width}-${name}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")));
  const fits = () => run("(()=>{const d=document.querySelector('#in');return d.scrollWidth<=d.clientWidth&&document.documentElement.scrollWidth<=innerWidth})()");
  const click = (what) => run(`document.querySelector('#in ${what}').click()`), window_ = "document.querySelector('#in').innerText", error = "document.querySelector('#in>.err').innerText";
  const shown = (what, seconds = LONG) => until(`/${what}/.test(${window_})`, seconds);
  const account = () => run("document.querySelector('#in').open||document.querySelector('#acc').click()");
  const fresh = async () => { await account(); await click("[data-kind=pq]"); await click("[data-a=guest]"); await until("Model.isPostQuantum()&&Model.account()&&!document.querySelector('#in').open", LONG); return run("JSON.stringify(Model.ME)"); };
  const give = (text) => run(`{const i=document.querySelector('#in input[type=file]'),d=new DataTransfer();d.items.add(new File([${JSON.stringify(text)}],'key.json'));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))}`);
  await run("location.hash='borrow'");
  await sleep(700);
  await run("{const make=URL.createObjectURL;URL.createObjectURL=b=>{b.text().then(t=>window.file=t);return make.call(URL,b)}}");
  const lost = await fresh();
  await run("Model.play('fund')");
  await check("a fund has a vault with $100K", (await run("Model.open(true,()=>{}).then(()=>Model.deposit(0,100,()=>{}))")) === 1);
  await account();
  await check("the window offers a recovery key", shown("Save a recovery key"));
  await check("and fits", fits());
  await shot("recovery-offer");
  await click("[data-a=save]");
  await check("the chain takes it, for both accounts", shown("Make another recovery key"));
  const file = await run("file"), kept = await run("sessionStorage.getItem('filigrane.guest')");
  await check("the file has a secret and two accounts", JSON.parse(file).accounts.length === 2 && JSON.parse(lost).fund === JSON.parse(file).accounts[1]);
  await check("the page kept no copy of the secret", run(`![localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(${JSON.stringify(JSON.parse(file).secret)}))`));
  await give(file);
  await check("a file of the accounts in use changes nothing", until(`/for the accounts in use/.test(${error})`, 20));
  await click("[data-a=leave]");
  const after = await fresh();
  await check("the new accounts are others", after !== lost);
  await run("Model.play('fund')");
  await check("and one is used before the recovery", (await run("Model.open(true,()=>{})")) === 1);
  await account();
  await shown("Recover lost accounts");
  await give("{}");
  await check("another file is refused", until(`/not a recovery file/.test(${error})`, 20));
  await give(file);
  await check("the new key waits for its turn", shown("takes over on"));
  await shot("recovery-waits");
  await click("[data-a=finish]");
  await sleep(1500);
  await check("finishing too early changes nothing", run("JSON.stringify(Model.ME)").then((me) => me === after));
  await pass(310);
  await until("!document.querySelector('#in [data-a=finish]').disabled", 20);
  await click("[data-a=finish]");
  await check("then the lost accounts are back", until(`JSON.stringify(Model.ME)===${JSON.stringify(lost)}`, LONG));
  await run("Model.play('fund')");
  const reads = "Model.account()===Model.ME.fund&&Model.own&&Model.books(Model.own)?.rows[0].held>99";
  await check("and the new key reads what they hold", until(reads, LONG));
  await check("and acts for them", (await run("Model.deposit(0,10,()=>{})")) === 1);
  const now = await run("sessionStorage.getItem('filigrane.guest')");
  await run("location.reload()");
  await sleep(1500);
  await check("after a reload too", until(`window.Model?.isPostQuantum?.()&&JSON.stringify(Model.ME)===${JSON.stringify(lost)}`, 90));
  // A stranger names the address that the new key had before. Then a browser that remembers nothing signs in.
  if (rpc) await ask("eth_sendTransaction", [{ from: (await ask("eth_accounts"))[9], to: (await run("fetch('deployment.json').then(r=>r.json())")).accounts.factory, data: "0xc53d8124" + JSON.parse(after).fund.slice(2).toLowerCase().padStart(64, "0"), gas: "0x7a120" }]);
  await sleep(1000);
  await run("localStorage.clear();location.reload()");
  await sleep(1500);
  await check("and whatever a stranger asks of the factory", until(`window.Model?.isPostQuantum?.()&&JSON.stringify(Model.ME)===${JSON.stringify(lost)}`, 90));
  // A thief who found the file asks for the accounts. Their owner opens the window.
  await run("Model.leave()");
  await fresh();
  await account();
  await shown("Recover lost accounts");
  await give(file);
  await check("whoever has the file can ask", shown("takes over on"));
  await run(`sessionStorage.setItem('filigrane.guest',${JSON.stringify(now)});localStorage.removeItem('filigrane.recovering');location.reload()`);
  await sleep(1500);
  await until(`window.Model?.isPostQuantum?.()&&JSON.stringify(Model.ME)===${JSON.stringify(lost)}`, 90);
  await account();
  await check("their owner is told", shown("Another key was asked"));
  await check("and the warning fits", fits());
  await shot("recovery-threat");
  await click("[data-a=keep]");
  await check("and cancels it", shown("Make another recovery key"));
  await pass(310);
  await run("Model.play('fund')");
  await check("the accounts stay with their owner", (await run("Model.deposit(0,10,()=>{})")) === 1);
  await run(`sessionStorage.setItem('filigrane.guest',${JSON.stringify(kept)});localStorage.clear();location.reload()`);
  await sleep(1500);
  await until("window.Model?.isPostQuantum?.()&&Model.account()", LONG);
  await check("and the lost key opens nothing any more", run("Model.play('fund'),Model.deposit(0,10,()=>{}).then(()=>'acted',e=>'refused')").then((x) => x === "refused"));
  if (!rpc && process.argv[3]) { // what the chain keeps of it
    const accounts = JSON.parse(file).accounts, transactions = [];
    for (const account of accounts) for (const l of await chain.getLogs({ address: account, events: EVENTS, fromBlock: from })) transactions.push({ account, event: l.eventName, transaction: l.transactionHash, block: Number(l.blockNumber) });
    writeFileSync(process.argv[3], `${JSON.stringify({ date: new Date().toISOString(), site: base, chainId: 97, accounts, transactions }, null, 2)}\n`);
    await check("the chain keeps a recovery and a cancelled one", ["KeyReplaced", "RecoveryCancelled"].every((e) => transactions.some((t) => t.event === e)));
  }
};
const only = process.env.ONLY, sizes = { phone: [390, 780], wide: [1280, 800] };
if (rpc) await circulate();
if (!only || only === "passkey") await page(0, passkey, "#lend", DIRECT);
if (only === "rescue" || (rpc && !only)) for (const size of Object.values(rpc ? sizes : { wide: sizes.wide })) await page(0, rescue(...size), "#home");
await Promise.all(Object.entries(sizes).filter(([name]) => !only || name === only).map(([, [w, h]]) => page(0, work(w, h), "#home")));
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

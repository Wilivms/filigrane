/**
 * One blind tender, three lenders in three browsers, three kinds of account: a passkey that the chain checks, a post-quantum
 * account, and a wallet that only signs. The fund is the other seat of the passkey. Everyone reads its own loan at the end.
 * Through Nym, the passkey and the wallet start as a new visitor does, in a new browser without it: a real mouse opens the
 * account, the page reloads by itself, the window comes back, and the offer is typed and pressed on the Lend page.
 *
 *   npm run test:tender -- http://localhost:8123                          on a local node
 *   npm run test:tender -- https://filigrane-nu.vercel.app nym <file>     on BSC testnet, through Nym. Writes the transactions to a file. SHOTS=folder keeps pictures
 */
import { writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbiItem } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { DIRECT, base, failed, page, rpc, sleep } from "./browser.mjs";

const nym = process.argv[3] === "nym", file = process.argv[4], chainId = rpc ? 31337 : 97;
/** A wallet that signs and refuses everything else. Its key stays in this program: the page leaves its question, and gets the answer. */
const owner = privateKeyToAccount(generatePrivateKey());
const WALLET = `window.__todo=[];window.ethereum={request:({method,params})=>new Promise((yes,no)=>{if(method==='eth_requestAccounts'||method==='eth_accounts')return yes(['${owner.address}']);if(method==='eth_chainId')return yes('0x${chainId.toString(16)}');if(method!=='eth_signTypedData_v4')return no(Object.assign(new Error('this wallet only signs'),{code:4200}));window.__todo.push({ask:params[1],yes})})};`;
async function signs(run, over) {
  for (; !over(); await sleep(250)) {
    const text = await run("window.__todo?.[0]?.ask??null").catch(() => null);
    if (!text) continue;
    const { domain, types, primaryType, message } = JSON.parse(text), { EIP712Domain: _, ...rest } = types;
    await run(`window.__todo.shift().yes('${await owner.signTypedData({ domain: { ...domain, chainId: Number(domain.chainId) }, types: rest, primaryType, message })}')`);
  }
}
const later = () => { let go; const p = new Promise((r) => (go = r)); return Object.assign(p, { go }); };
const KINDS = [
  { kind: "passkey", method: "passkey", rate: 2, first: "", picks: ["[data-a=new]"] },
  { kind: "post-quantum", method: "guest", rate: 3, first: "", picks: ["[data-kind=pq]", "[data-a=guest]"] },
  { kind: "wallet that signs", method: "signs", rate: 4, first: WALLET, picks: ["[data-a=wallet]"] },
];
const here = KINDS.map(later), asked = later(), answers = KINDS.map(later), counted = later();
const out = { date: new Date().toISOString(), site: base, route: nym ? "nym" : "direct", chainId, vault: null, lenders: [], transactions: [], hosts: {} };
let from = 0n;
const client = createPublicClient({ transport: http(rpc ?? "https://bsc-testnet-rpc.publicnode.com") });

/** A new visitor, without Nym, presses the button of a passkey or of a wallet. */
async function arrives({ run, until, check, click }, kind, pick, shot) {
  await check(`${kind}: a new visitor starts without the private connection`, until("window.Model?.loaded&&!Model.net.on&&localStorage.getItem('filigrane.private')===null", 60));
  await click("#acc"); await until("document.querySelector('#in').open", 10); await shot("window");
  await run("window.__old=1");
  await click(`#in ${pick}`);
  if (!(await check(`${kind}: the page reloads with it, and the window comes back`, until("!window.__old&&window.Model?.net?.on&&document.querySelector('#in')?.open", 60)))) return false;
  await check(`${kind}: the button waits for the tunnel`, run(`Model.net.state==='ready'||document.querySelector('#in ${pick}').disabled`));
  await shot("waiting");
  const from = Date.now();
  if (!(await check(`${kind}: the tunnel opens, the window is still there and the button works`, until(`window.Model?.net?.state==='ready'&&document.querySelector('#in').open&&!document.querySelector('#in ${pick}').disabled`, 240)))) return false;
  console.log(`     ${((Date.now() - from) / 1000).toFixed(0)} s after the window came back`);
  await shot("ready");
  return click(`#in ${pick}`);
}

await Promise.all(KINDS.map(({ kind, method, rate, first, picks }, i) => page(0, async (hand) => {
  const { run, until, check, click, cdp } = hand, visitor = nym && picks.length === 1;
  const shot = async (what) => { if (!process.env.SHOTS || !visitor) return; for (const [w, h] of [[1280, 900], [390, 844]]) { await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(700); writeFileSync(`${process.env.SHOTS}/visitor-${method}-${what}-${w}.png`, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64")); } await cdp("Emulation.clearDeviceMetricsOverride"); await sleep(300); };
  let over = false;
  const wallet = first ? signs(run, () => over) : null, S = "()=>{}";
  const act = async (what, code) => {
    const at = Date.now(), r = await run(`(async()=>{for(let i=0;;i++)try{return await (${code})}catch(e){if(i===2)return 'ERROR '+Model.error(e)+' | '+e.message;await new Promise(r=>setTimeout(r,4000))}})()`);
    return check(`${kind}: ${what}, ${((Date.now() - at) / 1000).toFixed(1)} s${/ERROR/.test(r) ? `: ${r}` : ""}`, !/ERROR/.test(r));
  };
  try {
    if (visitor) { if (!(await arrives(hand, kind, picks[0], shot))) return; }
    else if (!(await check(`${kind}: the page is ready${nym ? ", with the private connection on" : ""}`, until(`window.Model?.loaded&&!Model.partial${nym ? "&&Model.net.state==='ready'" : ""}`, 240)))) return;
    if (!visitor) await run("document.querySelector('#acc').click()");
    if (!visitor) for (const p of picks) { await until(`document.querySelector('#in ${p}')`, 10); await run(`document.querySelector('#in ${p}').click()`); }
    if (!(await check(`${kind}: the account opens`, until(`Model.method()==='${method}'&&Model.ME.lender&&!document.querySelector('#in').open${kind === "post-quantum" ? "&&Model.isPostQuantum()" : ""}`, 90)))) return;
    if (visitor) await until("Model.loaded&&!Model.partial", 180);
    const me = await run("Model.ME.lender");
    here[i].go(me);
    if (i === 0) {
      from = await client.getBlockNumber();
      await run("Model.play('fund')");
      await until("Model.account()===Model.ME.fund", 20);
      await act("as the fund, opens a vault", `Model.open(true,${S})`);
      await act("pledges $100K", `Model.deposit(0,100,${S})`);
      const invite = (await Promise.all(here)).filter(Boolean);
      await act("asks the three lenders for $30K at 5% at most", `Model.openTender({amount:30,rate:5,days:60,minutes:30,invite:${JSON.stringify(invite)},alone:true},${S})`);
      out.vault = await run("Model.own");
      asked.go();
    }
    await asked;
    const mine = "Model.db.tenders.find(t=>t.admitted&&t.state==='open')";
    await run("Model.play('lender')");
    await until("Model.account()===Model.ME.lender", 20);
    for (let k = 0; k < 60 && !(await run(`!!${mine}`)); k++) { await run("Model.refresh().then(()=>0,()=>0)"); await sleep(1_000); }
    if (visitor) {
      await click("#seat [data-r=lender]");
      await run("location.hash='activity'"); await sleep(400); await run("location.hash='lend'"); // the page is drawn again with the tender
      await check(`${kind}: the tender is on the Lend page`, until("document.getElementById('ta')&&document.getElementById('tr')", 90));
      await run(`for(const [k,v] of [['ta',10],['tr',${rate}]]){const e=document.getElementById(k);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}`);
      await shot("offer");
      await click("main button", `Offer 10K at ${rate}%`, 30);
      const at = Date.now();
      if (!(await check(`${kind}: the offer goes in`, until("Model.db.tenders.some(t=>t.mine)", 300)))) console.log(`     ${await run("[...document.querySelectorAll('main .tk .say')].map(e=>e.innerText).join(' ')")}`);
      console.log(`     ${((Date.now() - at) / 1000).toFixed(0)} s after the press`);
    } else await act(`offers $10K at ${rate}%`, `Model.offer(${mine},10,${rate},0,${S})`);
    answers[i].go();
    if (i === 0) { await Promise.all(answers); await act("the choice is made", `Model.countTender('${out.vault}',${S})`); counted.go(); }
    await counted;
    const due = 10 * (1 + rate / 100), loan = "Model.db.loans.find(l=>l.who===Model.ME.lender)";
    for (let k = 0; k < 40 && !(await run(`${loan}?.claim>0`)); k++) { await run("Model.refresh().then(()=>0,()=>0)"); await sleep(3_000); }
    const claim = await run(`${loan}?.claim??null`);
    await check(`${kind}: reads its loan and its interest, $${claim}K`, Math.abs(claim - due) < 0.01);
    await shot("lent");
    out.lenders.push({ kind, account: me, rate, reads: claim });
    const flows = JSON.parse(await run("JSON.stringify([...Model.net.flows.values()].map(f=>[f.host,f.route,f.count]))"));
    out.hosts[kind] = Object.fromEntries(flows.map(([h, r, n]) => [`${h} (${r})`, n]));
    if (nym) await check(`${kind}: no request left directly`, !flows.some(([, r]) => r === "direct"));
  } finally { over = true; await wallet; for (const p of [here[i], answers[i], ...(i ? [] : [asked, counted])]) p.go(); }
}, "#lend", (nym && picks.length > 1 ? "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}" : nym ? "" : DIRECT) + first, false)));

if (file && out.vault) {
  // The transactions as the chain has them, not as the page says. Each kind of account announces the orders that it carried out.
  const seen = new Set((await client.getLogs({ address: out.vault, fromBlock: from })).map((l) => l.transactionHash));
  const event = parseAbiItem("event Executed(uint256 indexed nonce, address indexed target, bytes32 order)");
  for (const l of out.lenders) l.transactions = (await client.getLogs({ address: l.account, event, fromBlock: from })).filter((x) => seen.has(x.transactionHash)).map((x) => x.transactionHash);
  out.transactions = [...seen];
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
}
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

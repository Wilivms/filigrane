/**
 * Zama's real service, in trouble while the visitor acts: it refuses to take an encrypted amount, loses the connection, answers
 * twenty seconds late. Nothing may be sent onchain without its proof, the page says what happened, and the next try works.
 * On BSC testnet, with the test gas of visitors: node test/zama.mjs <the site, or a build of it>
 */
import { DIRECT, failed, page, rpc, sleep } from "./browser.mjs";

if (rpc) throw new Error("Run it on a site built for BSC testnet: a local node has no service of Zama.");
const TROUBLE = `{const f=window.fetch.bind(window);window.__trouble='';window.__sent=0;window.__asked=0;window.fetch=async(i,o)=>{const r=new Request(i,o),u=new URL(r.url),b=r.method==='POST'?await r.clone().text():'';
  if(/eth_sendRawTransaction/.test(b))window.__sent++;
  if(/zama/.test(u.host)&&/input-proof/.test(u.pathname)){window.__asked++;
    if(window.__trouble==='refuses')return new Response('{"status":"failed","error":{"label":"internal_server_error","message":"down"}}',{status:500,headers:{'content-type':'application/json'}});
    if(window.__trouble==='lost')throw new TypeError('Failed to fetch');
    if(window.__trouble==='tunnel')throw new Error('The private connection is not available. Nothing was sent.');
    if(window.__trouble==='slow'&&r.method==='POST')await new Promise(x=>setTimeout(x,20000))}
  return f(i,o)}}`;
await page(0, async ({ run, until, check }) => {
  await run("Model.enterGuest('fund')");
  await until("Model.ME.fund&&!Model.partial&&Model.account()===Model.ME.fund", 30);
  const act = (code) => run(`(${code}).then(String,e=>'ERROR '+Model.error(e))`);
  const opened = await act("Model.open(true,()=>{})");
  if (!(await check(`a vault opens: ${opened}`, opened === "1"))) return;
  // The collateral is minted first: after this deposit, a transaction can only be the deposit itself.
  const first = await act("Model.deposit(0,100,()=>{})");
  await check(`a first deposit: ${first}`, first === "1");
  await sleep(4000);
  for (const trouble of ["refuses", "lost"]) {
    await run(`window.__trouble='${trouble}';window.__sent=window.__asked=0`);
    const from = Date.now(), said = await act("Model.withdraw(0,10,()=>{})"), [sent, asked] = await run("[window.__sent,window.__asked]");
    await check(`the service ${trouble === "lost" ? "cannot be reached" : "refuses"}, asked ${asked} times: after ${Math.round((Date.now() - from) / 1000)} s the page says "${said}"`, /^ERROR The Zama network does not answer, so your encrypted amount was not sent/.test(said) && asked > 0);
    await check("nothing left", sent === 0);
  }
  await run("window.__trouble='tunnel'");
  const cut = await act("Model.withdraw(0,10,()=>{})");
  await check(`when the private connection fails, it is the one that is named: ${cut}`, /^ERROR The private connection is not available/.test(cut));
  await run("window.__trouble='slow'");
  const late = await act("Model.withdraw(0,10,()=>{})");
  await check(`twenty seconds late, it still works: ${late}`, late === "1");
}, "#borrow", DIRECT + TROUBLE);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

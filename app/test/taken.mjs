/**
 * With the private connection, the page says that a loan is made before it has read the chain again. The offer that was just taken
 * has to leave the page at once: pressed a second time, it can only be refused. On a local node: node test/taken.mjs http://localhost:8123
 */
process.env.LIFT = "1"; // this node is on the same computer: the mixnet cannot reach it, so the page asks it directly
const browser = await import("./browser.mjs"), { page, rpc, circulate, DIRECT } = browser; // `failed` changes: it is read at the end
if (!rpc) throw new Error("This test needs a local node.");
await circulate();
await page(0, async ({ run, until, check }) => {
  const S = "()=>{}", does = async (what, code) => { const r = await run(`(${code}).catch(e=>'ERROR '+Model.error(e))`); return check(`${what}${r === 1 ? "" : `: ${r}`}`, r === 1); };
  const as = async (seat) => { await run(`Model.play('${seat}')`); await until(`Model.account()===Model.ME.${seat}`, 20); await run("Model.refresh()"); };
  await run("Model.enterGuest('fund')"); await until("Model.account()&&Model.account()===Model.ME.fund", 20);
  await does("a fund opens a vault", `Model.open(false,${S})`); await does("pledges", `Model.deposit(0,300,${S})`);
  for (const n of [1, 2]) await does(`makes offer ${n}`, `Model.propose({to:Model.ME.lender,rank:1,days:60,rate:3},${S})`);
  await as("lender"); await run(`Model.faucet(${S})`);
  const mine = "Model.db.offers.filter(o=>o.to===Model.account())";
  await check("the lender sees two offers", until(`${mine}.length===2`, 20));
  await run("Model.net.on=true;Object.defineProperty(Model.net,'state',{configurable:true,get:()=>'ready',set(){}})");
  // Read in the same breath as the answer: what the page shows at that moment.
  const left = JSON.parse(await run(`(async()=>{const id=${mine}[0].id,out=await Model.lend(id,1,${S}),l=${mine}.map(o=>o.id);return JSON.stringify([out,l.includes(id),l.length])})()`));
  await check("the loan is made", left[0] === 1);
  await check("the offer it took is gone at once", left[1] === false);
  await check("the other one is still there", left[2] === 1);
  await does("a second loan follows without waiting", `Model.lend(${mine}[0].id,1,${S})`);
  await run("Model.refresh()"); await check("the chain agrees: no offer left", run(`${mine}.length===0`));
}, "#lend", DIRECT);
console.log(browser.failed ? `${browser.failed} FAILED` : "ALL PASSED");
process.exit(browser.failed ? 1 : 0);

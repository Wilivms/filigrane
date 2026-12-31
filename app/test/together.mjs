/**
 * Two Nym clients in one page, on BSC testnet: the tunnel that carries the requests, and the mailbox that receives the letters of
 * a guardian. The page keeps its own policy, and a passkey made for the test opens the account.
 *
 *   npm run test:together -- http://localhost:8123        after `npm run build`
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { page, sleep, base } = await import("./browser.mjs"), { demo } = await fetch(`${base}/deployment.json`).then((r) => r.json());
const FOLDER = mkdtempSync(join(tmpdir(), "filigrane-guardian-")), cwd = new URL("../../scripts", import.meta.url).pathname, env = { ...process.env, FOLDER }, tsx = join(cwd, "node_modules/.bin/tsx"), main = "src/guardian/main.ts";
let guardian = null;
try {
  await page(0, async ({ run, until, check, click }) => {
    await check("the tunnel opens", until("Model.net.state==='ready'", 110));
    await check("the vault is read through it", until("Model.loaded", 60));
    await run("document.querySelector('#acc').click()");
    await check("a passkey opens an account", (await until("document.querySelector('#in [data-a=passkey],#in [data-a=new]')", 20)) && (await run("(()=>{const b=document.querySelector('#in [data-a=new]')??document.querySelector('#in [data-a=passkey]');b.click();return true})()")) && (await until("Model.kind()==='passkey'&&!!Model.ME.lender", 90)));
    const lender = await run("Model.ME.lender");
    spawnSync(tsx, [main, "init", demo.open, lender], { cwd, env });
    const code = /^\S+@\S+#\S+$/m.exec(spawnSync(tsx, [main, "pair"], { cwd, env, encoding: "utf8" }).stdout)?.[0];
    await check("the guardian has a mailbox", !!code);
    guardian = spawn(tsx, [main], { cwd, env, stdio: "ignore" });
    const from = Date.now(), L = `Model.letters('${demo.open}')`;
    await check("the page is paired", (await run(`Model.pair('${demo.open}',${JSON.stringify(code)}).catch(e=>e.message)`)) === 1);
    await check(`a letter comes beside the tunnel, after ${await until(`Number.isFinite(${L}?.heard)`, 100).then(() => ((Date.now() - from) / 1000).toFixed(1))} s`, run(`Number.isFinite(${L}?.heard)`));
    const before = JSON.parse(await run("JSON.stringify([...Model.net.flows.values()].map(f=>[f.route,f.count,f.failed]))")).filter(([r]) => r === "nym").reduce((n, [, c]) => n + c, 0);
    await check("and the tunnel still answers", run("Model.refresh().then(()=>true,()=>false)"));
    const flows = JSON.parse(await run("JSON.stringify([...Model.net.flows.values()].map(f=>[f.host,f.route,f.count,f.failed]))"));
    await check(`${flows.filter(([, r]) => r === "nym").reduce((n, f) => n + f[2], 0) - before} new requests went through it, and none around: ${flows.map(([h, r]) => `${h} (${r})`).join(", ")}`, flows.every(([, r]) => r !== "direct"));
    if (process.env.DEBUG) console.log(await run(`JSON.stringify(${L})`));
    await sleep(100);
  }, "#positions", "localStorage.setItem('filigrane.private','1');", false);
} finally { guardian?.kill(); rmSync(FOLDER, { recursive: true, force: true }); }
const { failed } = await import("./browser.mjs"); console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);

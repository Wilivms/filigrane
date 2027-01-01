/**
 * The copy of the site in the browser. With the private connection, the page opens again although its server is gone. Without
 * it, nothing is kept. This test starts its own server: `npm run test:kept`, on any build.
 */
import { spawn } from "node:child_process";

const port = 8190 + (process.pid % 90), base = (process.argv[2] = `http://localhost:${port}`);
const server = spawn(process.execPath, [new URL("./serve.mjs", import.meta.url).pathname, String(port)], { stdio: "inherit" });
process.on("exit", () => server.kill());
for (let i = 0; i < 40 && !(await fetch(base).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 100));
const browser = await import("./browser.mjs"), { page } = browser; // `failed` changes: it is read at the end

const files = async (run) => JSON.parse(await run("(async()=>{let n=0;for(const k of await caches.keys())n+=(await (await caches.open(k)).keys()).length;return JSON.stringify([n,(await navigator.serviceWorker.getRegistrations()).length,!!navigator.serviceWorker.controller])})()"));
await page(0, async ({ run, until, check, cdp, sleep }) => {
  await sleep(4_000);
  await check("without the private connection, nothing is kept", (await files(run)).join() === "0,0,false");
  await run("localStorage.setItem('filigrane.private','1')");
  await cdp("Page.navigate", { url: `${base}/?again#activity` });
  await until("navigator.serviceWorker&&navigator.serviceWorker.controller", 60);
  const [count] = await files(run);
  await check(`with it, the whole site is kept: ${count} files`, count > 30);
  server.kill();
  await sleep(500);
  await check("the server is gone", fetch(base).then(() => false, () => true));
  await cdp("Page.navigate", { url: `${base}/?gone#activity` });
  await check("and the page opens all the same", until("location.search==='?gone'&&window.Model&&document.body.dataset.p==='activity'", 30));
  await run("localStorage.removeItem('filigrane.private');sessionStorage.setItem('filigrane.private','0')"); // what the switch does
  await cdp("Page.navigate", { url: `${base}/?off#activity` });
  await until("location.search==='?off'&&window.Model", 30);
  await sleep(4_000);
  await check("turned off, the copy is deleted", (await files(run)).slice(0, 2).join() === "0,0");
}, "#activity", "", false);
console.log(browser.failed ? `${browser.failed} FAILED` : "ALL PASSED");
process.exit(browser.failed ? 1 : 0);

/**
 * What the page says about itself to Zama's relayer. The library labels each request with its version, its adapter and the name of
 * the operation, unless it is told not to. The name and the version of the lower library (zama-sdk-*) remain: every request of
 * every visitor carries the same. Needs BSC testnet: node test/labels.mjs <the site, or a build of it>
 */
import { failed, page } from "./browser.mjs";

const LISTEN = `{const f=window.fetch.bind(window);window.__said=[];window.fetch=(i,o)=>{const r=new Request(i,o);if(/zama/.test(new URL(r.url).host))window.__said.push({url:r.url,headers:Object.fromEntries(r.headers)});return f(i,o)}}`;
await page(0, async ({ run, until, check, click }) => {
  await check("the demo shows a loan", (await click("main button", "Lender A", 30)) && until("window.__said.length>=2", 60));
  const said = await run("window.__said"), names = [...new Set(said.flatMap((s) => [...Object.keys(s.headers), ...new URL(s.url).searchParams.keys()]))].sort();
  console.log(`     ${said.length} requests to the relayer, with: ${names.join(", ") || "no header of their own"}`);
  await check("no request names its operation", !names.some((n) => /^(x-zama-sdk|zama_sdk)/.test(n)));
}, "#home", LISTEN, false);

console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

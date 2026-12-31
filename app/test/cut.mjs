/**
 * The tunnel dies while the page is open, as when a computer sleeps for an hour: the page must say so, not show old figures
 * as if all was well. Chrome goes out through a small proxy of this test, which is then closed. Needs the real Nym network.
 *
 *   node test/cut.mjs http://localhost:8123
 */
import { createServer } from "node:http";
import { connect } from "node:net";
const open = new Set();
const proxy = createServer().on("connect", (q, socket, head) => {
  if (cut) return socket.destroy();
  const i = q.url.lastIndexOf(":"), out = connect(Number(q.url.slice(i + 1)), q.url.slice(0, i), () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); out.write(head); socket.pipe(out).pipe(socket); });
  for (const s of [socket, out]) { open.add(s); s.on("error", () => {}).on("close", () => { open.delete(s); socket.destroy(); out.destroy(); }); }
});
let cut = false;
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
process.env.PROXY = `http://127.0.0.1:${proxy.address().port}`;
const { page } = await import("./browser.mjs");
await page(0, async ({ run, until, check }) => {
  if (!(await check("the page is read through Nym", until("window.Model?.loaded&&Model.net.state==='ready'", 240)))) return;
  await check("a tunnel that works is not called dead", (async () => !(await until("Model.net.state!=='ready'", 45)))());
  cut = true;
  for (const s of open) s.destroy();
  const from = Date.now();
  await check("the page says that the private connection stopped", until("Model.net.state==='failed'&&!document.getElementById('net').hidden&&/stopped/.test(document.getElementById('net').textContent)", 90));
  console.log(`     after ${Math.round((Date.now() - from) / 1000)} s: ${await run("document.getElementById('net').textContent")}`);
  await check("nothing left directly", run("![...Model.net.flows.values()].some(f=>f.route==='direct')"));
}, "#activity", "if(!sessionStorage.x){sessionStorage.x=1;localStorage.setItem('filigrane.private','1')}", false);
const bad = (await import("./browser.mjs")).failed;
console.log(bad ? `${bad} FAILED` : "ALL PASSED");
process.exit(bad ? 1 : 0);

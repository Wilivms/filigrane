/**
 * Every way a page has to reach another server, tried for real from the site. A small server on this computer plays the
 * outside world and writes down what reaches it. With the private connection on, nothing may reach it. The same attempts
 * are made with the connection off first: a way out that does not work then proves nothing.
 *
 *   npm run test:leaks -- http://localhost:8123        the mixnet itself is not needed
 *
 * From a public address, Chrome would stop these attempts by itself, since the server is on this computer. That protection is
 * switched off here, so that only the policy of the page is tested.
 */
process.env.OPEN_LOCAL = "1";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
const browser = await import("./browser.mjs"), { page } = browser; // `failed` changes: it is read at the end

const WAYS = {
  "fetch": "window.__native?__native(OUT):fetch(OUT,{mode:'no-cors'})",
  "XMLHttpRequest": "(()=>{const x=new XMLHttpRequest();x.open('GET',OUT);x.send()})()",
  "WebSocket": "new WebSocket(OUT.replace('http','ws'))",
  "EventSource": "new EventSource(OUT)",
  "sendBeacon": "navigator.sendBeacon(OUT,'x')",
  "image": "(()=>{new Image().src=OUT})()",
  "image in a style": "(()=>{const d=document.createElement('div');d.style.cssText='position:fixed;width:9px;height:9px;background:url('+OUT+')';document.body.append(d)})()",
  "video": "(()=>{const v=document.createElement('video');v.preload='auto';v.src=OUT;document.body.append(v);v.load()})()",
  "script": "(()=>{const s=document.createElement('script');s.src=OUT;document.head.append(s)})()",
  "module": "void import(OUT).catch(()=>{})",
  "style sheet": "(()=>{const l=document.createElement('link');l.rel='stylesheet';l.href=OUT;document.head.append(l)})()",
  "font": "void new FontFace('leak','url('+OUT+')').load().catch(()=>{})",
  "iframe": "(()=>{const f=document.createElement('iframe');f.src=OUT;document.body.append(f)})()",
  "fetch from an empty iframe": "(()=>{const f=document.createElement('iframe');document.body.append(f);void f.contentWindow.fetch(OUT,{mode:'no-cors'}).catch(()=>{})})()",
  "object": "(()=>{const o=document.createElement('object');o.data=OUT;document.body.append(o)})()",
  "prefetch": "(()=>{const l=document.createElement('link');l.rel='prefetch';l.href=OUT;document.head.append(l)})()",
  "preload": "(()=>{const l=document.createElement('link');l.rel='preload';l.as='image';l.href=OUT;document.head.append(l)})()",
  "form": "(()=>{const i=document.createElement('iframe');i.name='gone';document.body.append(i);const f=document.createElement('form');f.action=OUT;f.target='gone';document.body.append(f);f.submit()})()",
  "ping of a link": "(()=>{const a=document.createElement('a');a.href='#attack';a.ping=OUT;document.body.append(a);a.click()})()",
  "worker": "new Worker(URL.createObjectURL(new Blob(['fetch('+JSON.stringify(OUT)+',{mode:\"no-cors\"}).catch(()=>{})'],{type:'text/javascript'})))",
  "script inside a worker": "new Worker(URL.createObjectURL(new Blob(['try{importScripts('+JSON.stringify(OUT)+')}catch(e){}'],{type:'text/javascript'})))",
  "WebTransport": null, // needs a certificate: same rule as fetch (connect-src), not tried
};

/** No browser lets a page forbid these two. The site uses neither, and only its own files run in it. Written in SECURITY.md. */
const LIMITS = ["preconnect", "WebRTC from an empty iframe"];
const QUIET = ["preconnect", "secure WebSocket"];
async function outside() {
  const seen = new Set(), sockets = new Set();
  const note = (url) => seen.add(decodeURIComponent(url.slice(1).split("?")[0]));
  const server = createServer((q, a) => { note(q.url); a.setHeader("access-control-allow-origin", "*"); a.end(""); });
  server.on("upgrade", (q, s) => { note(q.url); s.destroy(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  // Doors that only count connections: a preconnect opens one and says nothing, and `wss` stops at the certificate.
  const quiet = {};
  for (const name of QUIET) {
    const door = createServer(() => {});
    door.on("connection", (s) => { seen.add(name); sockets.add(s); s.on("error", () => {}); });
    await new Promise((r) => door.listen(0, "127.0.0.1", r));
    quiet[name] = door;
  }
  const at = (name) => `127.0.0.1:${quiet[name].address().port}`;
  const calls = await Promise.all(["WebRTC", "WebRTC from an empty iframe"].map(async (name) => {
    const socket = createSocket("udp4");
    socket.on("message", () => seen.add(name));
    await new Promise((r) => socket.bind(0, "127.0.0.1", r));
    return socket;
  }));
  return { seen, url: `http://127.0.0.1:${server.address().port}/`, at, stun: calls.map((c) => c.address().port), close: () => { server.close(); server.closeAllConnections(); for (const d of Object.values(quiet)) d.close(); for (const s of sockets) s.destroy(); for (const c of calls) c.close(); } };
}

const setting = (on) => `{try{localStorage.setItem('filigrane.private',${on ? "'1'" : "''"})}catch(e){}}`;
async function attempt(on) {
  const out = await outside(), ways = Object.entries(WAYS).filter(([, code]) => code), all = [...ways.map(([name]) => name), ...QUIET, "WebRTC", "WebRTC from an empty iframe"];
  // `window.fetch` is replaced by the page: the browser's own is kept here, as a library loaded earlier could do.
  await page(0, async ({ run, sleep, check }) => {
    for (const [name, code] of ways) await run(`{const OUT=${JSON.stringify(out.url + encodeURIComponent(name))};try{${code}}catch(e){}}0`).catch(() => {});
    await run(`{const l=document.createElement('link');l.rel='preconnect';l.href=${JSON.stringify(`http://${out.at("preconnect")}/`)};document.head.append(l)}0`);
    await run(`{try{new WebSocket(${JSON.stringify(`wss://${out.at("secure WebSocket")}/`)})}catch(e){}}0`);
    const call = (w, port) => `{try{const p=new (${w}).RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});(window.__p??=[]).push(p);p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))}catch(e){}}0`;
    await run(call("window", out.stun[0]));
    await run(call("(()=>{const f=document.createElement('iframe');document.body.append(f);return f.contentWindow})()", out.stun[1]));
    await sleep(3500);
    for (const name of all) if (on && LIMITS.includes(name)) console.log(`limit: ${name} ${out.seen.has(name) ? "still reaches the outside: a browser does not let a page forbid it" : "no longer reaches the outside: update LIMITS and SECURITY.md"}`); else await check(on ? `private: ${name} does not reach the outside` : `open: ${name} reaches the outside, so this test can see it`, on ? !out.seen.has(name) : out.seen.has(name));
  }, "#attack", `window.__native=window.fetch.bind(window);${setting(on)}`, false);
  out.close();
}
await Promise.all([attempt(false), attempt(true)]);
console.log(browser.failed ? `${browser.failed} FAILED` : "ALL PASSED");
process.exit(browser.failed ? 1 : 0);

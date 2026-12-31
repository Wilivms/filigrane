/** The way out of Chrome for the tests that break the network: a small proxy that can refuse a server, or be cut. Import it before browser.mjs, then set PROXY. */
import { createServer } from "node:http";
import { connect } from "node:net";
export async function proxy() {
  const open = new Set(), way = { url: "", refuse: () => false, silent: false, refused: 0, cut() { way.refuse = () => true; for (const s of open) s.destroy(); }, open() { way.refuse = () => false; } };
  const server = createServer().on("connect", (q, socket, head) => {
    socket.on("error", () => {});
    if (way.refuse(q.url)) { way.refused++; return way.silent ? open.add(socket) : socket.destroy(); } // some networks say no, others say nothing
    const i = q.url.lastIndexOf(":"), out = connect(Number(q.url.slice(i + 1)), q.url.slice(0, i), () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); out.write(head); socket.pipe(out).pipe(socket); });
    for (const s of [socket, out]) { open.add(s); s.on("error", () => {}).on("close", () => { open.delete(s); socket.destroy(); out.destroy(); }); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  way.url = `http://127.0.0.1:${server.address().port}`;
  return way;
}

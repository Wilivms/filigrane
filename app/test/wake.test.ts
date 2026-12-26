/** The site wakes the server of the demo, and says so when it cannot. */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
// @ts-expect-error: a plain function of the host, without types
import handler from "../api/wake.js";

let calls: string[] = [], reply = { code: 200, body: '{"state":"awake"}' }, server: Server;
before(async () => {
  server = createServer((q, r) => { calls.push(q.url!); r.writeHead(reply.code).end(reply.body); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  process.env.KEEP_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());
async function ask(method = "POST") {
  const got = { code: 0, body: undefined as any };
  await handler({ method }, { setHeader() {}, status(code: number) { got.code = code; return this; }, json(body: unknown) { got.body = body; } });
  return got;
}

test("a visit reaches the server, and its state comes back", async () => {
  assert.deepEqual(await ask(), { code: 200, body: { state: "awake" } });
  assert.deepEqual(calls, ["/wake"]);
  reply = { code: 200, body: '{"state":"resting"}' };
  assert.deepEqual(await ask(), { code: 200, body: { state: "resting" } });
});
test("a link that is only followed wakes nobody", async () => {
  calls = [];
  assert.equal((await ask("GET")).code, 405);
  assert.deepEqual(calls, []);
});
test("a server that is down or answers something else is never shown as awake", async () => {
  for (const bad of [{ code: 503, body: '{"state":"awake"}' }, { code: 200, body: "<html>" }, { code: 200, body: '{"state":"<b>x"}' }]) {
    reply = bad;
    assert.deepEqual(await ask(), { code: 502, body: { state: "away" } });
  }
  process.env.KEEP_URL = "http://127.0.0.1:1";
  assert.equal((await ask()).body.state, "away");
});

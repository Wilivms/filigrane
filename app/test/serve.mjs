/** Serves dist/ with the real functions of api/, for the tests. `node test/serve.mjs 8123`. KEEP_URL is the address of a local `npm run keep`; a test never wakes the real demo. GAS_URL is a deployed site whose test gas is used, for a test on chain 97 before a push. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

process.env.KEEP_URL ??= "http://127.0.0.1:8080";
const dist = process.env.DIST ?? new URL("../dist", import.meta.url).pathname, api = { "/api/wake": (await import("../api/wake.js")).default };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost"), run = api[pathname];
  if (run) {
    response.status = (code) => ((response.statusCode = code), response);
    response.json = (body) => response.setHeader("content-type", "application/json").end(JSON.stringify(body));
    return run(request, response);
  }
  if (pathname === "/api/gas" && process.env.GAS_URL) {
    const body = await new Response(request).text(), answer = await fetch(`${process.env.GAS_URL}/api/gas`, { method: "POST", headers: { "content-type": "application/json" }, body });
    return response.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  }
  const file = join(dist, normalize(pathname === "/" ? "/index.html" : pathname));
  await readFile(file).then((bytes) => response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream").end(bytes), () => response.writeHead(404).end());
}).listen(Number(process.argv[2] ?? 8123), "127.0.0.1");

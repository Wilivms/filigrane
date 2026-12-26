/** Serves dist/ with the real functions of api/, for the tests. `node test/serve.mjs 8123`. KEEP_URL is the address of a local `npm run keep`. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const dist = process.env.DIST ?? new URL("../dist", import.meta.url).pathname, api = { "/api/wake": (await import("../api/wake.js")).default };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost"), run = api[pathname];
  if (run) {
    response.status = (code) => ((response.statusCode = code), response);
    response.json = (body) => response.setHeader("content-type", "application/json").end(JSON.stringify(body));
    return run(request, response);
  }
  const file = join(dist, normalize(pathname === "/" ? "/index.html" : pathname));
  await readFile(file).then((bytes) => response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream").end(bytes), () => response.writeHead(404).end());
}).listen(Number(process.argv[2] ?? 8123), "127.0.0.1");

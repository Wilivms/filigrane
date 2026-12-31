/** Serves dist/ with the real functions of api/, for the tests. `node test/serve.mjs 8123`. KEEP_URL is the address of a local `npm run keep`; a test never wakes the real demo. GAS_URL is a deployed site whose test gas is used, for a test on chain 97 before a push. SITE does the same for every function: `npm run local` uses it, to open the site from the visitor's own computer. ALSO adds one address, the local node of a test, to the policy of the private page: all the rest of the policy stays. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

process.env.KEEP_URL ??= "http://127.0.0.1:8080";
const dist = process.env.DIST ?? new URL("../dist", import.meta.url).pathname, api = { "/api/wake": (await import("../api/wake.js")).default };
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost"), run = process.env.SITE ? null : api[pathname];
  if (run) {
    response.status = (code) => ((response.statusCode = code), response);
    response.json = (body) => response.setHeader("content-type", "application/json").end(JSON.stringify(body));
    return run(request, response);
  }
  const site = process.env.SITE ?? process.env.GAS_URL;
  if (site && (pathname === "/api/gas" || (process.env.SITE && api[pathname]))) {
    const body = await new Response(request).text(), answer = await fetch(site + pathname, { method: request.method, headers: { "content-type": "application/json" }, ...(body ? { body } : {}) });
    return response.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
  }
  const file = join(dist, normalize(pathname === "/" ? "/index.html" : pathname));
  const also = process.env.ALSO && file.endsWith("index.html") ? (b) => { const page = String(b), next = page.replace("connect-src 'self'", `connect-src 'self' ${process.env.ALSO}`); if (next === page) throw new Error("the policy of the page has changed"); return next; } : (b) => b;
  await readFile(file).then(also).then((bytes) => response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream").end(bytes), () => response.writeHead(404).end());
}).listen(Number(process.argv[2] ?? 8123), "127.0.0.1");

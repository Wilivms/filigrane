/** Builds the site into dist/. Usage: node build.mjs [chainId], 97 by default. It reads deployments/<chainId>.json. */
import { build } from "esbuild";
import { throughV2, CHANGES } from "./zama-v2.mjs";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("./", import.meta.url).pathname;
const chainId = process.argv[2] ?? "97";
const file = process.env.DEPLOYMENT ?? `${root}../deployments/${chainId}.json`;

rmSync(`${root}dist`, { recursive: true, force: true });
cpSync(`${root}public`, `${root}dist`, { recursive: true });
// Fonts and three.js are served by the site itself, so opening it tells no other company who is looking.
mkdirSync(`${root}dist/lib`);
cpSync(`${root}node_modules/three/build/three.min.js`, `${root}dist/lib/three.min.js`);
cpSync(`${root}node_modules/@fontsource/bodoni-moda/files/bodoni-moda-latin-600-normal.woff2`, `${root}dist/lib/bodoni.woff2`);
cpSync(`${root}node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2`, `${root}dist/lib/hanken.woff2`);
if (!existsSync(file)) {
  // Contracts not deployed yet: the same pages with sample figures, and the site says so.
  cpSync(`${root}preview-model.js`, `${root}dist/model.js`);
  const page = readFileSync(`${root}dist/index.html`, "utf8");
  writeFileSync(`${root}dist/index.html`, page.replace('<script type="module" src="chain.js"></script>', '<script src="model.js"></script>\n<script src="app.js"></script>'));
  console.log(`No ${file}: built the preview with sample figures.`);
  process.exit(0);
}
const { factories, deploymentBlock, libraries } = JSON.parse(readFileSync(file, "utf8"));
// Two recorded loans, one refused and one accepted, for the Attack page.
const storyFile = `${root}../deployments/story-${chainId}.json`;
const steps = existsSync(storyFile) ? JSON.parse(readFileSync(storyFile, "utf8")).transactions : [];
const story = { vault: existsSync(storyFile) ? JSON.parse(readFileSync(storyFile, "utf8")).vaults?.default : undefined, refused: steps.find((t) => t.step === "lend above the limit")?.hash, accepted: steps.find((t) => t.step === "same loan, now accepted")?.hash };
// The vaults that scripts/src/seed.ts keeps alive for visitors.
const demoFile = `${root}../deployments/demo-${chainId}.json`;
const seeded = existsSync(demoFile) ? JSON.parse(readFileSync(demoFile, "utf8")) : null;
const demo = seeded && { open: seeded.open, all: [seeded.open, seeded.calm, ...seeded.votes, seeded.sale], readers: seeded.readers };
// Three keys that can only read this demo, so that a visitor sees real amounts with no account. Public on purpose.
const viewersFile = `${root}../deployments/viewers-${chainId}.json`;
const viewers = existsSync(viewersFile) ? JSON.parse(readFileSync(viewersFile, "utf8")).keys : null;
// The factories of the accounts that sign without sending. Without one, the site does not offer its kind.
const accountsFile = `${root}../deployments/accounts-${chainId}.json`;
const { factory, protocolConfig, signed } = existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, "utf8")) : {};
const accounts = factory && { factory, protocolConfig, signed: signed && { factory: signed.factory } };
// What the guardian did alone when prices fell (scripts/src/guardian-proof.ts), for the Attack page.
const guardianFile = `${root}../deployments/guardian-${chainId}.json`, run = existsSync(guardianFile) ? JSON.parse(readFileSync(guardianFile, "utf8")) : null;
const fell = run?.steps.find((s) => s.step.startsWith("prices fall")), did = run?.steps.filter((s) => s.by.startsWith("guard key"));
const SAID = [["private check", "It checks the coverage, in private"], ["verdict on", "It asks for a public proof"], ["proof of", "It brings the proof, and the sale opens"], ["collect", "It collects the lender's money"]];
const alone = [];
for (const s of (did ?? []).filter((s) => s.at >= fell.at)) {
  const what = SAID.find(([k]) => s.step.includes(k))[1], last = alone.at(-1);
  if (last?.what === what) last.times++; else alone.push({ at: s.at - fell.at, what, times: 1, hash: s.hash });
}
const guardian = fell && { vault: run.vault, every: run.every, same: run.compared.same, steps: [{ at: 0, what: "Prices fall by 55%", times: 1, hash: fell.hash }, ...alone] };
writeFileSync(`${root}dist/deployment.json`, JSON.stringify({ chainId: Number(chainId), deploymentBlock, factories, story, demo, guardian, viewers, accounts, tenders: !!libraries?.Tenders }));
// Zama's public key files, the same for everyone. The private connection uses these copies instead of loading 5 MB through
// the mixnet. The library checks them against the chain. If they cannot be copied, they go through the mixnet.
const files = {};
if (chainId === "97")
  try {
    const { response } = await (await fetch("https://relayer.testnet.zama.org/v2/keyurl")).json();
    const urls = [...response.fheKeyInfo.flatMap((k) => k.fhePublicKey.urls), ...Object.values(response.crs).flatMap((c) => c.urls)];
    mkdirSync(`${root}dist/zama`);
    for (const [i, url] of urls.entries()) {
      const answer = await fetch(url);
      if (!answer.ok) throw new Error(`${answer.status} ${url}`);
      writeFileSync(`${root}dist/zama/${i}.bin`, Buffer.from(await answer.arrayBuffer()));
      files[url] = `zama/${i}.bin`;
    }
  } catch (error) { console.warn("Zama key files not copied:", error.message); }
mkdirSync(`${root}dist/zama`, { recursive: true });
writeFileSync(`${root}dist/zama/files.json`, JSON.stringify(files));
// The client that receives the letters of the guardian. It loads its own binary from the site.
cpSync(`${root}node_modules/@nymproject/nym-client-wasm/nym_client_wasm_bg.wasm`, `${root}dist/lib/nym_client_wasm_bg.wasm`);
await build({ entryPoints: { "letters.worker": `${root}src/letters.worker.ts` }, outdir: `${root}dist`, bundle: true, format: "esm", target: "es2022", minify: true, logLevel: "warning" });
// Nym's tunnel. src/net.ts makes one copy of the module for each tunnel, and the library carries its 14 MB worker inside itself as text:
// the worker gets a file of its own, loaded once for all copies. Its code is not changed.
let moved = 0;
const oneWorker = {
  name: "one worker for all tunnels",
  setup: (b) => b.onLoad({ filter: /mix-tunnel\/dist\/esm\/index\.js$/ }, ({ path }) => ({
    contents: readFileSync(path, "utf8").replace(/createBase64WorkerFactory\('([A-Za-z0-9+/=]+)', null, false\)/, (_, text) => {
      const code = Buffer.from(text, "base64").toString("latin1");
      writeFileSync(`${root}dist/tunnel.worker.js`, code.slice(code.indexOf("\n", 10) + 1), "latin1"); // as the library does it
      moved++;
      return "(function (options) { return new Worker(globalThis.filigraneTunnel, options); })";
    }), loader: "js" })),
};
await build({ plugins: [oneWorker], entryPoints: { tunnel: `${root}src/tunnel.ts` }, outdir: `${root}dist`, bundle: true, format: "esm", target: "es2022", minify: true, logLevel: "warning" });
if (moved !== 1) throw new Error("The worker of @nymproject/mix-tunnel was not found: check how the package carries it.");
await build({ entryPoints: { encrypt: `${root}src/encrypt.ts` }, outdir: `${root}dist`, bundle: true, format: "esm", target: "es2022", minify: true, external: ["node:url"], logLevel: "warning" });
/** Zama's SDK dates its permits with the clock of the visitor. It gets the time of the chain instead, see src/clock.ts. */
let clocks = 0, changes = 0;
/** The same pass lets the permits of a contract account through, see zama-v2.mjs. */
const chainClock = {
  name: "chain clock and contract accounts",
  setup: (b) => b.onLoad({ filter: /node_modules\/@(zama-fhe|fhevm)\/.*\.js$/ }, ({ path }) => {
    const text = readFileSync(path, "utf8"), changed = throughV2(path, text), code = changed ?? text, found = code.split("Date.now()").length - 1;
    clocks += found;
    if (changed !== null) changes++;
    return found || changed !== null ? { contents: code.replaceAll("Date.now()", "globalThis.chainNow()"), loader: "js" } : undefined;
  }),
};
await build({
  plugins: [chainClock],
  entryPoints: { chain: `${root}src/chain.ts` },
  outdir: `${root}dist`,
  bundle: true,
  splitting: true,
  format: "esm",
  target: "es2022",
  minify: true,
  external: ["node:url"], // only reached outside a browser
  logLevel: "warning",
});
if (!clocks) throw new Error("The SDK no longer reads Date.now(): check how it dates its permits.");
if (changes !== CHANGES) throw new Error(`${changes} of ${CHANGES} changes made in the SDK: check zama-v2.mjs.`);

// The copy of the site that sw.js keeps: every file, under a name that changes with any of them.
const { createHash } = await import("node:crypto"), { readdirSync, statSync } = await import("node:fs");
const all = readdirSync(`${root}dist`, { recursive: true }).map(String).filter((f) => f !== "sw.js" && statSync(`${root}dist/${f}`).isFile()).sort(), hash = createHash("sha256");
for (const f of all) hash.update(f).update(readFileSync(`${root}dist/${f}`));
const worker = readFileSync(`${root}dist/sw.js`, "utf8").replace('VERSION = "dev", FILES = []', `VERSION = "${hash.digest("hex").slice(0, 12)}", FILES = ${JSON.stringify(["./", ...all.filter((f) => f !== "index.html")])}`);
writeFileSync(`${root}dist/sw.js`, worker);

/** Builds the site into dist/. Usage: node build.mjs [chainId], 97 by default. It reads deployments/<chainId>.json. */
import { build } from "esbuild";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("./", import.meta.url).pathname;
const chainId = process.argv[2] ?? "97";
const file = process.env.DEPLOYMENT ?? `${root}../deployments/${chainId}.json`;

rmSync(`${root}dist`, { recursive: true, force: true });
cpSync(`${root}public`, `${root}dist`, { recursive: true });
if (!existsSync(file)) {
  // Contracts not deployed yet: the same pages with sample figures, and the site says so.
  cpSync(`${root}preview-model.js`, `${root}dist/model.js`);
  const page = readFileSync(`${root}dist/index.html`, "utf8");
  writeFileSync(`${root}dist/index.html`, page.replace('<script type="module" src="chain.js"></script>', '<script src="model.js"></script>\n<script src="app.js"></script>'));
  console.log(`No ${file}: built the preview with sample figures.`);
  process.exit(0);
}
const { factories, deploymentBlock } = JSON.parse(readFileSync(file, "utf8"));
// Two recorded loans, one refused and one accepted, for the Attack page.
const storyFile = `${root}../deployments/story-${chainId}.json`;
const steps = existsSync(storyFile) ? JSON.parse(readFileSync(storyFile, "utf8")).transactions : [];
const story = { refused: steps.find((t) => t.step === "lend above the limit")?.hash, accepted: steps.find((t) => t.step === "same loan, now accepted")?.hash };
// The vaults that scripts/src/seed.ts keeps alive for visitors.
const demoFile = `${root}../deployments/demo-${chainId}.json`;
const seeded = existsSync(demoFile) ? JSON.parse(readFileSync(demoFile, "utf8")) : null;
const demo = seeded && { open: seeded.open, all: [seeded.open, seeded.calm, ...seeded.votes, seeded.sale] };
writeFileSync(`${root}dist/deployment.json`, JSON.stringify({ chainId: Number(chainId), deploymentBlock, factories, story, demo }));
await build({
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

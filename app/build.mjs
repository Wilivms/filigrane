/** Builds the site into dist/. Usage: node build.mjs [chainId], 97 by default. It reads deployments/<chainId>.json. */
import { build } from "esbuild";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("./", import.meta.url).pathname;
const chainId = process.argv[2] ?? "97";
const file = process.env.DEPLOYMENT ?? `${root}../deployments/${chainId}.json`;
if (!existsSync(file)) throw new Error(`${file} is missing: deploy the contracts first`);

rmSync(`${root}dist`, { recursive: true, force: true });
cpSync(`${root}public`, `${root}dist`, { recursive: true });
const { factories, deploymentBlock } = JSON.parse(readFileSync(file, "utf8"));
writeFileSync(`${root}dist/deployment.json`, JSON.stringify({ chainId: Number(chainId), deploymentBlock, factories }));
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

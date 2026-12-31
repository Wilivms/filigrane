/**
 * Deploys the vault factories, their libraries and test assets on BSC testnet, then writes deployments/97.json. The key is
 * the first account of the test phrase in .env, given to Foundry through its environment and never printed.
 * Usage, after `forge build` in contracts/: npm run deploy, or npm run deploy -- resume after a failure
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { ENV_FILE, path } from "./paths.js";

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
if (!process.env.TESTNET_MNEMONIC) throw new Error("TESTNET_MNEMONIC is missing: run `npm run keys` first");
const run = (command: string, args: string[], cwd: string) => {
  const { status } = spawnSync(command, args, { cwd: path(cwd), stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
};
const resume = process.argv[2] === "resume" ? ["--resume"] : [];
run("forge", ["script", "script/Deploy.s.sol", "--rpc-url", "https://bsc-testnet-rpc.publicnode.com", "--broadcast", "--slow", "--legacy", "--with-gas-price", "100000000", ...resume], "contracts");
run("npm", ["run", "-s", "export", "--", "97"], "scripts");

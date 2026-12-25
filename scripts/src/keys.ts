/** Creates the testnet key once and prints only the address to fund. The phrase never leaves .env (git-ignored). */
import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { english, generateMnemonic, mnemonicToAccount } from "viem/accounts";
import { ENV_FILE } from "./paths.js";

const read = () =>
  (existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "").match(/^TESTNET_MNEMONIC="(.+)"$/m)?.[1];

if (!read()) {
  appendFileSync(ENV_FILE, `TESTNET_MNEMONIC="${generateMnemonic(english)}"\n`, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
}
console.log("Address to fund with tBNB:", mnemonicToAccount(read()!, { addressIndex: 0 }).address);

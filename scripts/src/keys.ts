/** Creates the testnet keys once and prints only their addresses. The keys never leave .env (git-ignored). */
import { appendFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import { english, generateMnemonic, generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { ENV_FILE } from "./paths.js";

const read = (name: string) =>
  (existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "").match(new RegExp(`^${name}="(.+)"$`, "m"))?.[1];

function once(name: string, create: () => string) {
  const known = read(name);
  if (known) return known;
  const value = create();
  const text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  appendFileSync(ENV_FILE, `${text && !text.endsWith("\n") ? "\n" : ""}${name}="${value}"\n`, { mode: 0o600 });
  chmodSync(ENV_FILE, 0o600);
  return value;
}

const phrase = once("TESTNET_MNEMONIC", () => generateMnemonic(english));
const crank = once("CRANK_KEY", generatePrivateKey);
console.log("Address to fund with tBNB:", mnemonicToAccount(phrase, { addressIndex: 0 }).address);
console.log("Address of the crank, funded by the first one:", privateKeyToAccount(crank as `0x${string}`).address);

/**
 * What each action really costs on BSC testnet, read from the receipts of the recorded story. Sends nothing.
 *
 *   npm run costs            prints the table of docs/COSTS.md
 */
import { readFileSync } from "node:fs";
import { createPublicClient, decodeFunctionData, http, type Abi, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import { path } from "./paths.js";

const client = createPublicClient({ chain: bscTestnet, transport: http("https://bsc-testnet.bnbchain.org", { retryCount: 6, timeout: 20_000 }) });
const erc20 = ["approve", "mint"].map((name) => ({ type: "function", name, stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] }));
const abi = [...["FiligraneVault", "FiligraneFactory", "TestAsset", "ERC7984ERC20Wrapper", "ShockFeed"].flatMap((n) => JSON.parse(readFileSync(path(`deployments/abi/${n}.json`), "utf8"))), ...erc20] as Abi;
const name = (input: Hex) => { try { return input === "0x" ? "send gas" : decodeFunctionData({ abi, data: input }).functionName; } catch { return input.slice(0, 10); } };

const hashes: Hex[] = JSON.parse(readFileSync(path("deployments/story-97.json"), "utf8")).transactions.map((t: { hash: Hex }) => t.hash);
const rows = new Map<string, bigint[]>();
let gas = 0n, paid = 0n;
for (let i = 0; i < hashes.length; i += 5)
  await Promise.all(hashes.slice(i, i + 5).map(async (hash) => {
    const [t, r] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
    rows.set(name(t.input), [...(rows.get(name(t.input)) ?? []), r.gasUsed]);
    gas += r.gasUsed;
    paid += r.gasUsed * r.effectiveGasPrice;
  }));
const million = (g: bigint) => (Number(g) / 1e6).toFixed(2), tbnb = (wei: bigint) => (Number(wei) / 1e18).toFixed(6);
console.log("| Action | Times | Gas, in millions | tBNB at 0.1 gwei, at most |\n|---|---|---|---|");
for (const [step, all] of [...rows].sort((a, b) => Number(max(b[1]) - max(a[1])))) console.log(`| \`${step}\` | ${all.length} | ${million(min(all)) === million(max(all)) ? million(max(all)) : `${million(min(all))} to ${million(max(all))}`} | ${tbnb(max(all) * 100_000_000n)} |`);
console.log(`\n${hashes.length} transactions, ${million(gas)} million gas, ${tbnb(paid)} tBNB paid`);
function max(l: bigint[]) { return l.reduce((a, b) => (a > b ? a : b)); }
function min(l: bigint[]) { return l.reduce((a, b) => (a < b ? a : b)); }

/** Writes deployments/<chain>.json and the ABIs from the last Foundry deployment. Usage: npm run export -- 97 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, type Address, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import { path } from "./paths.js";

const chainId = Number(process.argv[2] ?? 97);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const abiOf = (source: string, name: string) => json(path(`contracts/out/${source}.sol/${name}.json`)).abi;

const abis: Record<string, unknown> = {
  FiligraneFactory: abiOf("FiligraneFactory", "FiligraneFactory"),
  FiligraneVault: abiOf("FiligraneVault", "FiligraneVault"),
  TestAsset: abiOf("TestAsset", "TestAsset"),
  ShockFeed: abiOf("ShockFeed", "ShockFeed"),
  ERC7984ERC20Wrapper: abiOf("IERC7984ERC20Wrapper", "IERC7984ERC20Wrapper"),
};
mkdirSync(path("deployments/abi"), { recursive: true });
for (const [name, abi] of Object.entries(abis)) {
  writeFileSync(path(`deployments/abi/${name}.json`), JSON.stringify(abi, null, 2) + "\n");
}

// Not a contract of the chain: the site gives its code to `eth_call`.
const unpacker = json(path("contracts/out/PackedCall.sol/PackedCall.json"));
writeFileSync(path("deployments/abi/PackedCall.json"), JSON.stringify({ code: unpacker.deployedBytecode.object }, null, 2) + "\n");
const snapshot = json(path("contracts/out/Snapshot.sol/Snapshot.json"));
writeFileSync(path("deployments/abi/Snapshot.json"), JSON.stringify({ abi: snapshot.abi, code: snapshot.deployedBytecode.object }, null, 2) + "\n");

interface Tx {
  hash: Hex;
  contractName: string | null;
  contractAddress: Address;
  transactionType: string;
}
const run = json(path(`contracts/broadcast/Deploy.s.sol/${chainId}/run-latest.json`));
const created = (name: string) =>
  (run.transactions as Tx[]).filter((t) => t.contractName === name && t.transactionType.startsWith("CREATE"));
const blocks = (run.receipts as { blockNumber: Hex }[]).map((r) => Number(r.blockNumber));

const rpc = chainId === 97 ? "https://bsc-testnet-rpc.publicnode.com" : "http://127.0.0.1:8545";
const client = createPublicClient({ chain: chainId === 97 ? bscTestnet : undefined, transport: http(rpc) });

async function factory(tx: Tx) {
  const read = (functionName: string) =>
    client.readContract({ address: tx.contractAddress, abi: abis.FiligraneFactory as never, functionName }) as Promise<any>;
  const [cash, assets, delays] = await Promise.all([read("cash"), read("assets"), read("delays")]);
  return { address: tx.contractAddress, transaction: tx.hash, cash, assets, delays };
}

const [standard, demo] = created("FiligraneFactory");
if (!standard || !demo) throw new Error("Two factories expected in the broadcast file");
const libraries = ["Creation", "Setup", "Loans", "Treasury", "Consent", "Defaults", "Sale", "Resale", "Lots", "Declarations", "Tenders"];
const output = {
  chainId,
  deploymentBlock: Math.min(...blocks),
  factories: { demo: await factory(demo), standard: await factory(standard) },
  tokens: created("TestAsset").map((t) => ({ address: t.contractAddress, transaction: t.hash })),
  shockFeeds: created("ShockFeed").map((t) => ({ address: t.contractAddress, transaction: t.hash })),
  libraries: Object.fromEntries(
    (run.libraries as string[])
      .map((l) => l.split(":") as [string, string, string])
      .filter(([, name]) => libraries.includes(name))
      .map(([, name, address]) => [name, address]),
  ),
};
const text = JSON.stringify(output, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n";
writeFileSync(path(`deployments/${chainId}.json`), text);
console.log(text);

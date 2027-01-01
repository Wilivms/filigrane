/**
 * Deploys the factory of one kind of account and writes deployments/accounts-<chain>.json. The vaults, their factories
 * and the other kind are not touched. Usage, after `forge build` in contracts/:
 *   npm run accounts -- postquantum     ML-DSA keys
 *   npm run accounts -- signed          wallets that sign without sending, and passkeys
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { getAddress, type Abi, type Address, type Hex } from "viem";
import { Actor, chainId, client, confirm, local, zamaChain } from "./chain.js";
import { path } from "./paths.js";

if (chainId !== 97 && chainId !== 31337) throw new Error("testnet only");
const kind = process.argv[2];
if (kind !== "postquantum" && kind !== "signed") throw new Error("which accounts? postquantum or signed");
const contract = kind === "signed" ? "SignedAccount" : "PostQuantumAccount";
mkdirSync(path("deployments/abi"), { recursive: true });
const compiled = (name: string) => JSON.parse(readFileSync(path(`contracts/out/${name}.sol/${name}.json`), "utf8")) as { abi: Abi; bytecode: { object: Hex } };
for (const name of [contract, `${contract}Factory`])
  writeFileSync(path(`deployments/abi/${name}.json`), JSON.stringify(compiled(name).abi, null, 2) + "\n");

/** Zama's list of key epochs. Its library does not know the address on BNB Chain: the code of Zama's KMSVerifier has it. */
async function protocolConfig(): Promise<Address> {
  const slot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"; // ERC-1967
  const code = await client.getCode({ address: getAddress(`0x${(await client.getStorageAt({ address: zamaChain.kmsContractAddress as Address, slot }))!.slice(-40)}`) });
  for (const [, found] of code!.matchAll(/73([0-9a-f]{40})/g)) {
    const address = getAddress(`0x${found}`);
    const version = await client.readContract({ address, abi: [{ type: "function", name: "getVersion", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] }], functionName: "getVersion" }).catch(() => "");
    if (version.startsWith("ProtocolConfig")) return address;
  }
  throw new Error("Zama's ProtocolConfig was not found");
}

/** How long a new key waits before it replaces a lost one, in seconds. Five minutes, to be seen on a testnet. An owner needs days to notice: a week for real money. */
const RECOVERY_DELAY = 300n;
const operator = new Actor("operator", 0);
if (local && kind === "postquantum") {
  // A local node has no post-quantum verifiers: a stand-in takes their addresses. It proves nothing about real signatures.
  const { deployedBytecode } = JSON.parse(readFileSync(path("contracts/out/StandInVerifier.sol/StandInVerifier.json"), "utf8"));
  for (const verifier of ["71", "72"]) await client.request({ method: "anvil_setCode", params: [`0x${verifier.padStart(40, "0")}`, deployedBytecode.object] } as never);
}
const { abi, bytecode } = compiled(`${contract}Factory`);
const hash = await operator.wallet.deployContract({ abi, bytecode: bytecode.object, args: kind === "postquantum" ? [RECOVERY_DELAY] : [], ...(local ? {} : { gasPrice: 100_000_000n }) } as never);
const receipt = await confirm(hash);
if (receipt.status !== "success") throw new Error(`the deployment failed: ${hash}`);
const file = path(`deployments/accounts-${chainId}.json`);
const made = { factory: receipt.contractAddress, transaction: hash, block: Number(receipt.blockNumber) };
const output = { ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}), chainId, protocolConfig: await protocolConfig(), ...(kind === "signed" ? { signed: made } : made) };
writeFileSync(file, JSON.stringify(output, null, 2) + "\n");
console.log(output, "gas", receipt.gasUsed);
process.exit(0);

/**
 * Is BNB Smart Chain mainnet ready for Filigrane? Reads chain 56 and says what is there and what is missing.
 * It has no key, no wallet and no way to send a transaction (see readonly.ts), and it does not read .env.
 *
 *   npm run preflight                         ends with an error while something is missing
 *   RPC_56=https://... npm run preflight      with another node
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { concat, decodeFunctionResult, encodeFunctionData, parseAbi, sha256, toHex, type Address, type Hex } from "viem";
import * as zamaChains from "@zama-fhe/sdk/chains";
import { reader } from "./readonly.js";

const read = reader(process.env.RPC_56 ?? "https://bsc-rpc.publicnode.com");
const REGISTRY = "https://raw.githubusercontent.com/zama-ai/protocol-registry/main/mainnet.json";

/** Built into the vaults: ZamaConfig.sol of @fhevm/solidity 0.14.9, for chain 56. */
const BUILT_IN = {
  BSC_ACL_HOST: "0xf54F39596A0CADd7b6f3611053e710CC334f5bc9",
  BSC_FHEVM_EXECUTOR: "0x2bD8708Aab9DE5D65f52E351893878e4D6a0db25",
  BSC_KMS_VERIFIER: "0x38956e8Cf7Fd93C1EC70740b14Ba81CB75cFa06F",
} as const satisfies Record<string, Address>;
/** Versions that our tests and BSC testnet use. */
const VERSIONS = { BSC_ACL_HOST: "ACL v0.5.0", BSC_FHEVM_EXECUTOR: "FHEVMExecutor v0.6.0", BSC_KMS_VERIFIER: "KMSVerifier v0.4.0", BSC_HCU_LIMIT: "HCULimit v0.5.0" } as const;
/** Chainlink, from docs.chain.link/data-feeds/price-feeds/addresses. The name onchain is compared. */
const FEEDS = { "BTC / USD": "0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf", "ETH / USD": "0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e", "BNB / USD": "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE" } as const;
const MAX_AGE = 25 * 3_600; // as in Deploy.s.sol
const CONTRACT_LIMITS = { tx: 20_000_000, depth: 5_000_000 }; // what Limits.t.sol checks against

const P256_SIGNATURE: Hex = "0xf7dc329fbd312209aae818537bfd6ef3d8712a5dae22e84372c2a1508a480eca8312940ad9b6efffaa937d4048289178445a301515d3403ef20a896d31d120c1cdec3b9ec4383200781b34a62673aeeaecb733bd35fb480fa2f1beb1d3b2328fc938769794fb0ec2651cebac31a54065aa6838d5495ef35998f21a49dcf9f98b";

const abi = parseAbi([
  "function getVersion() view returns (string)", "function paused() view returns (bool)", "function getHCULimitAddress() view returns (address)", "function getThreshold() view returns (uint256)",
  "function getKmsSigners() view returns (address[])", "function getMaxHCUPerTx() view returns (uint48)", "function getMaxHCUDepthPerTx() view returns (uint48)", "function description() view returns (string)",
  "function decimals() view returns (uint8)", "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);
async function ask(to: Address, functionName: (typeof abi)[number]["name"]): Promise<any> {
  const data = (await read("eth_call", { to, data: encodeFunctionData({ abi, functionName }) }, "latest")) as Hex;
  return decodeFunctionResult({ abi, functionName, data } as never);
}

let missing = 0;
async function check(what: string, look: () => Promise<[boolean, string]>, needed = true) {
  const [ok, found] = await look().catch((e: Error): [boolean, string] => [false, `no answer: ${e.message.split("\n")[0]}`]);
  if (!ok && needed) missing++;
  console.log(`${ok ? "ok     " : needed ? "MISSING" : "absent "} ${what}: ${found}`);
}

const id = Number(await read("eth_chainId"));
if (id !== 56) throw new Error(`this node serves chain ${id}, not 56`);
const now = Number((await read("eth_getBlockByNumber", "latest", false)).timestamp);
const registry = (await fetch(REGISTRY, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json())) as { contracts: Record<string, { address: Address; chain: string; type: string; symbol?: string }> };
const listed = registry.contracts;

console.log("Zama Protocol");
for (const [key, address] of Object.entries(BUILT_IN))
  await check(key, async () => {
    const same = listed[key]?.address.toLowerCase() === address.toLowerCase(), code = (await read("eth_getCode", address, "latest")) as Hex, version = code === "0x" ? "no contract" : await ask(address, "getVersion");
    return [same && version === VERSIONS[key as keyof typeof VERSIONS], `${address}, ${version}${same ? "" : ", but the registry gives another address"}`];
  });
await check("the protocol is not paused", async () => { const paused = await ask(BUILT_IN.BSC_ACL_HOST, "paused"); return [!paused, paused ? "paused" : "open"]; });
await check("the limits per transaction are at least those of our tests", async () => {
  const limit = (await ask(BUILT_IN.BSC_FHEVM_EXECUTOR, "getHCULimitAddress")) as Address, [version, tx, depth] = await Promise.all([ask(limit, "getVersion"), ask(limit, "getMaxHCUPerTx"), ask(limit, "getMaxHCUDepthPerTx")]);
  return [version === VERSIONS.BSC_HCU_LIMIT && tx >= CONTRACT_LIMITS.tx && depth >= CONTRACT_LIMITS.depth, `${version}, ${tx} HCU, depth ${depth}`];
});
await check("the decryption committee is set", async () => { const [signers, threshold] = await Promise.all([ask(BUILT_IN.BSC_KMS_VERIFIER, "getKmsSigners"), ask(BUILT_IN.BSC_KMS_VERIFIER, "getThreshold")]); return [signers.length > 0 && threshold > 0n, `${threshold} answers needed out of ${signers.length}`]; });
await check("the SDK of the site knows this chain", async () => { const known = Object.values(zamaChains).some((c) => (c as { id?: number })?.id === 56); return [known, known ? "yes" : "no entry for chain 56 in the installed @zama-fhe/sdk"]; });

console.log("\nChainlink prices");
for (const [name, address] of Object.entries(FEEDS))
  await check(name, async () => {
    const [description, decimals, round] = await Promise.all([ask(address, "description"), ask(address, "decimals"), ask(address, "latestRoundData")]), age = now - Number(round[3]);
    return [description === name && round[1] > 0n && age < MAX_AGE, `${description}, ${(Number(round[1]) / 10 ** decimals).toFixed(2)}, ${age} seconds old`];
  });

console.log("\nConfidential tokens (ERC-7984) in Zama's registry");
const tokens = Object.values(listed).filter((c) => c.chain === "bsc" && /confidential_(wrapper|token)/.test(c.type)), symbols = tokens.map((t) => t.symbol ?? "?");
await check("a dollar to lend", async () => { const found = symbols.filter((s) => /USD/i.test(s)); return [found.length > 0, found.join(", ") || "none"]; });
for (const asset of ["BTC", "ETH", "BNB"]) await check(`${asset} as collateral`, async () => { const found = symbols.filter((s) => s.toUpperCase().includes(asset)); return [found.length > 0, found.join(", ") || "none"]; });

console.log("\nOnly for passkeys that the chain checks, which are optional");
await check("P-256 is verified at 0x100", async () => {
  // A signature of the word "Filigrane", made once, and its public key: the key that signed was not kept.
  const answer = async (word: string) => (await read("eth_call", { to: "0x0000000000000000000000000000000000000100", data: concat([sha256(toHex(word)), P256_SIGNATURE]) }, "latest")) as Hex;
  const [good, bad] = await Promise.all([answer("Filigrane"), answer("Filigranes")]);
  return [good === toHex(1, { size: 32 }) && bad === "0x", good === "0x" ? "nothing answers there" : `a real signature gives ${Number(good)}, another message gives ${bad === "0x" ? "nothing" : bad}`];
}, false);

console.log("\nOnly for post-quantum accounts, which are optional");
await check("ML-DSA-65 is verified at 0x71 (Hooke upgrade)", async () => {
  const { publicKey, secretKey } = ml_dsa65.keygen(), message = new Uint8Array(32).fill(7), signature = ml_dsa65.sign(message, secretKey), other = message.map((b) => b ^ 1);
  const answer = async (m: Uint8Array) => (await read("eth_call", { to: "0x0000000000000000000000000000000000000071", data: concat([toHex(publicKey), toHex(m), toHex(signature)]) }, "latest")) as Hex;
  const [good, bad] = await Promise.all([answer(message), answer(other)]), word = (n: number) => toHex(n, { size: 32 });
  return [good === word(1) && bad === word(0), good === "0x" ? "nothing answers there" : `a real signature gives ${Number(good)}, another message gives ${Number(bad)}`];
}, false);
await check("SLH-DSA-SHA2-128s, for the recovery key, is verified at 0x72", async () => {
  const { publicKey, secretKey } = slh_dsa_sha2_128s.keygen(), message = new Uint8Array(32).fill(7), signature = slh_dsa_sha2_128s.sign(message, secretKey), other = message.map((b) => b ^ 1);
  const answer = async (m: Uint8Array) => (await read("eth_call", { to: "0x0000000000000000000000000000000000000072", data: concat([toHex(publicKey), toHex(m), toHex(signature)]) }, "latest")) as Hex;
  const [good, bad] = await Promise.all([answer(message), answer(other)]), word = (n: number) => toHex(n, { size: 32 });
  return [good === word(1) && bad === word(0), good === "0x" ? "nothing answers there" : `a real signature gives ${Number(good)}, another message gives ${Number(bad)}`];
}, false);

console.log(missing ? `\n${missing} missing. Filigrane cannot run on chain 56 today.` : "\nEverything Filigrane needs is on chain 56. An audit comes first, see docs/MAINNET.md.");
process.exit(missing ? 1 : 0);

/** Where the guardian looks: BSC testnet, or a local node in the tests. */
import { readFileSync } from "node:fs";
import { hardhat, bscTestnet as zamaBscTestnet } from "@zama-fhe/sdk/chains";
import { createPublicClient, http, parseAbi, type Address, type Hex } from "viem";
import { bscTestnet, foundry } from "viem/chains";
import { path } from "../paths.js";
import type { Place } from "./beat.js";

export async function place(chainId: number, rpcUrl: string, every: number): Promise<Place> {
  const local = chainId === 31337, zama = local ? hardhat : zamaBscTestnet;
  const { protocolConfig } = JSON.parse(readFileSync(path(`deployments/accounts-${chainId}.json`), "utf8")) as { protocolConfig: Address };
  const moments = local ? { read: 0.2, act: 0.6 } : { read: Math.min(10, every / 6), act: Math.min(40, every * 0.7) };
  const base = { lowest: local ? 0n : 100_000_000n, rpcUrl, protocolConfig, zama: zama as unknown as Place["zama"], moments, chain: local ? foundry : bscTestnet, multicall: bscTestnet.contracts.multicall3.address };
  if (!local) return base;
  const client = createPublicClient({ chain: foundry, transport: http(rpcUrl) }), abi = parseAbi(["function getFHEVMExecutorAddress() view returns (address)", "function plaintexts(bytes32) view returns (uint256)"]);
  const executor = await client.readContract({ address: zama.aclContractAddress as Address, abi, functionName: "getFHEVMExecutorAddress" });
  return { ...base, readLocally: (handle: Hex) => client.readContract({ address: executor, abi, functionName: "plaintexts", args: [handle] }) };
}

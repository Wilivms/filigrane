/** Chain access shared by the crank and the story: actors, encryption, transactions and decryptions. */
import { existsSync, readFileSync } from "node:fs";
import { cleartext, memoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaBscTestnet, hardhat as zamaLocal } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { bscTestnet, foundry } from "viem/chains";
import { ENV_FILE, path } from "./paths.js";

export type Handle = Hex;
export const ZERO_HANDLE: Handle = `0x${"0".repeat(64)}`;

export const chainId = Number(process.env.CHAIN_ID ?? 97);
export const local = chainId === 31337;
const rpcUrl = process.env.RPC_URL ?? (local ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com");
const chain = local ? foundry : bscTestnet;
const transport = http(rpcUrl, { retryCount: 5, retryDelay: 500 });

export const client = createPublicClient({ chain, transport, pollingInterval: local ? 100 : 1_000 });
export const abi = (name: string): Abi => JSON.parse(readFileSync(path(`deployments/abi/${name}.json`), "utf8"));
export const vaultAbi = abi("FiligraneVault");
export const deployment = JSON.parse(readFileSync(path(`deployments/${chainId}.json`), "utf8"));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const mnemonic = process.env.TESTNET_MNEMONIC;
if (!mnemonic) throw new Error("TESTNET_MNEMONIC is missing: run `npm run keys` first");

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The stack written by contracts/script/LocalStack.s.sol signs for other gateway addresses than the SDK preset.
const zamaLocalStack = {
  ...zamaLocal,
  gatewayChainId: 100733346448153,
  verifyingContractAddressInputVerification: "0x6189F6c0c3E40B4a3c72ec86262295D78d845297",
  verifyingContractAddressDecryption: "0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721",
} as const;

/** The public RPC spreads requests over several nodes, so a few more blocks avoid reading an older state. */
export const confirm = (hash: Hex) => client.waitForTransactionReceipt({ hash, confirmations: local ? 1 : 4 });

/** One account of the test phrase, with its own wallet and its own decryption permits. */
export class Actor {
  readonly address: Address;
  readonly wallet;
  readonly sdk: ZamaSDK;

  constructor(
    readonly name: string,
    index: number,
  ) {
    const account = mnemonicToAccount(mnemonic!, { addressIndex: index });
    this.address = account.address;
    this.wallet = createWalletClient({ account, chain, transport });
    const zamaChain = { ...(local ? zamaLocalStack : zamaBscTestnet), network: rpcUrl };
    this.sdk = new ZamaSDK(
      createConfig({
        chains: [zamaChain],
        publicClient: client,
        walletClient: this.wallet,
        storage: memoryStorage,
        relayers: { [zamaChain.id]: local ? cleartext() : node() },
      } as Parameters<typeof createConfig>[0]),
    );
  }

  /** Encrypts amounts for one contract. Only this actor can send them, and only to that contract. */
  async encrypt(contractAddress: Address, ...values: bigint[]) {
    const { encryptedValues, inputProof } = await this.sdk.encrypt({
      values: values.map((value) => ({ value, type: "euint64" as const })),
      contractAddress,
      userAddress: this.address,
    });
    return [...encryptedValues, inputProof] as Hex[];
  }

  async send(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = []) {
    const request = { address, abi: contractAbi, functionName, args, account: this.wallet.account } as const;
    const estimate = await client.estimateContractGas(request as never);
    const hash = await this.wallet.writeContract({ ...request, chain, gas: (estimate * 13n) / 10n } as never);
    const receipt = await confirm(hash);
    if (receipt.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
    return receipt;
  }

  /** Decrypts values this actor is allowed to read. `contract` is the vault or token that holds them. */
  async read(contract: Address, ...handles: Handle[]): Promise<bigint[]> {
    const wanted = handles.map((encryptedValue) => ({ encryptedValue, contractAddress: contract }));
    const clear = await retry(() => this.sdk.decryption.decryptValues(wanted));
    return handles.map((h) => BigInt(clear[h] as bigint | boolean));
  }
}

/** Public results take a few seconds to be available after the transaction. */
export async function decryptPublic(actor: Actor, ...handles: Handle[]) {
  const result = await retry(() => actor.sdk.decryption.decryptPublicValues(handles));
  return { values: handles.map((h) => result.clearValues[h] as bigint | boolean), proof: result.decryptionProof };
}

const rpc = (method: string, ...params: unknown[]) =>
  (client.request as (r: { method: string; params: unknown[] }) => Promise<unknown>)({ method, params });

async function retry<T>(action: () => Promise<T>, attempts = 8): Promise<T> {
  for (let n = 1; ; n++) {
    if (local) await rpc("evm_mine"); // anvil's clock only moves with its blocks, and a permit may not start later
    try {
      return await action();
    } catch (error) {
      if (n === attempts) throw error;
      await sleep(local ? 200 : 4_000);
    }
  }
}

export const view = <T>(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = []) =>
  client.readContract({ address, abi: contractAbi, functionName, args } as never) as Promise<T>;

/** Decoded events of one contract in a receipt. */
export function events(receipt: TransactionReceipt, address: Address, contractAbi: Abi) {
  return receipt.logs
    .filter((log) => log.address.toLowerCase() === address.toLowerCase())
    .flatMap((log) => {
      try {
        const e = decodeEventLog({ abi: contractAbi, data: log.data, topics: log.topics });
        return [{ name: e.eventName as unknown as string, args: e.args as unknown as Record<string, any> }];
      } catch {
        return []; // events of the Zama libraries are not in the ABI
      }
    });
}

/** Block time, in seconds. Deadlines are checked against it, not against the local clock. */
export const now = async () => Number((await client.getBlock()).timestamp);

export async function waitUntil(time: number) {
  while ((await now()) < time) {
    if (local) {
      await rpc("evm_setNextBlockTimestamp", time);
      await rpc("evm_mine");
    } else {
      await sleep(Math.min(15_000, Math.max(1_000, (time - (await now())) * 1_000)));
    }
  }
}

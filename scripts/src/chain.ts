/** Chain access shared by the crank and the story: actors, encryption, transactions and decryptions. */
import { existsSync, readFileSync } from "node:fs";
import { cleartext, memoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaBscTestnet, hardhat as zamaLocal } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  fallback,
  http,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { mnemonicToAccount, type LocalAccount } from "viem/accounts";
import { bscTestnet, foundry } from "viem/chains";
import { ENV_FILE, path } from "./paths.js";
import { seal } from "./seal.js";

export type Handle = Hex;
export const ZERO_HANDLE: Handle = `0x${"0".repeat(64)}`;

export const chainId = Number(process.env.CHAIN_ID ?? 97);
export const local = chainId === 31337;
/** BNB Chain's own node. The first public node forgets receipts after a few hours, this one keeps them. */
const ARCHIVE = "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const rpcUrl = process.env.RPC_URL ?? (local ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com");
const chain = local ? foundry : bscTestnet;
const main = http(rpcUrl, { retryCount: local ? 5 : 2, retryDelay: 500, timeout: 8_000 });
const spare = http(ARCHIVE, { retryCount: 2, retryDelay: 500, timeout: 8_000 });

/**
 * A public node can answer well and still be minutes late. Every few seconds the heights of both nodes are compared, and
 * the one that is ahead is used. A signed transaction is given to both.
 */
const nodes = [main({ chain }), spare({ chain })] as const;
const routes = [fallback([main, spare])({ chain }), fallback([spare, main])({ chain })] as const;
const LATE = 12; // blocks, about 6 seconds
export const network = { using: 0, switches: 0, requests: 0 };
let comparedAt = 0;
async function compare() {
  comparedAt = Date.now();
  const heights = await Promise.all(nodes.map((n) => n.request({ method: "eth_blockNumber" }).then((h) => Number(h), () => 0)));
  network.requests += 2;
  const best = heights[0]! + LATE >= heights[1]! ? 0 : 1;
  if (best !== network.using) network.switches++;
  network.using = best;
}
const twoNodes = custom(
  {
    async request({ method, params }: { method: string; params?: unknown }) {
      network.requests++;
      if (method === "eth_sendRawTransaction") {
        const sent = await Promise.allSettled(nodes.map((n) => n.request({ method, params } as never)));
        const done = sent.find((s) => s.status === "fulfilled");
        if (done) return done.value;
        throw (sent[0] as PromiseRejectedResult).reason;
      }
      if (Date.now() - comparedAt > 5_000) await compare();
      return routes[network.using]!.request({ method, params } as never);
    },
  },
  { retryCount: 0 },
);
const transport = local ? main : twoNodes;

// On testnet, reads made at the same time travel in one call.
export const client = createPublicClient({ chain, transport, pollingInterval: local ? 100 : 1_000, batch: { multicall: local ? false : { batchSize: 12_000, wait: 8 } } });
export const archive = local ? client : createPublicClient({ chain, transport: http(ARCHIVE, { retryCount: 5 }) });
export const abi = (name: string): Abi => JSON.parse(readFileSync(path(`deployments/abi/${name}.json`), "utf8"));
export const vaultAbi = abi("FiligraneVault");
export const deployment = JSON.parse(readFileSync(path(`deployments/${chainId}.json`), "utf8"));

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const mnemonic = process.env.TESTNET_MNEMONIC;
if (!mnemonic) throw new Error("TESTNET_MNEMONIC is missing: run `npm run keys` first");

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The stack written by contracts/script/LocalStack.s.sol signs for other gateway addresses than the SDK preset.
export const zamaLocalStack = {
  ...zamaLocal,
  gatewayChainId: 100733346448153,
  verifyingContractAddressInputVerification: "0x6189F6c0c3E40B4a3c72ec86262295D78d845297",
  verifyingContractAddressDecryption: "0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721",
} as const;

/** Zama's list of who may read each encrypted value. */
export const zamaChain = local ? zamaLocalStack : zamaBscTestnet;
const ACL = (local ? zamaLocalStack : zamaBscTestnet).aclContractAddress as Address;
const aclAbi = [
  { type: "function", name: "delegateForUserDecryption", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "address" }, { type: "uint64" }], outputs: [] },
] as const satisfies Abi;

/** The public RPC spreads requests over several nodes, so a few more blocks avoid reading an older state. */
export async function confirm(hash: Hex): Promise<TransactionReceipt> {
  for (const start = Date.now(); ; await sleep(local ? 50 : 700)) {
    const [receipt, height] = await Promise.all([
      client.getTransactionReceipt({ hash }).catch(() => null),
      client.getBlockNumber({ cacheTime: 0 }).catch(() => 0n),
    ]);
    if (receipt && (local || height >= receipt.blockNumber + 3n || Date.now() - start > 30_000)) return receipt;
    if (Date.now() - start > 120_000) throw new Error(`no receipt for ${hash}`);
  }
}

/** A transaction that failed onchain still costs its gas. */
export class Reverted extends Error {
  constructor(
    name: string,
    readonly receipt: TransactionReceipt,
  ) {
    super(`${name} reverted: ${receipt.transactionHash}`);
  }
}
export const costOf = (receipt: TransactionReceipt) => receipt.gasUsed * receipt.effectiveGasPrice;

/** Some BSC testnet validators take half the usual gas price, so a transaction waits up to 25 seconds for one of them. */
const LOW_PRICE = 50_000_000n;
const USUAL_PRICE = 100_000_000n;
const PATIENCE = Number(process.env.PATIENCE_MS ?? 90_000); // 0: the usual price at once

/** Everything paid by this process, in wei. */
export const spent = { wei: 0n, transactions: 0, recent: [] as { at: number; wei: bigint }[] };
export function count(wei: bigint) {
  spent.wei += wei;
  spent.recent.push({ at: Date.now(), wei });
  while (spent.recent[0]!.at < Date.now() - 86_400_000) spent.recent.shift();
}
const queues = new Map<Address, Promise<unknown>>();
const nextNonce = new Map<Address, number>();

/** One account, with its own wallet and its own decryption permits. A number is an account of the test phrase. */
export class Actor {
  readonly address: Address;
  readonly wallet;
  readonly sdk: ZamaSDK;

  constructor(
    readonly name: string,
    from: number | LocalAccount,
  ) {
    const account = typeof from === "number" ? mnemonicToAccount(mnemonic!, { addressIndex: from }) : from;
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
        telemetry: "off",
      } as Parameters<typeof createConfig>[0]),
    );
  }

  /** Encrypts amounts for one contract. Only this actor can send them, and only to that contract. */
  encrypt = (contractAddress: Address, ...values: bigint[]): Promise<Hex[]> => this.encryptFor(this.address, contractAddress, ...values);

  /** The same for a contract account whose orders this actor carries. */
  async encryptFor(userAddress: Address, contractAddress: Address, ...values: bigint[]): Promise<Hex[]> {
    if (!local) return seal(rpcUrl, contractAddress, userAddress, values);
    const { encryptedValues, inputProof } = await this.sdk.encrypt({
      values: values.map((value) => ({ value, type: "euint64" as const })),
      contractAddress,
      userAddress,
    });
    return [...encryptedValues, inputProof] as Hex[];
  }

  /** After `patience` milliseconds without a cheap validator, the usual price is paid. 0 pays it at once. `least`: gas to give even if the node says that less is enough. */
  async send(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = [], patience = PATIENCE, least = 0n) {
    const request = { address, abi: contractAbi, functionName, args, account: this.wallet.account } as const;
    const receipt = await this.submit(async () => {
      const estimate = ((await client.estimateContractGas(request as never)) * 13n) / 10n;
      return (price) => this.wallet.writeContract({ ...request, chain, gas: estimate > least ? estimate : least, ...price } as never);
    }, patience);
    if (receipt.status !== "success") throw new Reverted(functionName, receipt);
    return receipt;
  }

  /** Sends a call that is already encoded, such as the signed order of a post-quantum account. */
  async sendRaw(name: string, call: { to: Address; data: Hex; gas: bigint }, patience = PATIENCE) {
    const receipt = await this.submit(async () => (price) => this.wallet.sendTransaction({ ...call, ...price } as never), patience);
    if (receipt.status !== "success") throw new Reverted(name, receipt);
    return receipt;
  }

  /** Lets `reader` decrypt what this account can decrypt in one contract, until a date. Returns the transaction. */
  async share(contractAddress: Address, reader: Address, until: number): Promise<Hex> {
    return (await this.send(ACL, aclAbi, "delegateForUserDecryption", [reader, contractAddress, BigInt(until)])).transactionHash;
  }

  transfer = (to: Address, value: bigint) =>
    this.submit(async () => (price) => this.wallet.sendTransaction({ to, value, gas: 21_000n, ...price } as never));

  /** One transaction at a time per account. It is sent at the low price, then again at the usual one if it waits. */
  private submit(prepare: () => Promise<(price: object) => Promise<Hex>>, patience = PATIENCE): Promise<TransactionReceipt> {
    const run = async () => {
      const send = await prepare();
      const known = await client.getTransactionCount({ address: this.address });
      const nonce = Math.max(known, nextNonce.get(this.address) ?? 0); // a node may lag behind the last receipt
      let raised = local || patience === 0;
      const hashes = [
        await (raised
          ? send(local ? { nonce } : { nonce, gasPrice: USUAL_PRICE })
          : send({ nonce, gasPrice: LOW_PRICE }).catch(() => ((raised = true), send({ nonce, gasPrice: USUAL_PRICE })))),
      ];
      for (const start = Date.now(); ; await sleep(local ? 50 : 1_000)) {
        const found = await Promise.all(hashes.map((hash) => client.getTransactionReceipt({ hash }).catch(() => null)));
        const mined = found.find((r) => r !== null);
        if (mined) {
          nextNonce.set(this.address, nonce + 1);
          count(costOf(mined));
          spent.transactions++;
          return confirm(mined.transactionHash);
        }
        if (!raised && Date.now() - start > patience) {
          raised = true;
          // Refused if the first one was mined in the meantime: its receipt then shows up above.
          await send({ nonce, gasPrice: USUAL_PRICE }).then((hash) => hashes.push(hash), () => {});
        }
        if (Date.now() - start > patience + 120_000) {
          nextNonce.delete(this.address);
          throw new Error(`no receipt: ${hashes.join(", ")}`);
        }
      }
    };
    const result = (queues.get(this.address) ?? Promise.resolve()).then(run, run);
    queues.set(this.address, result.catch(() => {}));
    return result;
  }

  /** Decrypts what `owner` is allowed to read in this contract, if `owner` has given this actor access. */
  async readAs(owner: Address, contract: Address, ...handles: Handle[]): Promise<bigint[]> {
    const wanted = handles.map((encryptedValue) => ({ encryptedValue, contractAddress: contract }));
    const clear = await this.sdk.decryption.delegatedDecryptValues(wanted, owner);
    return handles.map((h) => BigInt(clear[h] as bigint | boolean));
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

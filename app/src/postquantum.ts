/**
 * The post-quantum account of a visitor, outside the page: its key, what it signs, and how it reads its amounts.
 * The account is contracts/src/account/PostQuantumAccount.sol. Its only key is an ML-DSA-65 key (FIPS 204), and nothing
 * here gives any power to the ordinary account that carries its orders and pays the gas.
 */
import { createFhevmDecryptClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig } from "@fhevm/sdk/viem";
import { createFhevmCleartextDecryptClient } from "@fhevm/sdk/viem/cleartext";
import { decryptValues, generateTransportKeyPair } from "@fhevm/sdk/actions/decrypt";
import { parseSignedDecryptionPermit, serializeTransportKeyPair } from "@fhevm/sdk/actions/chain";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { concat, encodeFunctionData, hashStruct, hashTypedData, hexToBytes, keccak256, numberToHex, padHex, toHex, type Abi, type Address, type Hex, type PublicClient } from "viem";
import accountJson from "../../deployments/abi/PostQuantumAccount.json" with { type: "json" };
import factoryJson from "../../deployments/abi/PostQuantumAccountFactory.json" with { type: "json" };

export interface Order { target: Address; value: bigint; gas: bigint; nonce: bigint; deadline: bigint; data: Hex }
export interface Key { publicKey: Hex; keyHash: Hex; sign: (message: Hex) => Hex }

export const orderTypes = {
  Order: [
    { name: "target", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "data", type: "bytes" },
  ],
} as const;
const readTypes = { ReadPermission: [{ name: "request", type: "bytes32" }] } as const;
/** Second version of Zama's decryption request: the reader is named in it, so a contract can be the reader. */
export const requestTypes = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
  UserDecryptRequestVerification: [
    { name: "userAddress", type: "address" },
    { name: "publicKey", type: "bytes" },
    { name: "allowedContracts", type: "address[]" },
    { name: "startTimestamp", type: "uint256" },
    { name: "durationSeconds", type: "uint256" },
    { name: "extraData", type: "bytes" },
  ],
} as const;

const domain = (chainId: number, account: Address) => ({ name: "Filigrane Post-Quantum Account", version: "1", chainId, verifyingContract: account });
export const hashOrder = (chainId: number, account: Address, order: Order) => hashTypedData({ domain: domain(chainId, account), types: orderTypes, primaryType: "Order", message: order });
export const hashReadPermission = (chainId: number, account: Address, request: Hex) => hashTypedData({ domain: domain(chainId, account), types: readTypes, primaryType: "ReadPermission", message: { request } });

/** The same 32 secret bytes always give the same key. */
export function keyFrom(seed: Hex): Key {
  const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(seed));
  return { publicKey: toHex(publicKey), keyHash: keccak256(publicKey), sign: (message) => toHex(ml_dsa65.sign(hexToBytes(message), secretKey)) };
}

/** A local node has no ML-DSA verifier. Its stand-in accepts this hash instead of a signature, and it proves nothing. */
export const standIn = (key: Key): Key => ({ ...key, sign: (message) => padHex(keccak256(concat([key.publicKey, message])), { dir: "right", size: 3309 }) });

export interface Network {
  client: PublicClient;
  /** Zama's addresses on this chain, as its library gives them. */
  zama: { id: number; relayerUrl: string; gatewayChainId: number; aclContractAddress: string; kmsContractAddress: string; inputVerifierContractAddress: string; verifyingContractAddressDecryption: string; verifyingContractAddressInputVerification: string };
  /** Creates the accounts. */
  factory: Address;
  /** Zama's list of key epochs. The library does not know its address on BNB Chain yet. */
  protocolConfig: Address;
  /** Time of the chain, in seconds. */
  now: () => number;
}

/** An order is short-lived: whoever kept one that failed can bring it back until then, unless another takes its number. */
const LIFE = 600n;
/** More blocks than BNB Chain makes in that time. */
const SPAN = 2_000n;
/** Gas around the call of an order: the check of the signature and what the account keeps aside. Then the creation of the account. */
const AROUND = 120_000n, CREATION = 1_500_000n;

/** One account: what it signs, and what it reads. An ordinary account brings its orders to the chain. */
export class Account {
  readonly reader: Reader;
  private created = false;
  private next = 0n;
  private constructor(readonly network: Network, readonly address: Address, readonly key: Key) {
    this.reader = new Reader(network, address, key);
  }

  /** The address follows from the key, so it is known before the account exists. */
  static async open(network: Network, key: Key): Promise<Account> {
    const address = (await network.client.readContract({ address: network.factory, abi: accountFactoryAbi, functionName: "accountOf", args: [key.keyHash] })) as Address;
    return new Account(network, address, key);
  }

  /** An account that is not created yet can receive, but it cannot read: nobody can ask it if a permission is its own. */
  exists = async () => (this.created ||= !!(await this.network.client.getCode({ address: this.address })));

  /** An order that does nothing. As a first order, it creates the account. */
  hello = () => this.order(this.address, "0x", 30_000n);

  /** The next order of this account. `gas` is what the call itself may use. */
  async order(target: Address, data: Hex, gas: bigint): Promise<Order> {
    const { client, now } = this.network;
    const known = (await this.exists()) ? ((await client.readContract({ address: this.address, abi: accountAbi, functionName: "nonce" })) as bigint) : 0n;
    return { target, value: 0n, gas, nonce: known > this.next ? known : this.next, deadline: BigInt(now()) + LIFE, data };
  }

  sign = (order: Order) => this.key.sign(hashOrder(this.network.zama.id, this.address, order));

  /** The transaction that carries an order. Anyone can send it. The first one creates the account. */
  carry(order: Order): { to: Address; data: Hex; gas: bigint } {
    const args = [order, this.key.publicKey, this.sign(order)];
    const data = this.created ? encodeFunctionData({ abi: accountAbi, functionName: "execute", args }) : encodeFunctionData({ abi: accountFactoryAbi, functionName: "createAndExecute", args });
    const bytes = BigInt((data.length - 2) / 2), least = 21_000n + 40n * bytes; // the least a transaction with so much data can cost
    const gas = 21_000n + 16n * bytes + AROUND + order.gas + order.gas / 63n + (this.created ? 0n : CREATION);
    return { to: this.created ? this.address : this.network.factory, data, gas: gas > least ? gas : least };
  }

  /**
   * The transaction that carried out this order, whoever sent it, or null. Anyone can copy an order and bring it first: the
   * other transaction then fails, and signing the same thing again would do it twice.
   */
  async landed(order: Order) {
    const { client, zama } = this.network, hash = hashOrder(zama.id, this.address, order);
    for (let tries = 0; tries < 4; tries++, await new Promise((r) => setTimeout(r, 700))) {
      if (!(await client.getCode({ address: this.address }))) continue;
      if (((await client.readContract({ address: this.address, abi: accountAbi, functionName: "nonce" })) as bigint) <= order.nonce) continue;
      const last = await client.getBlockNumber();
      const logs = await client.getContractEvents({ address: this.address, abi: accountAbi, eventName: "Executed", args: { nonce: order.nonce }, fromBlock: last > SPAN ? last - SPAN : 0n, toBlock: last });
      const log = logs.find((l) => (l as unknown as { args: { order: Hex } }).args.order === hash);
      if (log) return client.getTransactionReceipt({ hash: log.transactionHash! });
      if (logs.length) return null; // another order took this number: this one is dead
    }
    return null;
  }

  /** To call once the order has gone through: a node may not count it yet. */
  done(order: Order) {
    this.next = order.nonce + 1n;
    this.created = true;
  }
}

export const accountAbi = accountJson as Abi, accountFactoryAbi = factoryJson as Abi;
const epochAbi = [{ type: "function", name: "getCurrentKmsContextAndEpoch", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }, { type: "uint256" }] }] as const;
const localAbi = [
  { type: "function", name: "persistAllowed", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "getFHEVMExecutorAddress", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "plaintexts", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "uint256" }] },
] as const;
/** What the nodes of Zama give to the check of a signature by a contract. */
export const CHECK_GAS = 250_000n;

/** Decrypts for a post-quantum account, with permits that only its key can sign. */
export class Reader {
  private readonly zama;
  private readonly permits = new Map<string, { until: number; permit: Promise<Permit> }>();
  constructor(private readonly network: Network, private readonly account: Address, private readonly key: Key) {
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
    const z = network.zama;
    const at = (address: string) => ({ address: address as Address });
    const contracts = { acl: at(z.aclContractAddress), inputVerifier: at(z.inputVerifierContractAddress), kmsVerifier: at(z.kmsContractAddress), protocolConfig: at(network.protocolConfig) };
    const gateway = { id: z.gatewayChainId, contracts: { decryption: at(z.verifyingContractAddressDecryption), inputVerification: at(z.verifyingContractAddressInputVerification) } };
    const create = z.id === 31337 ? createFhevmCleartextDecryptClient : createFhevmDecryptClient;
    this.zama = create({ publicClient: network.client, chain: { id: z.id, fhevm: { contracts, relayerUrl: z.relayerUrl, gateway } } as never });
  }

  /** The clear values, in the order asked. They must all belong to one contract. */
  async read(contract: Address, handles: Hex[]): Promise<bigint[]> {
    const { transportKeyPair, signedPermit } = await this.permit(contract);
    if (this.network.zama.id === 31337) return Promise.all(handles.map((handle) => this.readLocally(contract, handle)));
    const clear = await decryptValues(this.zama, { encryptedValues: handles, contractAddress: contract, transportKeyPair, signedPermit }).catch((error) => {
      this.permits.delete(contract); // Zama may have changed its keys since: the next try signs a new permit
      throw error;
    });
    return clear.map((c) => BigInt(c.value as bigint | boolean));
  }

  /** Zama's library cannot use this kind of permit on a local node yet, so the same access rule is asked to the chain here. */
  private async readLocally(contract: Address, handle: Hex): Promise<bigint> {
    const { client, zama } = this.network;
    const acl = { address: zama.aclContractAddress as Address, abi: localAbi } as const;
    const allowed = (who: Address) => client.readContract({ ...acl, functionName: "persistAllowed", args: [handle, who] });
    if (!(await allowed(this.account)) || !(await allowed(contract))) throw Object.assign(new Error("this account may not read this value"), { name: "AclUserDecryptionError" }); // as the library says it
    const executor = await client.readContract({ ...acl, functionName: "getFHEVMExecutorAddress" });
    return client.readContract({ address: executor, abi: localAbi, functionName: "plaintexts", args: [handle] });
  }

  /** One permit per contract, valid for a day. It lives in memory only. */
  private permit(contract: Address) {
    const known = this.permits.get(contract);
    if (known && known.until > this.network.now()) return known.permit;
    const permit = this.sign(contract, 86_400);
    this.permits.set(contract, { until: this.network.now() + 82_800, permit });
    permit.catch(() => this.permits.delete(contract));
    return permit;
  }

  private async sign(contract: Address, seconds: number) {
    const { client, zama, protocolConfig } = this.network;
    const [transportKeyPair, [context, epoch]] = await Promise.all([generateTransportKeyPair(this.zama), client.readContract({ address: protocolConfig, abi: epochAbi, functionName: "getCurrentKmsContextAndEpoch" })]);
    const { publicKey } = await serializeTransportKeyPair(this.zama, { transportKeyPair });
    const message = {
      userAddress: this.account,
      publicKey: publicKey as Hex,
      allowedContracts: [contract],
      startTimestamp: String(Math.floor(this.network.now() / 60) * 60),
      durationSeconds: String(seconds),
      extraData: concat(["0x02", numberToHex(context, { size: 32 }), numberToHex(epoch, { size: 32 })]),
    };
    const eip712 = { domain: { name: "Decryption", version: "1", chainId: BigInt(zama.id), verifyingContract: zama.verifyingContractAddressDecryption as Address }, types: requestTypes, primaryType: "UserDecryptRequestVerification" as const, message };
    const typed = { ...eip712, message: { ...message, startTimestamp: BigInt(message.startTimestamp), durationSeconds: BigInt(seconds) } };
    const request = hashTypedData(typed);
    const struct = hashStruct({ data: typed.message, types: requestTypes, primaryType: "UserDecryptRequestVerification" });
    const signature = concat([struct, this.key.publicKey, this.key.sign(hashReadPermission(zama.id, this.account, request))]);
    const { data: answer } = await client.call({ to: this.account, data: encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature", args: [request, signature] }), gas: CHECK_GAS });
    if (!answer?.startsWith("0x1626ba7e")) throw new Error("the account refuses its own read permission");
    const signedPermit = await parseSignedDecryptionPermit(this.zama, { serializedPermit: { version: 2, eip712, signature, signerAddress: this.account }, transportKeyPair });
    return { transportKeyPair, signedPermit };
  }
}
type Permit = Awaited<ReturnType<Reader["sign"]>>;

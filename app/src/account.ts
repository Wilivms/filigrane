/**
 * The accounts that sign without sending: what they sign, and how they read their amounts. Two contracts take the same
 * orders: contracts/src/account/PostQuantumAccount.sol, with an ML-DSA-65 key, and SignedAccount.sol, with wallets and
 * passkeys. Nothing here gives any power to the ordinary account that carries the orders and pays the gas.
 */
import { createFhevmDecryptClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig } from "@fhevm/sdk/viem";
import { createFhevmCleartextDecryptClient } from "@fhevm/sdk/viem/cleartext";
import { decryptValuesFromPairs, generateTransportKeyPair } from "@fhevm/sdk/actions/decrypt";
import { parseSignedDecryptionPermit, serializeTransportKeyPair } from "@fhevm/sdk/actions/chain";
import { isRefusal } from "./refusal.js";
import { concat, encodeFunctionData, hashStruct, hashTypedData, numberToHex, type Abi, type Address, type Hex, type PublicClient } from "viem";

export interface Order { target: Address; value: bigint; gas: bigint; nonce: bigint; deadline: bigint; data: Hex }
/** One EIP-712 message. A wallet shows its content, the other keys sign its hash. */
export type Typed = Parameters<typeof hashTypedData>[0];
export interface Key {
  publicKey: Hex;
  keyHash: Hex;
  sign: (message: Typed) => Promise<Hex>;
  /** A wallet signs the request of Zama itself, so that its owner can read it. The other keys sign a permission of the account. */
  readable?: boolean;
  /** Each signature asks a person. */
  asks?: boolean;
}
/** One of the two contracts. */
export interface Kind {
  /** Its name in the messages that its keys sign. */
  name: string;
  abi: Abi;
  factoryAbi: Abi;
  /** What the factory wants before an order: the number of the account, if a key can have several. */
  first: readonly bigint[];
  /** Gas around the call of an order: the check of the signature and what the account keeps aside. Then the creation of the account. */
  around: bigint;
  creation: bigint;
}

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

const domain = (kind: Kind, chainId: number, account: Address) => ({ name: kind.name, version: "1", chainId, verifyingContract: account });
export const orderOf = (kind: Kind, chainId: number, account: Address, order: Order) => ({ domain: domain(kind, chainId, account), types: orderTypes, primaryType: "Order", message: { ...order } }) as Typed;
export const permissionOf = (kind: Kind, chainId: number, account: Address, request: Hex) => ({ domain: domain(kind, chainId, account), types: readTypes, primaryType: "ReadPermission", message: { request } }) as Typed;
/** What a new key signs before it joins an account. */
export const joinOf = (kind: Kind, chainId: number, account: Address, keyHash: Hex) => ({ domain: domain(kind, chainId, account), types: { JoinAccount: [{ name: "keyHash", type: "bytes32" }] }, primaryType: "JoinAccount", message: { keyHash } }) as Typed;

export interface Network {
  client: PublicClient;
  /** Zama's addresses on this chain, as its library gives them. */
  zama: { id: number; relayerUrl: string; gatewayChainId: number; aclContractAddress: string; kmsContractAddress: string; inputVerifierContractAddress: string; verifyingContractAddressDecryption: string; verifyingContractAddressInputVerification: string };
  /** Creates the accounts. */
  factory: Address;
  /** Zama's list of key epochs. The library does not know its address on BNB Chain yet. */
  protocolConfig: Address;
  /** What this browser remembers, so that the address of an account is asked once. */
  known?: { get: (key: string) => string | null; set: (key: string, value: string) => void };
  /** Time of the chain, in seconds. */
  now: () => number;
  /** How long an answer of Zama's relayer is waited for, in milliseconds. The library alone would wait for an hour. */
  patience?: number;
}

/** An order is short-lived: whoever kept one that failed can bring it back until then, unless another takes its number. */
const LIFE = 600n;
/** More blocks than BNB Chain makes in that time. */
const SPAN = 2_000n;

const nameOf = (network: Network, kind: Kind, keyHash: Hex) => ["account", network.zama.id, network.factory, keyHash, ...kind.first].join(" ");
/** One account: what it signs, and what it reads. An ordinary account brings its orders to the chain. */
export class Account {
  readonly reader: Reader;
  private created = false;
  private next = 0n;
  private constructor(readonly network: Network, readonly kind: Kind, readonly address: Address, readonly key: Key, readonly firstKeyHash: Hex, /** This browser has opened it before. */ readonly met: boolean) {
    this.reader = new Reader(network, kind, address, key);
  }

  /** The address follows from the key, so it is known before the account exists. */
  static async open(network: Network, kind: Kind, key: Key, firstKeyHash = key.keyHash): Promise<Account> {
    const name = nameOf(network, kind, firstKeyHash), before = network.known?.get(name) as Address | null | undefined;
    const address = before ?? ((await network.client.readContract({ address: network.factory, abi: kind.factoryAbi, functionName: "accountOf", args: [firstKeyHash, ...kind.first] })) as Address);
    if (!before) network.known?.set(name, address);
    return new Account(network, kind, address, key, firstKeyHash, !!before);
  }

  /** To call once a recovery gave another account to this key: this browser opens that one from now on. */
  moved = (address: Address) => this.network.known?.set(nameOf(this.network, this.kind, this.key.keyHash), address);

  /** An account that is not created yet can receive, but it cannot read: nobody can ask it if a permission is its own. */
  exists = async () => (this.created ||= !!(await this.network.client.getCode({ address: this.address })));

  /** An order that does nothing. As a first order, it creates the account. */
  hello = () => this.order(this.address, "0x", 30_000n);

  /** The next order of this account. `gas` is what the call itself may use. */
  async order(target: Address, data: Hex, gas: bigint): Promise<Order> {
    const { client, now } = this.network;
    const known = (await this.exists()) ? ((await client.readContract({ address: this.address, abi: this.kind.abi, functionName: "nonce" })) as bigint) : 0n;
    return { target, value: 0n, gas, nonce: known > this.next ? known : this.next, deadline: BigInt(now()) + LIFE, data };
  }

  sign = (order: Order) => this.key.sign(orderOf(this.kind, this.network.zama.id, this.address, order));

  /** The transaction that carries an order. Anyone can send it. The first one creates the account. */
  async carry(order: Order): Promise<{ to: Address; data: Hex; gas: bigint }> {
    const args = [order, this.key.publicKey, await this.sign(order)];
    const data = this.created ? encodeFunctionData({ abi: this.kind.abi, functionName: "execute", args }) : encodeFunctionData({ abi: this.kind.factoryAbi, functionName: "createAndExecute", args: [...this.kind.first, ...args] });
    const bytes = BigInt((data.length - 2) / 2), least = 21_000n + 40n * bytes; // the least a transaction with so much data can cost
    const gas = 21_000n + 16n * bytes + this.kind.around + order.gas + order.gas / 63n + (this.created ? 0n : this.kind.creation);
    return { to: this.created ? this.address : this.network.factory, data, gas: gas > least ? gas : least };
  }

  /**
   * The transaction that carried out this order, whoever sent it, or null. Anyone can copy an order and bring it first: the
   * other transaction then fails, and signing the same thing again would do it twice.
   */
  async landed(order: Order) {
    const { client, zama } = this.network, hash = hashTypedData(orderOf(this.kind, zama.id, this.address, order));
    for (let tries = 0; tries < 4; tries++, await new Promise((r) => setTimeout(r, 700))) {
      if (!(await client.getCode({ address: this.address }))) continue;
      if (((await client.readContract({ address: this.address, abi: this.kind.abi, functionName: "nonce" })) as bigint) <= order.nonce) continue;
      const last = await client.getBlockNumber();
      const logs = await client.getContractEvents({ address: this.address, abi: this.kind.abi, eventName: "Executed", args: { nonce: order.nonce }, fromBlock: last > SPAN ? last - SPAN : 0n, toBlock: last });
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

const epochAbi = [{ type: "function", name: "getCurrentKmsContextAndEpoch", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }, { type: "uint256" }] }] as const;
const localAbi = [
  { type: "function", name: "persistAllowed", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "isHandleDelegatedForUserDecryption", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }, { type: "address" }, { type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "getFHEVMExecutorAddress", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "plaintexts", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "uint256" }] },
] as const;
/** What the nodes of Zama give to the check of a signature by a contract. */
export const CHECK_GAS = 250_000n;

/** Zama's network takes at most ten contracts in one permit. */
const MOST = 10;
/** Decrypts for one of these accounts, with permits that only its key can sign. */
export class Reader {
  private readonly zama;
  /** The last permit. It covers every contract asked so far, so that a person signs as rarely as possible. It lives in memory only. */
  private last: { until: number; contracts: Address[]; permit: Promise<Permit> } | null = null;
  private failures = 0;
  constructor(private readonly network: Network, private readonly kind: Kind, private readonly account: Address, private readonly key: Key) {
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
    const z = network.zama;
    const at = (address: string) => ({ address: address as Address });
    const contracts = { acl: at(z.aclContractAddress), inputVerifier: at(z.inputVerifierContractAddress), kmsVerifier: at(z.kmsContractAddress), protocolConfig: at(network.protocolConfig) };
    const gateway = { id: z.gatewayChainId, contracts: { decryption: at(z.verifyingContractAddressDecryption), inputVerification: at(z.verifyingContractAddressInputVerification) } };
    const create = z.id === 31337 ? createFhevmCleartextDecryptClient : createFhevmDecryptClient;
    this.zama = create({ publicClient: network.client, chain: { id: z.id, fhevm: { contracts, relayerUrl: z.relayerUrl, gateway } } as never });
  }

  /** The clear values, in the order asked. `owner` is the account that gave its right to read to this one, if it is not its own value. */
  async read(items: { contract: Address; handle: Hex }[], owner?: Address): Promise<bigint[]> {
    const contracts = [...new Set(items.map((i) => i.contract))];
    if (contracts.length > MOST) { // the values of the first ten, then the others
      const first = new Set(contracts.slice(0, MOST)), values = new Map<Hex, bigint>();
      for (const some of [items.filter((i) => first.has(i.contract)), items.filter((i) => !first.has(i.contract))]) (await this.read(some, owner)).forEach((v, n) => values.set(some[n]!.handle, v));
      return items.map((i) => values.get(i.handle)!);
    }
    const { transportKeyPair, signedPermit, request, signature } = await this.permit(contracts);
    // Zama's nodes ask the account again at each reading, so that a key that was replaced reads nothing more. So does a local node.
    if (this.network.zama.id === 31337) {
      await this.accepted(request, signature);
      return Promise.all(items.map((i) => this.readLocally(i.contract, i.handle, owner)));
    }
    const pairs = items.map((i) => ({ encryptedValue: i.handle, contractAddress: i.contract, ...(owner && { ownerAddress: owner }) }));
    const clear = await decryptValuesFromPairs(this.zama, { pairs, transportKeyPair, signedPermit, options: { timeout: this.network.patience ?? 180_000 } }).catch((error) => {
      // Zama may have changed its keys since. A person is not asked to sign again for a server that does not answer once.
      if (!isRefusal(error) && ++this.failures >= (this.key.asks ? 3 : 1)) { this.last = null; this.failures = 0; }
      throw error;
    });
    this.failures = 0;
    return clear.map((c) => BigInt(c.value as bigint | boolean));
  }

  /** Zama's library cannot use this kind of permit on a local node yet, so the same access rule is asked to the chain here. */
  private async readLocally(contract: Address, handle: Hex, owner = this.account): Promise<bigint> {
    const { client, zama } = this.network;
    const acl = { address: zama.aclContractAddress as Address, abi: localAbi } as const;
    const allowed = (who: Address) => client.readContract({ ...acl, functionName: "persistAllowed", args: [handle, who] });
    const given = owner === this.account || (await client.readContract({ ...acl, functionName: "isHandleDelegatedForUserDecryption", args: [owner, this.account, contract, handle] }));
    if (!given || !(await allowed(owner)) || !(await allowed(contract))) throw Object.assign(new Error("this account may not read this value"), { name: "AclUserDecryptionError" }); // as the library says it
    const executor = await client.readContract({ ...acl, functionName: "getFHEVMExecutorAddress" });
    return client.readContract({ address: executor, abi: localAbi, functionName: "plaintexts", args: [handle] });
  }

  /** A permit for these contracts, valid for a day. */
  private permit(wanted: Address[]) {
    const { last } = this, now = this.network.now();
    if (last && last.until > now && wanted.every((c) => last.contracts.includes(c))) return last.permit;
    const contracts = [...new Set([...wanted, ...(last?.contracts ?? [])])].slice(0, MOST), permit = this.sign(contracts, 86_400);
    const made = (this.last = { until: now + 82_800, contracts, permit });
    permit.catch(() => { if (this.last === made) this.last = null; });
    return permit;
  }

  private async sign(contracts: Address[], seconds: number) {
    const { client, zama, protocolConfig } = this.network;
    const [transportKeyPair, [context, epoch]] = await Promise.all([generateTransportKeyPair(this.zama), client.readContract({ address: protocolConfig, abi: epochAbi, functionName: "getCurrentKmsContextAndEpoch" })]);
    const { publicKey } = await serializeTransportKeyPair(this.zama, { transportKeyPair });
    const message = {
      userAddress: this.account,
      publicKey: publicKey as Hex,
      allowedContracts: contracts,
      startTimestamp: String(Math.floor(this.network.now() / 60) * 60),
      durationSeconds: String(seconds),
      extraData: concat(["0x02", numberToHex(context, { size: 32 }), numberToHex(epoch, { size: 32 })]),
    };
    const eip712 = { domain: { name: "Decryption", version: "1", chainId: BigInt(zama.id), verifyingContract: zama.verifyingContractAddressDecryption as Address }, types: requestTypes, primaryType: "UserDecryptRequestVerification" as const, message };
    const typed = { ...eip712, message: { ...message, startTimestamp: BigInt(message.startTimestamp), durationSeconds: BigInt(seconds) } };
    const request = hashTypedData(typed);
    const struct = hashStruct({ data: typed.message, types: requestTypes, primaryType: "UserDecryptRequestVerification" });
    const signature = concat([struct, this.key.publicKey, await this.key.sign(this.key.readable ? (typed as Typed) : permissionOf(this.kind, zama.id, this.account, request))]);
    await this.accepted(request, signature);
    const signedPermit = await parseSignedDecryptionPermit(this.zama, { serializedPermit: { version: 2, eip712, signature, signerAddress: this.account }, transportKeyPair });
    return { transportKeyPair, signedPermit, request, signature };
  }

  private async accepted(request: Hex, signature: Hex) {
    const { data: answer } = await this.network.client.call({ to: this.account, data: encodeFunctionData({ abi: this.kind.abi, functionName: "isValidSignature", args: [request, signature] }), gas: CHECK_GAS });
    if (!answer?.startsWith("0x1626ba7e")) throw new Error("the account refuses its own read permission");
  }
}
type Permit = Awaited<ReturnType<Reader["sign"]>>;

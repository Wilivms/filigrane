/**
 * An actor of the scripts whose account is contracts/src/account/PostQuantumAccount.sol. It has the methods of an ordinary
 * actor, so the same steps can be run by both. An ordinary actor carries its orders and pays the gas.
 */
import { existsSync, readFileSync } from "node:fs";
import "./zama-v2.js"; // before the library is loaded
import { encodeFunctionData, type Abi, type Address, type Hex, type TransactionReceipt } from "viem";
import type { Key, Order, Reader } from "../../app/src/postquantum.js";
import { abi, chainId, client, local, now, view, zamaChain, type Actor, type Handle } from "./chain.js";
import { path } from "./paths.js";

export const pq = await import("../../app/src/postquantum.js");
const FILE = path(`deployments/accounts-${chainId}.json`);
if (!existsSync(FILE)) throw new Error("deploy the accounts first: npm run accounts");
export const accounts: { factory: Address; protocolConfig: Address } = JSON.parse(readFileSync(FILE, "utf8"));
export const accountAbi = abi("PostQuantumAccount");
export const accountFactoryAbi = abi("PostQuantumAccountFactory");

/** An order is short-lived: if it fails or gets lost, nobody can bring it much later. */
const LIFE = 600n;

export class PostQuantumActor {
  private constructor(
    readonly name: string,
    /** Pays the gas. It has no power over the account. */
    readonly carrier: Actor,
    readonly address: Address,
    readonly key: Key,
    private readonly reader: Reader,
  ) {}

  static async open(name: string, carrier: Actor, seed: Hex): Promise<PostQuantumActor> {
    const real = pq.keyFrom(seed);
    const key = local ? pq.standIn(real) : real;
    const address = await view<Address>(accounts.factory, accountFactoryAbi, "accountOf", [key.keyHash]);
    let time = await now();
    const started = Date.now();
    const reader = new pq.Reader({ client: client as never, zama: zamaChain as never, protocolConfig: accounts.protocolConfig }, address, key, () => time + Math.floor((Date.now() - started) / 1000));
    return new PostQuantumActor(name, carrier, address, key, reader);
  }

  /** The carrier encrypts for the account: the network ties the amounts to the account, not to who sends them. */
  encrypt = (contract: Address, ...values: bigint[]) => this.carrier.encryptFor(this.address, contract, ...values);

  async order(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = []): Promise<Order> {
    const [gas, code] = await Promise.all([
      client.estimateContractGas({ address, abi: contractAbi, functionName, args, account: this.address } as never),
      client.getCode({ address: this.address }),
    ]);
    const nonce = code ? await view<bigint>(this.address, accountAbi, "nonce") : 0n;
    const data = encodeFunctionData({ abi: contractAbi, functionName, args } as never);
    return { target: address, value: 0n, gas: (gas * 12n) / 10n, nonce, deadline: BigInt(await now()) + LIFE, data };
  }

  sign = (order: Order) => this.key.sign(pq.hashOrder(chainId, this.address, order));

  /** The first order creates the account. */
  async send(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = [], patience?: number): Promise<TransactionReceipt> {
    const order = await this.order(address, contractAbi, functionName, args);
    const signed = [order, this.key.publicKey, this.sign(order)];
    const created = await client.getCode({ address: this.address });
    if (created) return this.carrier.send(this.address, accountAbi, "execute", signed, patience);
    return this.carrier.send(accounts.factory, accountFactoryAbi, "createAndExecute", signed, patience);
  }

  read = (contract: Address, ...handles: Handle[]): Promise<bigint[]> => this.reader.read(contract, handles);
}

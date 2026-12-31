/**
 * An actor of the scripts whose account is contracts/src/account/PostQuantumAccount.sol, or SignedAccount.sol. It has the methods of an ordinary
 * actor, so the same steps can be run by both. An ordinary actor carries its orders and pays the gas.
 */
import { existsSync, readFileSync } from "node:fs";
import "./zama-v2.js"; // before the library is loaded
import { encodeFunctionData, type Abi, type Address, type Hex, type TransactionReceipt } from "viem";
import type { Account, Key, Kind, Order } from "../../app/src/account.js";
import type { LocalAccount } from "viem";
import { chainId, client, local, now, zamaChain, type Actor, type Handle } from "./chain.js";
import { path } from "./paths.js";

export const pq = await import("../../app/src/postquantum.js");
export const signed = await import("../../app/src/signed.js");
export const signing = await import("../../app/src/account.js");
const FILE = path(`deployments/accounts-${chainId}.json`);
if (!existsSync(FILE)) throw new Error("deploy the accounts first: npm run accounts");
export const accounts: { factory: Address; protocolConfig: Address; signed?: { factory: Address } } = JSON.parse(readFileSync(FILE, "utf8"));

export class PostQuantumActor {
  private constructor(
    readonly name: string,
    /** Pays the gas. It has no power over the account. */
    readonly carrier: Actor,
    readonly account: Account,
  ) {}

  static open = (name: string, carrier: Actor, seed: Hex) => PostQuantumActor.with(name, carrier, accounts.factory, pq.KIND, pq.keyFrom(seed, local));

  /** The account of a wallet that signs without sending. `owner` plays the wallet. */
  static openWallet(name: string, carrier: Actor, owner: LocalAccount) {
    const wallet = { request: async ({ params }: { params?: unknown }) => owner.signTypedData(JSON.parse((params as [string, string])[1])) };
    return PostQuantumActor.with(name, carrier, accounts.signed!.factory, signed.kind(1n), signed.walletKey(wallet, owner.address));
  }

  private static async with(name: string, carrier: Actor, factory: Address, kind: Kind, key: Key): Promise<PostQuantumActor> {
    const time = await now(), started = Date.now();
    const network = { ...accounts, factory, client: client as never, zama: zamaChain as never, now: () => time + Math.floor((Date.now() - started) / 1000) };
    return new PostQuantumActor(name, carrier, await signing.Account.open(network, kind, key));
  }

  get address(): Address {
    return this.account.address;
  }

  /** The carrier encrypts for the account: the network ties the amounts to the account, not to who sends them. */
  encrypt = (contract: Address, ...values: bigint[]) => this.carrier.encryptFor(this.address, contract, ...values);

  async order(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = []): Promise<Order> {
    const call = { address, abi: contractAbi, functionName, args } as const;
    const gas = await client.estimateContractGas({ ...call, account: this.address } as never);
    return this.account.order(address, encodeFunctionData(call as never), (gas * 12n) / 10n);
  }

  /** The first order creates the account. */
  async send(address: Address, contractAbi: Abi, functionName: string, args: unknown[] = [], patience?: number): Promise<TransactionReceipt> {
    return this.bring(functionName, await this.order(address, contractAbi, functionName, args), patience);
  }

  /** The transaction of the carrier can fail because someone else brought the same order first. */
  async bring(name: string, order: Order, patience?: number): Promise<TransactionReceipt> {
    const receipt = await this.carrier.sendRaw(name, await this.account.carry(order), patience).catch(async (error) => {
      const found = await this.account.landed(order).catch(() => null);
      if (!found) throw error;
      return found;
    });
    this.account.done(order);
    return receipt;
  }

  /** An account that has given no order yet is created first: only an account that exists can say that a permission is its own. */
  async read(contract: Address, ...handles: Handle[]): Promise<bigint[]> {
    if (!(await this.account.exists())) {
      await this.bring("create the account", await this.account.hello());
    }
    return this.account.reader.read(handles.map((handle) => ({ contract, handle })));
  }
}

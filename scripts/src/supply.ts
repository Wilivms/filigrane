/** What a test account needs before it can act: gas, test dollars, and the right given to a vault to move a token. */
import { parseEther, type Abi, type Address, type Hex } from "viem";
import { abi, client, deployment, local, now, view, type Actor } from "./chain.js";

/** An ordinary or a post-quantum actor. */
export type Seat = Pick<Actor, "name" | "address" | "encrypt" | "send" | "read">;

const cash: Address = deployment.factories.demo.cash;
export const assetAbi = abi("TestAsset");
const wrapperAbi = abi("ERC7984ERC20Wrapper");
const erc20Abi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

/** Fills the account up again when half of its gas is spent. */
export async function giveGas(from: Actor, to: Actor, amount = local ? "1" : "0.001"): Promise<Hex | null> {
  const wanted = parseEther(amount);
  const balance = await client.getBalance({ address: to.address });
  if (balance >= wanted / 2n) return null;
  return (await from.transfer(to.address, wanted - balance)).transactionHash;
}

/** Mints and wraps are public. Everyone gets the same round sum, so that it says nothing about the secret amount that follows. */
export const ROUND_CASH = 1_000_000n * 10n ** 6n;
export const ROUND_ASSET = 10n ** 11n;
export type Seen = (step: string, hash: Hex) => void;

/** More than `amount`, always the same sum. A direct mint locally. On testnet, Zama's mock dollar (1 million at most per call) is minted, then wrapped. */
export async function giveCash(actor: Seat, amount: bigint, seen: Seen = () => {}): Promise<void> {
  if (amount >= ROUND_CASH) throw new Error("not less than one million test dollars at once");
  const send = async (step: string, to: Address, code: Abi, name: string, args: unknown[]) => seen(step, (await actor.send(to, code, name, args)).transactionHash);
  if (local) return send("get cash", cash, assetAbi, "mint", [actor.address, ROUND_CASH]);
  const underlying = await view<Address>(cash, wrapperAbi, "underlying");
  await send("get test dollars", underlying, erc20Abi as never, "mint", [actor.address, ROUND_CASH]);
  await send("let the wrapper take them", underlying, erc20Abi as never, "approve", [cash, ROUND_CASH]);
  await send("wrap test dollars into cUSDC", cash, wrapperAbi, "wrap", [actor.address, ROUND_CASH]);
}

/** Test collateral, more than `amount`, always the same sum. */
export async function giveAsset(actor: Seat, token: Address, amount: bigint, seen: Seen = () => {}): Promise<void> {
  if (amount >= ROUND_ASSET) throw new Error("not less test collateral than one round sum");
  seen("get test collateral", (await actor.send(token, assetAbi, "mint", [actor.address, ROUND_ASSET])).transactionHash);
}

export async function approve(actor: Seat, token: Address, vault: Address, days = 7): Promise<Hex> {
  return (await actor.send(token, assetAbi, "setOperator", [vault, (await now()) + days * 86_400])).transactionHash;
}

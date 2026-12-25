/** What a test account needs before it can act: gas, test dollars, and the right given to a vault to move a token. */
import { parseEther, type Address, type Hex } from "viem";
import { abi, client, confirm, deployment, local, now, view, type Actor } from "./chain.js";

const cash: Address = deployment.factories.demo.cash;
export const assetAbi = abi("TestAsset");
const wrapperAbi = abi("ERC7984ERC20Wrapper");
const erc20Abi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

/** Fills the account up again when half of its gas is spent. */
export async function giveGas(from: Actor, to: Actor): Promise<Hex | null> {
  const wanted = parseEther(local ? "1" : "0.004");
  const balance = await client.getBalance({ address: to.address });
  if (balance >= wanted / 2n) return null;
  const hash = await from.wallet.sendTransaction({ to: to.address, value: wanted - balance });
  await confirm(hash);
  return hash;
}

/** A direct mint locally. On testnet, Zama's mock dollar (1 million at most per call) is minted, then wrapped. */
export async function giveCash(actor: Actor, amount: bigint): Promise<Hex> {
  if (local) return (await actor.send(cash, assetAbi, "mint", [actor.address, amount])).transactionHash;
  const underlying = await view<Address>(cash, wrapperAbi, "underlying");
  await actor.send(underlying, erc20Abi as never, "mint", [actor.address, amount]);
  await actor.send(underlying, erc20Abi as never, "approve", [cash, amount]);
  return (await actor.send(cash, wrapperAbi, "wrap", [actor.address, amount])).transactionHash;
}

export async function approve(actor: Actor, token: Address, vault: Address, days = 7): Promise<Hex> {
  return (await actor.send(token, assetAbi, "setOperator", [vault, (await now()) + days * 86_400])).transactionHash;
}

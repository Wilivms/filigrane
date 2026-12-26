/** Local tests only: a visitor who opens a vault, borrows, misses the due date, and leaves the sale without a bid. */
import type { Address } from "viem";
import { abi, Actor, deployment, events, now, vaultAbi, view, waitUntil } from "./chain.js";
import { crankAll, Rank, State, type Visit } from "./crank.js";
import { operator } from "./demo.js";
import { approve, giveAsset, giveCash, giveGas } from "./supply.js";

const factory = deployment.factories.demo;

export async function openVault(index: number) {
  const fund = new Actor("visitor", index);
  await giveGas(operator, fund);
  const receipt = await fund.send(factory.address, abi("FiligraneFactory"), "createVault", [false]);
  return { fund, vault: events(receipt, factory.address, abi("FiligraneFactory"))[0]!.args.vault as Address };
}

/** A vault with one bitcoin and one loan of 5,000 dollars. Its last operation is the loan. */
export async function openLoan(index: number, seconds: number) {
  const { fund, vault } = await openVault(index);
  const lender = new Actor("visitor as lender", index + 1);
  await giveGas(operator, lender);
  const { token } = factory.assets[0];
  await giveAsset(fund, token, 10n ** 8n);
  await approve(fund, token, vault);
  await fund.send(vault, vaultAbi, "deposit", [0, ...(await fund.encrypt(vault, 10n ** 8n))]);
  const due = (await now()) + seconds;
  await fund.send(vault, vaultAbi, "proposeTerms", [Rank.Senior, lender.address, 0, due, ...(await fund.encrypt(vault, 100n))]);
  await giveCash(lender, 10_000n * 10n ** 6n);
  await approve(lender, factory.cash, vault);
  await lender.send(vault, vaultAbi, "lend", [0, ...(await lender.encrypt(vault, 5_000n * 10n ** 6n))]);
  return { fund, lender, vault, due };
}

export async function abandonSale(index: number, crank: Actor, visit: Visit): Promise<Address> {
  const { lender, vault, due } = await openLoan(index, 300);
  await waitUntil(due + factory.delays.grace + 1);
  await lender.send(vault, vaultAbi, "confirmOverdue", [Rank.Senior]);
  await crankAll(crank, [vault], () => visit);
  if ((await view<State>(vault, vaultAbi, "state")) !== State.ForSale) throw new Error("the sale did not open");
  return vault;
}

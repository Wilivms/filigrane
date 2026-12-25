/** Leaves an open vault with loans, waiting offers and a vote, plus a vault for sale: what the site shows first. */
import { type Address } from "viem";
import { abi, Actor, client, deployment, events, now, vaultAbi, view, waitUntil } from "./chain.js";
import { crankVault, Rank, State } from "./crank.js";
const factory = deployment.factories.demo, cash: Address = factory.cash, F = abi("FiligraneFactory"), A = abi("TestAsset"), S = abi("ShockFeed");
const op = new Actor("operator", 0), seniors = [2, 3, 4, 5, 6].map((i) => new Actor("senior", i)), outsider = new Actor("outside", 7), bidder = new Actor("bidder", 8);
const gas = async (a: Actor) => { const hash = await op.wallet.sendTransaction({ to: a.address, value: 10n ** 18n }); await client.waitForTransactionReceipt({ hash }); };
const shock = async (b: number) => { for (const f of deployment.shockFeeds) await op.send(f.address, S, "setShock", [b]); };
async function vaultFor(index: number, scale: bigint) {
  const fund = new Actor("fund", index); await gas(fund);
  const r = await fund.send(factory.address, F, "createVault"), v = events(r, factory.address, F)[0]!.args.vault as Address;
  for (const [i, n] of [[0, 4n * 10n ** 8n], [1, 100n * 10n ** 6n], [2, 300n * 10n ** 6n]] as const) { const t = factory.assets[i].token; await fund.send(t, A, "mint", [fund.address, n * scale]); await fund.send(t, A, "setOperator", [v, (await now()) + 9e6]); await fund.send(v, vaultAbi, "deposit", [i, ...(await fund.encrypt(v, n * scale))]); }
  const start = await now();
  const propose = async (rank: Rank, l: Actor, days: number, bps: bigint) => { const r = await fund.send(v, vaultAbi, "proposeTerms", [rank, l.address, 0, start + days * 86400, ...(await fund.encrypt(v, bps))]); return events(r, v, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId; };
  const lend = async (l: Actor, k: bigint, rank = Rank.Senior, days = 42, bps = 200n) => { const n = k * 10n ** 9n, id = await propose(rank, l, days, bps); await l.send(cash, A, "mint", [l.address, n + 60n * 10n ** 9n]); await l.send(cash, A, "setOperator", [v, (await now()) + 9e6]); await l.send(v, vaultAbi, rank === Rank.Senior ? "lend" : "register", [id, ...(await l.encrypt(v, n))]); };
  return { fund, v, propose, lend };
}
for (const a of [...seniors, outsider, bidder]) await gas(a);
await shock(10_000);
const open = await vaultFor(500, 2n);
for (const l of seniors) await open.lend(l, 90n);
await open.lend(outsider, 120n, Rank.Junior, 30, 450n);
await open.propose(Rank.Senior, seniors[0]!, 42, 180n);
const sale = await vaultFor(501, 1n);
for (const l of seniors.slice(0, 4)) await sale.lend(l, 60n);
await shock(5_000);
await seniors[0]!.send(sale.v, vaultAbi, "reportShortfall");
for (let n = 0; n < 9; n++) { await crankVault(op, sale.v); const [at] = await view<[number]>(sale.v, vaultAbi, "alarm"); if (at) { await waitUntil(at + factory.delays.grace + 1); break; } }
await seniors[0]!.send(sale.v, vaultAbi, "confirmShortfall");
while ((await view<State>(sale.v, vaultAbi, "state")) !== State.ForSale) await crankVault(op, sale.v);
await shock(10_000);
await seniors[1]!.send(sale.v, vaultAbi, "inviteBidder", [bidder.address]); await seniors[2]!.send(sale.v, vaultAbi, "inviteBidder", [seniors[0]!.address]);
await bidder.send(cash, A, "mint", [bidder.address, 460n * 10n ** 9n]); await bidder.send(cash, A, "setOperator", [sale.v, (await now()) + 9e6]); await bidder.send(sale.v, vaultAbi, "bid", await bidder.encrypt(sale.v, 455n * 10n ** 9n));
const calm = await vaultFor(502, 1n);
await calm.lend(outsider, 40n, Rank.Junior, 30, 300n);
await calm.propose(Rank.Senior, seniors[0]!, 60, 210n);
await open.fund.send(open.v, vaultAbi, "requestException", [5, (await now()) + 7 * 86400, ...(await open.fund.encrypt(open.v, 100n))]);
console.log(JSON.stringify({ open: open.v, sale: sale.v, fund: open.fund.address, lender: seniors[0]!.address }));
process.exit(0);

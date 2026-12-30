/**
 * One vault whose fund and first lender are post-quantum accounts, with an ordinary lender beside them. Every order is
 * signed with ML-DSA-65 and checked by the chain, and every amount is decrypted with a permit signed with ML-DSA-65.
 *
 *   npm run postquantum               on BSC testnet, with the real verifier
 *   CHAIN_ID=31337 npm run postquantum   on a local node, with a stand-in that proves nothing about signatures
 *
 * The transactions are written to deployments/postquantum-<chain>.json.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { BaseError, encodeFunctionData, hashTypedData, hexToBytes, keccak256, stringToHex, toHex, type Abi, type Address, type Hex } from "viem";
import { abi, Actor, chainId, client, deployment, events, local, now, vaultAbi, view, type Handle } from "./chain.js";
import { path } from "./paths.js";
import { accounts, PostQuantumActor, pq, signing } from "./pq-actor.js";
import { seedOf } from "./pq-seed.js";
import * as supply from "./supply.js";

const factory = deployment.factories.demo;
const factoryAbi = abi("FiligraneFactory");
const cash: Address = factory.cash;
const token: Address = factory.assets[0].token;
const [DONE, NOT_COVERED] = [1n, 2n];
const USD = 10n ** 6n;

const operator = new Actor("operator", 0);
const log: { step: string; by: string; hash: Hex; gas: number; result?: string }[] = [];
const secrets: { what: string; amount: string }[] = [];
const FILE = path(`deployments/postquantum-${chainId}.json`);
const record: Record<string, unknown> = { chainId, accountFactory: accounts.factory };
const save = () => writeFileSync(FILE, JSON.stringify({ ...record, secrets, transactions: log }, null, 2) + "\n");

async function note(step: string, by: string, hash: Hex, result?: string) {
  const { gasUsed } = await client.getTransactionReceipt({ hash });
  log.push({ step, by, hash, gas: Number(gasUsed), ...(result ? { result } : {}) });
  save();
  console.log(`  ${step} (${by})${result ? ` -> ${result}` : ""}  ${gasUsed} gas  ${hash}`);
}

const secretOf = (index: number) => seedOf(process.env.TESTNET_MNEMONIC!, index);

// A recording only proves something about the code that is really there.
const { deployedBytecode } = JSON.parse(readFileSync(path("contracts/out/PostQuantumAccountFactory.sol/PostQuantumAccountFactory.json"), "utf8"));
assert.equal(await client.getCode({ address: accounts.factory }), deployedBytecode.object, "the factory on this chain is not the one of this source: run npm run accounts");

/** Two unused seats in a row. A fund has one vault for life, so each run takes new accounts. */
async function seats() {
  for (let i = 5_000; ; i += 2) {
    const fund = await PostQuantumActor.open("post-quantum fund", new Actor("carrier of the fund", i), secretOf(i));
    if (await client.getCode({ address: fund.address })) continue;
    return { fund, lender: await PostQuantumActor.open("post-quantum lender", new Actor("carrier of the lender", i + 1), secretOf(i + 1)) };
  }
}

const { fund, lender } = await seats();
const ordinary = new Actor("ordinary lender", 2);
console.log("fund", fund.address, "lender", lender.address);
Object.assign(record, { fund: fund.address, lender: lender.address, ordinaryLender: ordinary.address });
assert.notEqual(fund.account.key.publicKey, lender.account.key.publicKey);
assert.notEqual(fund.carrier.address, lender.carrier.address);

for (const [actor, amount] of [[fund.carrier, "0.0025"], [lender.carrier, "0.002"], [ordinary, "0.001"]] as const) {
  const hash = await supply.giveGas(operator, actor, local ? "1" : amount);
  if (hash) await note(`gas for the ${actor.name}`, operator.name, hash);
}

const seen = (by: string) => (step: string, hash: Hex) => note(step, by, hash) as unknown as void;
const created = await fund.send(factory.address, factoryAbi, "createVault", [true]);
const vault = events(created, factory.address, factoryAbi)[0]!.args.vault as Address;
record.vault = vault;
await note("first order: the account and its vault", fund.name, created.transactionHash, vault);

/** An encrypted operation, and what really happened, decrypted by the one who did it. */
async function operate(actor: supply.Seat, step: string, name: string, args: unknown[], amount: bigint, expected: bigint) {
  secrets.push({ what: step, amount: amount.toString() });
  const receipt = await actor.send(vault, vaultAbi, name, [...args, ...(await actor.encrypt(vault, amount))]);
  const recorded = events(receipt, vault, vaultAbi).find((e) => e.name === "OperationRecorded")!;
  const [moved, outcome] = await actor.read(vault, recorded.args.amount, recorded.args.outcome);
  await note(step, actor.name, receipt.transactionHash, `${outcome === DONE ? "done" : "refused"}, moved ${moved}`);
  assert.equal(outcome, expected, step);
  assert.equal(moved, expected === DONE ? amount : 0n, step);
}
const due = (await now()) + 30 * 86_400;
const propose = async (to: supply.Seat) => {
  secrets.push({ what: "interest", amount: "215" });
  const receipt = await fund.send(vault, vaultAbi, "proposeTerms", [0, to.address, 0, due, ...(await fund.encrypt(vault, 215n))]);
  await note(`offer to the ${to.name}`, fund.name, receipt.transactionHash);
  return events(receipt, vault, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId as bigint;
};
const claimOf = async (who: Address) => (await view<{ claim: Handle }>(vault, vaultAbi, "position", [0, who])).claim;

const held = 10n ** 8n;
await supply.giveAsset(fund, token, held, seen(fund.name));
await note("let the vault move the token", fund.name, await supply.approve(fund, token, vault));
await operate(fund, "pledge", "deposit", [0], held, DONE);

const [price] = await view<[bigint, boolean]>(vault, vaultAbi, "priceOf", [0]);
const worth = (held * price) / 10n ** 9n;
// Sums that no other number of these transactions can equal by chance.
const [loan, tooMuch, small] = [(worth * 30n) / 100n + 137n, (worth * 70n) / 100n + 149n, (worth * 10n) / 100n + 151n];
assert(small > USD);
for (const [actor, by] of [[lender, lender.name], [ordinary, ordinary.name]] as const) {
  await supply.giveCash(actor, loan + tooMuch, seen(by));
  await note("let the vault move the cash", by, await supply.approve(actor, cash, vault));
}
await operate(lender, "loan accepted", "lend", [await propose(lender)], loan, DONE);
if (!local) console.log("\n  Zama's network decrypted a loan for a contract account, on an ML-DSA-65 signature.\n");
await operate(lender, "loan refused", "lend", [await propose(lender)], tooMuch, NOT_COVERED);
await operate(ordinary, "loan of an ordinary lender", "lend", [await propose(ordinary)], small, DONE);

// Each reads its own amounts, and nobody reads those of a rival.
const interest = (x: bigint) => x + (x * 215n) / 10_000n;
const [mine, theirs] = [await claimOf(lender.address), await claimOf(ordinary.address)];
assert.equal((await lender.read(vault, mine))[0], interest(loan));
assert.equal((await ordinary.read(vault, theirs))[0], interest(small));
assert.deepEqual(await fund.read(vault, mine, theirs), [interest(loan), interest(small)], "the fund reads what it owes");
await assert.rejects(lender.read(vault, theirs), "a rival is not read");
await assert.rejects(ordinary.sdk.decryption.decryptValues([{ encryptedValue: mine, contractAddress: vault }]), "nor the other way");

// The verifier of the chain, asked with orders that must be refused. Nothing is sent.
const reason = async (to: Address, code: Abi, name: string, args: unknown[]) => {
  try {
    await client.call({ to, data: encodeFunctionData({ abi: code, functionName: name, args } as never), account: operator.address });
    return "accepted";
  } catch (error) {
    const data = (error as BaseError).walk((e) => typeof (e as { data?: unknown }).data === "string") as { data?: Hex } | null;
    return data?.data?.slice(0, 10) ?? "?";
  }
};
const order = await lender.order(cash, supply.assetAbi, "setOperator", [vault, 0]);
const good = await lender.account.sign(order);
const flipped = toHex(hexToBytes(good).map((b, i) => (i === 2_000 ? b ^ 1 : b)));
const wrongSignature = keccak256(stringToHex("WrongSignature()")).slice(0, 10);
const ask = (o: object, key: Hex, signature: Hex) => reason(lender.address, pq.KIND.abi, "execute", [o, key, signature]);
assert.equal(await ask(order, lender.account.key.publicKey, good), "accepted", "the real verifier accepts the order");
for (const [what, answer] of [
  ["one bit of the signature", await ask(order, lender.account.key.publicKey, flipped)],
  ["another target", await ask({ ...order, target: vault }, lender.account.key.publicKey, good)],
  ["another gas", await ask({ ...order, gas: order.gas - 1n }, lender.account.key.publicKey, good)],
  ["the key of another account", await ask(order, fund.account.key.publicKey, await fund.account.sign(order))],
  ["a shorter signature", await ask(order, lender.account.key.publicKey, good.slice(0, -2) as Hex)],
  ["a read permission used as an order", await ask(order, lender.account.key.publicKey, await lender.account.key.sign(signing.permissionOf(pq.KIND, chainId, lender.address, hashTypedData(signing.orderOf(pq.KIND, chainId, lender.address, order)))))],
]) {
  assert.equal(answer, wrongSignature, what);
  console.log(`  refused by the chain: ${what}`);
}

// Anyone can bring an order. Here a stranger brings it first: the transaction of the usual carrier fails, and the client finds
// that the order was carried out, instead of signing it again.
const early = await fund.order(cash, supply.assetAbi, "setOperator", [vault, due]), before = early.nonce;
const stranger = await operator.sendRaw("an order brought by a stranger", await fund.account.carry(early));
assert.equal((await fund.bring("setOperator", early)).transactionHash, stranger.transactionHash, "the client finds the order that a stranger brought");
assert.equal(await client.readContract({ address: fund.address, abi: pq.KIND.abi, functionName: "nonce" }), before + 1n, "carried out once");
await note("let the vault move the cash, brought by a stranger", fund.name, stranger.transactionHash);
await operate(fund, "repay the ordinary lender", "repay", [0, ordinary.address], interest(small), DONE);
save();
console.log(`\nEvery check passed: ${log.length} transactions.`);
process.exit(0);

/**
 * Shows the guardian at work: a lender leaves its computer, prices fall, and the guardian does the rest alone, through Nym.
 *
 *   npm run guardian:proof                 on BSC testnet, about 25 minutes
 *   CHAIN_ID=31337 npm run guardian:proof  on a local node, without Nym
 *
 * The lender is an account that signs without sending. It gives a reading key and a guard key, and never acts again. This
 * program plays the others: the fund, a second lender, the prices and the buyer. Everything is written to deployments/guardian-<chain>.json.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createPublicClient, http, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { abi, Actor, chainId, client, deployment, events, local, now, sleep, vaultAbi, view, waitUntil, zamaChain, type Handle } from "./chain.js";
import { crankVault, Rank, State, type Position } from "./crank.js";
import { path } from "./paths.js";
import { accounts, PostQuantumActor } from "./pq-actor.js";
import * as supply from "./supply.js";
import { DEFAULTS, Power } from "./guardian/rules.js";

const factory = deployment.factories.demo, cash: Address = factory.cash, factoryAbi = abi("FiligraneFactory");
const FOLDER = path(`.context/guardian-${chainId}`), TRAFFIC = `${FOLDER}/traffic.json`, every = local ? 3 : 60;
const steps: { step: string; by: string; hash?: Hex; at: number }[] = [];
const note = async (step: string, by: string, hash?: Hex) => { steps.push({ step, by, ...(hash ? { hash } : {}), at: await now() }); console.log(`  ${step} (${by})  ${hash ?? ""}`); };
const send = async (actor: supply.Seat, step: string, to: Address, code: ReturnType<typeof abi>, name: string, args: unknown[] = []) => { const r = await actor.send(to, code, name, args, 0); await note(step, actor.name, r.transactionHash); return r; };
async function shock(bps: number, step: string) { for (const feed of deployment.shockFeeds) await send(operator, step, feed.address, abi("ShockFeed"), "setShock", [bps]); }

const operator = new Actor("operator", 0), buyer = new Actor("buyer", 8), other = new Actor("other lender", 2), readerKey = generatePrivateKey(), guardKey = generatePrivateKey();
async function fresh(name: string) {
  for (let i = 100; ; i++) { const a = new Actor(name, i); if (BigInt(await view<Address>(factory.address, factoryAbi, "vaultOf", [a.address])) === 0n) return a; }
}

/** The guardian reads the vault through the usual Multicall3 contract, which a local node does not have. */
async function multicall() {
  const address = bscTestnet.contracts.multicall3.address;
  if (await client.getCode({ address })) return;
  const code = await createPublicClient({ chain: bscTestnet, transport: http("https://bsc-testnet-rpc.publicnode.com") }).getCode({ address });
  await client.request({ method: "anvil_setCode", params: [address, code] } as never);
}

let guardian: ChildProcess | null = null;
const said: string[] = [];
async function main() {
  if (local) await multicall();
  const fund = await fresh("fund"), carrier = new Actor("carrier", 11);
  for (const [who, amount] of [[fund, "0.0025"], [carrier, "0.0015"], [buyer, "0.001"], [other, "0.001"]] as const) await supply.giveGas(operator, who, local ? "1" : amount);
  // A new account for each run, from a key that is made for it.
  const owner = privateKeyToAccount(generatePrivateKey()), lender = await PostQuantumActor.openWallet("lender", carrier, owner);
  await shock(10_000, "real Chainlink price");
  const vault = events(await send(fund, "create a vault", factory.address, factoryAbi, "createVault", [true]), factory.address, factoryAbi)[0]!.args.vault as Address;
  const get = <T>(name: string, args: unknown[] = []) => view<T>(vault, vaultAbi, name, args);

  const amount = 2n * 10n ** 8n, token: Address = factory.assets[0].token, [price] = await get<[bigint, boolean]>("priceOf", [0]);
  const worth = (amount * price) / 10n ** 9n, loan = (worth * BigInt(factory.assets[0].ltv[0]) * 70n) / 10_000n;
  await supply.giveAsset(fund, token, amount);
  await supply.approve(fund, token, vault);
  await send(fund, "deposit", vault, vaultAbi, "deposit", [0, ...(await fund.encrypt(vault, amount))]);
  await supply.giveCash(lender, loan);
  await supply.approve(lender, cash, vault);
  const terms = events(await send(fund, "propose terms", vault, vaultAbi, "proposeTerms", [Rank.Senior, lender.address, 0, (await now()) + 30 * 86_400, ...(await fund.encrypt(vault, 200n))]), vault, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId;
  await send(lender, "lend", vault, vaultAbi, "lend", [terms, ...(await lender.encrypt(vault, loan))]);
  const small = loan / 7n, more = events(await send(fund, "propose terms", vault, vaultAbi, "proposeTerms", [Rank.Senior, other.address, 0, (await now()) + 30 * 86_400, ...(await fund.encrypt(vault, 200n))]), vault, vaultAbi).find((e) => e.name === "TermsProposed")!.args.termsId;
  await supply.giveCash(other, small);
  await supply.approve(other, cash, vault);
  await send(other, "lend", vault, vaultAbi, "lend", [more, ...(await other.encrypt(vault, small))]);
  const claim = (await get<Position>("position", [Rank.Senior, lender.address])).claim;
  const [due] = await lender.read(vault, claim); // the account proves that it signed the permit: ERC-1271
  assert.equal(due, loan + (loan * 200n) / 10_000n, "the loan with its interest, read by the account that signed");

  // What the site does when a lender sets up its guardian.
  const reader = privateKeyToAccount(readerKey), hand = privateKeyToAccount(guardKey), until = (await now()) + 7 * 86_400;
  const acl = [{ type: "function", name: "delegateForUserDecryption", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "address" }, { type: "uint64" }], outputs: [] }] as never;
  await send(lender, "let the reading key read", zamaChain.aclContractAddress as Address, acl, "delegateForUserDecryption", [reader.address, vault, BigInt(until)]);
  await send(lender, "give the guard key its three rights", lender.address, abi("SignedAccount"), "setGuard", [hand.address, vault, until, (1 << Power.ConfirmShortfall) | (1 << Power.ConfirmOverdue) | (1 << Power.Collect)]);
  await note("gas for the guard key", operator.name, (await operator.transfer(hand.address, local ? 10n ** 18n : 15n * 10n ** 14n)).transactionHash);
  await supply.giveCash(buyer, worth);
  await supply.approve(buyer, cash, vault);

  rmSync(FOLDER, { recursive: true, force: true });
  mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
  writeFileSync(`${FOLDER}/keys.json`, JSON.stringify({ reader: readerKey, guard: guardKey }), { mode: 0o600 });
  writeFileSync(`${FOLDER}/settings.json`, JSON.stringify({ ...DEFAULTS, vault, account: lender.address, every: 60, trial: false, checkEveryMinutes: local ? 0.1 : 2, finish: !local, notify: false }, null, 2));
  const from = await client.getBlockNumber();
  guardian = spawn(process.execPath, [...process.execArgv, path("scripts/src/guardian/main.ts")], { cwd: path("scripts"), env: { ...process.env, FOLDER, TRAFFIC, EVERY: String(every) }, stdio: ["ignore", "pipe", "inherit"] });
  guardian.stdout!.on("data", (d) => { for (const line of String(d).split("\n")) if (/^\d{4}-/.test(line)) { said.push(line); console.log(`    | ${line}`); } });
  guardian.once("exit", (code) => { if (guardian) { console.error(`the guardian stopped by itself, code ${code}`); void shock(10_000, "real Chainlink price").finally(() => process.exit(1)); } });

  const guarded = async (what: string, done: () => Promise<boolean>, minutes: number) => { for (const start = Date.now(); !(await done()); await sleep(local ? 300 : 4_000)) { assert(Date.now() - start < minutes * 60_000, `the guardian did not ${what}`); if (local) await client.request({ method: "evm_mine" } as never); } };
  const newest = async () => { const [list, last] = await get<[{ at: number }[], number]>("watches"); return list[last]!.at; };
  const first = await newest();
  await guarded("ask for a check", async () => (await newest()) > first, 12);
  await note("the guardian asked for its first check, all is well", "guardian");
  if (!local) await sleep(180_000); // a few quiet beats, to compare the traffic
  const fellAt = await now();
  await shock(4_500, "prices fall by 55%");
  if (local) await waitUntil((await now()) + factory.delays.grace / 3 + 1);
  await guarded("see the fall and ask for the verdict", async () => { if (local) await waitUntil((await now()) + 20); return (await get<State>("state")) !== State.Open; }, 25);
  await note(`the guardian froze the vault ${(await now()) - fellAt} seconds after the fall`, "guardian");
  if (local) for (const s of await crankVault(operator, vault, { routine: false })) await note(s.name, "anyone", s.hash); // Zama's network is only played here
  await guarded("bring the proof of the verdict", async () => (await get<State>("state")) === State.ForSale, 10);
  await note("the sale is open", "guardian");

  await shock(10_000, "real Chainlink price");
  await send(other, "invite the buyer", vault, vaultAbi, "inviteBidder", [buyer.address]);
  await send(buyer, "sealed bid", vault, vaultAbi, "bid", [...(await buyer.encrypt(vault, (worth * 95n) / 100n))]);
  const [, endsAt] = await get<[number, number]>("sale");
  await waitUntil(endsAt + 1);
  while ((await get<State>("state")) !== State.Settled) { for (const s of await crankVault(operator, vault, { routine: false })) await note(s.name, "anyone", s.hash); await sleep(local ? 50 : 3_000); }
  await guarded("collect the payment", async () => get<boolean>("hasCollected", [Rank.Senior, lender.address]), 12);
  await note("the guardian collected the payment", "guardian");
  const [paid] = await lender.read(cash, await view<Handle>(cash, supply.assetAbi, "confidentialBalanceOf", [lender.address]));
  assert.equal(paid, supply.ROUND_CASH - loan + due!, "the lender has its loan and its interest back");

  if (!local) await sleep(10_000);
  const watched = guardian; guardian = null; watched.kill();
  // Every transaction that the guard key sent, found on the chain and not in what the guardian says.
  const traffic = JSON.parse(readFileSync(TRAFFIC, "utf8")) as { sockets: Record<string, number>; traffic: { at: number; host: string; sent: number; ok: boolean }[] };
  const direct = Object.keys(traffic.sockets).filter((s) => !local && !s.endsWith(":9001") && s !== "validator.nymtech.net:443");
  assert.deepEqual(direct, [], "no direct connection");
  const sentBy = said.filter((l) => l.includes("Transaction 0x")).map((l) => ({ line: l.slice(21), hash: l.match(/0x[0-9a-f]{64}/)![0] as Hex }));
  for (const { line, hash } of sentBy) { const r = await client.getTransactionReceipt({ hash }); assert.equal(r.from.toLowerCase(), hand.address.toLowerCase()); steps.push({ step: line.split(". Transaction")[0]!, by: "guard key, through Nym", hash, at: Number((await client.getBlock({ blockNumber: r.blockNumber })).timestamp) }); }
  const compared = beats(traffic.traffic, sentBy.length, fellAt);
  writeFileSync(path(`deployments/guardian-${chainId}.json`), JSON.stringify({ chainId, vault, account: lender.address, readingKey: reader.address, guardKey: hand.address, fromBlock: Number(from), every, sockets: traffic.sockets, compared, log: said, steps: steps.sort((a, b) => a.at - b.at) }, null, 2) + "\n");
  console.log(`\nThe guardian acted alone: ${sentBy.length} transactions, ${Object.keys(traffic.sockets).join(", ") || "local node"}.`);
}

/**
 * The messages of each beat, before and after the fall: what someone who counts them would see. A beat has one message of
 * 9,000 bytes, one of 6,000, and some to read, whose number depends on how many checks everyone can see on the chain.
 */
function beats(traffic: { at: number; host: string; sent: number }[], sent: number, fellAt: number) {
  const groups: { at: number; fixed: string; reading: number }[] = [];
  for (const m of traffic) { if (m.sent === 9_000) groups.push({ at: m.at, fixed: "", reading: 0 }); const g = groups.at(-1); if (g) { if (m.sent >= 6_000) g.fixed += `${g.fixed ? " + " : ""}${m.sent} to ${m.host}`; else g.reading++; } }
  // The first beat after each opening of the tunnel also signs a permit, and the last one may be cut.
  const whole = groups.slice(0, -1), sum = (l: typeof groups) => ({ beats: l.length, fixed: [...new Set(l.map((g) => g.fixed))], reading: [Math.min(...l.map((g) => g.reading)), Math.max(...l.map((g) => g.reading))] });
  const before = sum(whole.filter((g) => g.at / 1000 < fellAt)), after = sum(whole.filter((g) => g.at / 1000 >= fellAt));
  return { same: before.fixed.join() === after.fixed.join() && after.fixed.length === 1, transactions: sent, before, after };
}

process.on("exit", () => guardian?.kill());
try { await main(); } catch (error) { console.error(error); await shock(10_000, "real Chainlink price"); process.exit(1); }
process.exit(0);

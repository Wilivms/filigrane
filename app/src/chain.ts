/**
 * Every figure of the site comes from here. Nothing is stored by the site: public values are read from the contracts,
 * private ones are decrypted by the connected wallet, and limits are computed from both at the live price.
 * Amounts given to the pages are in thousands of dollars; `null` means "this account cannot read it".
 */
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaBscTestnet, hardhat as zamaLocal } from "@zama-fhe/sdk/chains";
import { cleartext } from "@zama-fhe/sdk/cleartext";
import { createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, custom, decodeEventLog, decodeFunctionData, getAddress, http, type Abi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet, foundry } from "viem/chains";
import vaultJson from "../../deployments/abi/FiligraneVault.json";
import factoryJson from "../../deployments/abi/FiligraneFactory.json";
import assetJson from "../../deployments/abi/TestAsset.json";
import wrapperJson from "../../deployments/abi/ERC7984ERC20Wrapper.json";

const vaultAbi = vaultJson as Abi, factoryAbi = factoryJson as Abi, assetAbi = assetJson as Abi, wrapperAbi = wrapperJson as Abi;
const erc20Abi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const satisfies Abi;

type Step = (text: string) => void;
type Seat = "public" | "lender" | "fund";
interface Factory { address: Address; cash: Address; assets: { token: Address }[]; delays: Record<string, number> }
const NO_ASSET = 255; // the amount of an operation is in cash; otherwise in units of this asset, shown at the live price
const ZERO = `0x${"0".repeat(64)}`;
const CASH = 1e6; // the cash token has 6 decimals
const K = 1e3; // pages count in thousands of dollars
const MAX_VAULTS = 12, MAX_OPERATIONS = 25, POLL = 8_000;
const VAULT_STATES = ["open", "confirming", "sale", "tallied", "settled"] as const;
const KINDS = ["Deposit", "Withdraw", "Lend", "Register", "Repay", "Release", "Add cash", "Withdraw cash", "Buy", "Bid"];

const config = (await (await fetch("deployment.json")).json()) as { chainId: number; factories: { demo: Factory; standard: Factory }; story: { refused: Hex; accepted: Hex }; demo: { open: Address; all: Address[] } | null };
const local = config.chainId === 31337;
const chain = local ? foundry : bscTestnet;
const rpcUrl = local ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com";
const client = createPublicClient({ chain, transport: http(rpcUrl, { batch: { batchSize: 40 }, retryCount: 4 }), batch: { multicall: !local } });
/** The node above forgets receipts after a few hours. BNB Chain's own node keeps the two recorded loans. */
const archive = local ? client : createPublicClient({ chain, transport: http("https://data-seed-prebsc-1-s1.bnbchain.org:8545", { retryCount: 4 }) });
const factory = config.factories.demo;
const explorer = local ? null : "https://testnet.bscscan.com";

const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
  client.readContract({ address, abi, functionName, args } as never) as Promise<T>;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------- wallet and decryption

const ethereum = () => (window as any).ethereum;
let account: Address | null = null;
let sdk: ZamaSDK | null = null;
let wallet: ReturnType<typeof createWalletClient> | null = null;
/** A handle always means the same value, so each one is decrypted once. */
const clear = new Map<string, bigint>();
const refused = new Set<string>();

// The local test stack signs for other gateway addresses than the SDK preset.
const zamaLocalStack = { ...zamaLocal, gatewayChainId: 100733346448153, verifyingContractAddressInputVerification: "0x6189F6c0c3E40B4a3c72ec86262295D78d845297", verifyingContractAddressDecryption: "0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721" } as const;

function memory() {
  const kept = new Map<string, unknown>();
  return { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
}

function use(next: Address | null) {
  const address = next && getAddress(next);
  if (same(address, account)) return;
  account = address;
  api.ME = { lender: account, fund: account };
  clear.clear();
  refused.clear();
  sdk = wallet = null;
  if (!address) return;
  wallet = createWalletClient({ account: address, chain, transport: custom(ethereum()) });
  const zamaChain = { ...(local ? zamaLocalStack : zamaBscTestnet), network: rpcUrl };
  sdk = new ZamaSDK(createConfig({ chains: [zamaChain], publicClient: client, walletClient: wallet, storage: memory(), relayers: { [zamaChain.id]: local ? cleartext() : web() } } as never));
}

async function connect() {
  const provider = ethereum();
  if (!provider) throw new Error("No wallet found. Install one, then reload this page.");
  const [address] = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  const hexId = `0x${config.chainId.toString(16)}`;
  if (Number(await provider.request({ method: "eth_chainId" })) !== config.chainId) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error;
      await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: hexId, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [rpcUrl], blockExplorerUrls: explorer ? [explorer] : [] }] });
    }
  }
  use(address ?? null);
  await running; // it was reading for nobody
  void refresh().catch(() => {});
}

/** Decrypts what this account may read. A handle it may not read stays null. */
async function decrypt(items: { handle: string; contract: Address }[]) {
  const wanted = items.filter((i) => i.handle !== ZERO && !clear.has(i.handle) && !refused.has(i.handle));
  if (!sdk || !wanted.length) return;
  const ask = async (list: typeof wanted) => {
    const values = await sdk!.decryption.decryptValues(list.map((i) => ({ encryptedValue: i.handle as Hex, contractAddress: i.contract })));
    for (const i of list) clear.set(i.handle, BigInt(values[i.handle as Hex] as bigint | boolean));
  };
  try {
    await ask(wanted);
  } catch (error) {
    if (/reject|denied/i.test(String((error as Error).message))) return void wanted.forEach((i) => refused.add(i.handle));
    for (const i of wanted) await ask([i]).catch(() => refused.add(i.handle)); // one unreadable handle must not hide the others
  }
}
const value = (handle: string) => (handle === ZERO ? 0n : clear.get(handle));
const dollars = (units?: bigint | null) => (units === undefined || units === null ? null : Number(units) / CASH / K);
const amount = (handle: string) => dollars(value(handle));

// ---------------------------------------------------------------- reading

interface Vault { id: Address; borrower: Address; state: (typeof VAULT_STATES)[number]; raw: any }
const db: any = { loans: [], offers: [], ops: [], assets: ["BTC", "ETH", "BNB"], cash: { lender: null, fund: null }, exc: null, sale: null, past: null, vaults: 0, operations: 0, books: null, delays: {} };
let vaults: Vault[] = [];
let decimals: number[] = [];
let rules: { tiers: bigint[]; ltv: number[]; floor: bigint }[] = [];

async function readVault(id: Address): Promise<Vault> {
  const get = <T>(name: string, args: unknown[] = []) => read<T>(id, vaultAbi, name, args);
  const [borrower, state, books, senior, junior, termsCount, opsCount, exception, sale, threshold, prices] = await Promise.all([
    get<Address>("borrower"), get<number>("state"), get<any[]>("books"), get<Address[]>("lenders", [0]), get<Address[]>("lenders", [2]), get<bigint>("termsCount"), get<bigint>("operationsCount"), get<any>("exception"), get<any[]>("sale"), get<bigint>("coverageThreshold"),
    Promise.all([0, 1, 2].map((i) => get<[bigint, boolean]>("priceOf", [i]))),
  ]);
  const last = (n: bigint, max: number) => Array.from({ length: Math.min(Number(n), max) }, (_, k) => Number(n) - 1 - k);
  const [positions, terms, operations, bidders] = await Promise.all([
    Promise.all([...senior.map((a) => [0, a] as const), ...junior.map((a) => [2, a] as const)].map(async ([rank, who]) => ({ rank, who, ...(await get<any>("position", [rank, who])), offer: rank === 0 ? await get<any>("offerOf", [who]) : null }))),
    Promise.all(last(termsCount, 30).map(async (n) => ({ n, ...(await get<any>("terms", [n])) }))),
    Promise.all(last(opsCount, MAX_OPERATIONS).map(async (n) => ({ n, ...(await get<any>("operation", [n])) }))),
    sale[0] > 0 ? get<Address[]>("bidders", [sale[0]]) : Promise.resolve([]),
  ]);
  const own = account && sale[0] > 0 ? await Promise.all([get<any>("bidOf", [sale[0], account]), get<boolean>("isInvited", [account])]) : null;
  const voted = account && exception.round > 0 ? await get<boolean>("hasVoted", [exception.round, account]) : false;
  return { id, borrower, state: VAULT_STATES[state]!, raw: { books, positions, terms, operations, opsCount, exception, sale, threshold, prices, bidders, own, voted } };
}

const usd = (i: number, units: bigint, price: bigint) => Number((units * price) / 10n ** 9n) / CASH / K;
/** Same marginal haircut as `Risk.weigh`, in asset units x 100. */
const weigh = (i: number, units: bigint) => {
  const { tiers, ltv } = rules[i]!, min = (a: bigint, b: bigint) => (a < b ? a : b);
  return min(units, tiers[0]!) * BigInt(ltv[0]! - ltv[1]!) + min(units, tiers[1]!) * BigInt(ltv[1]! - ltv[2]!) + min(units, tiers[2]!) * BigInt(ltv[2]!);
};

let running: Promise<void> | null = null;
const refresh = () => (running ??= load().finally(() => (running = null)));

async function load() {
  if (!rules.length) {
    const configs = await read<any[]>(factory.address, factoryAbi, "assets");
    rules = configs.map((a) => ({ tiers: a.tiers, ltv: a.ltv, floor: a.floor }));
    decimals = await Promise.all(configs.map((a) => read<number>(a.token, assetAbi, "decimals")));
    db.delays = await read<any>(factory.address, factoryAbi, "delays");
    db.real = await read<any>(config.factories.standard.address, factoryAbi, "delays");
    db.ltv = rules.map((r) => r.ltv[0]);
  }
  const all = await read<Address[]>(factory.address, factoryAbi, "vaults");
  // The vaults of the demo stay in the list, however many vaults visitors create.
  vaults = await Promise.all(all.filter((v, i) => i >= all.length - MAX_VAULTS || config.demo?.all.some((d) => same(d, v))).map(readVault));
  const feeds = await Promise.all((await read<any[]>(factory.address, factoryAbi, "assets")).map((a) => Promise.all([read<any[]>(a.feed, feedAbi, "latestRoundData"), read<number>(a.feed, feedAbi, "decimals")])));
  db.shock = Number(await read<bigint>((await read<any[]>(factory.address, factoryAbi, "assets"))[0].feed, feedAbi, "shockBps")) / 100;
  db.price = feeds.map(([round, d]) => Number(round[1]) / 10 ** d);

  if (account) {
    const ask: { handle: string; contract: Address }[] = [];
    const me = (a: string) => same(a, account);
    for (const v of vaults) {
      const add = (...handles: string[]) => handles.forEach((handle) => ask.push({ handle, contract: v.id })), r = v.raw, mine = me(v.borrower);
      const lender = r.positions.some((p: any) => p.rank === 0 && me(p.who));
      if (mine) add(...r.books[0], ...r.books[1], ...r.books[2], r.books[3]);
      if (r.own?.[1]) add(...r.books[0]);
      for (const p of r.positions) if (mine || me(p.who)) add(p.claim);
      for (const t of r.terms) if (mine || me(t.lender)) add(t.interestBps);
      for (const o of r.operations) if (me(o.actor) || me(o.counterparty)) add(o.amount, o.outcome);
      for (const p of r.positions) if (p.offer && (me(p.who) || me(p.offer.buyer))) add(p.offer.price);
      if (r.exception.round > 0 && (mine || lender)) add(r.exception.feeBps);
      if (r.own?.[0].placed) add(r.own[0].amount);
    }
    const balance = await read<string>(factory.cash, assetAbi, "confidentialBalanceOf", [account]);
    ask.push({ handle: balance, contract: factory.cash });
    await decrypt(ask);
    db.cash.lender = db.cash.fund = amount(balance);
  } else db.cash.lender = db.cash.fund = null;

  const own = vaults.find((v) => same(v.borrower, account));
  const open = vaults.filter((v) => v.state === "open").sort((a, b) => b.raw.positions.length - a.raw.positions.length);
  api.own = own?.id ?? null;
  api.featured = (open.find((v) => same(v.id, config.demo?.open)) ?? open[0] ?? vaults.at(-1))?.id ?? null;
  db.vaults = all.length;
  db.operations = vaults.reduce((n, v) => n + Number(v.raw.opsCount), 0);
  const now = Date.now();
  db.loans = vaults.filter((v) => v.state === "open" || v.state === "confirming").flatMap((v) => v.raw.positions.filter((p: any) => p.due > 0).map((p: any) => ({ id: `${v.id}${p.rank}${p.who}`, v: v.id, who: p.who, rank: p.rank === 0 ? 1 : 2, claim: amount(p.claim), due: p.due * 1000, sale: p.offer && BigInt(p.offer.buyer) !== 0n ? { buyer: p.offer.buyer, price: amount(p.offer.price) } : null })));
  db.offers = vaults.filter((v) => v.state === "open").flatMap((v) => v.raw.terms.filter((t: any) => !t.used && t.due * 1000 > now).map((t: any) => { const rate = value(t.interestBps); return { id: `${v.id}${t.n}`, n: t.n, v: v.id, to: t.lender, rank: t.rank === 0 ? 1 : 2, days: Math.max(1, Math.round((t.due * 1000 - now) / 864e5)), due: t.due * 1000, rate: rate === undefined ? null : Number(rate) / 100 }; }));
  db.ops = vaults.flatMap((v) => v.raw.operations.map((o: any) => { const units = value(o.amount), out = value(o.outcome); return { id: `${v.id}${o.n}`, n: o.n, at: o.timestamp * 1000, v: v.id, who: o.actor, to: BigInt(o.counterparty) === 0n ? null : o.counterparty, kind: KINDS[o.kind], amt: o.asset === NO_ASSET || units === undefined ? dollars(units) : usd(o.asset, units, v.raw.prices[o.asset][0]), out: out === undefined ? null : Number(out), handle: o.amount }; })).sort((a: any, b: any) => b.at - a.at);
  for (const v of vaults) {
    const e = v.raw.exception, fee = value(e.feeBps);
    v.raw.exc = e.round === 0 ? null : { v: v.id, round: e.round, points: e.points || e.grantedPoints, fee: fee === undefined || e.feeBps === ZERO ? null : Number(fee) / 100, ends: e.voteEnds * 1000, voted: v.raw.voted, votes: e.votesCast, state: e.phase !== 0 ? "open" : e.grantedUntil * 1000 > now ? "yes" : "done" };
  }
  const selling = vaults.findLast((v) => v.state === "sale" || v.state === "tallied");
  db.sale = null;
  if (selling) {
    const { sale, bidders, own: bid, books, prices } = selling.raw;
    const held = books[0].map((h: string, i: number) => { const units = value(h); return bid?.[1] && units !== undefined ? usd(i, units, prices[i][0]) : null; });
    const market = held.some((x: number | null) => x === null) ? null : held.reduce((a: number, b: number) => a + b, 0), pct = Number(sale[3]) / 100;
    db.sale = { v: selling.id, held, market, pct, min: market === null ? null : (market * pct) / 100, bids: bidders, mine: bid?.[0].placed ? amount(bid[0].amount) : null, placed: !!bid?.[0].placed, invited: !!bid?.[1], ends: sale[1] * 1000, open: selling.state === "sale" && sale[1] * 1000 > now };
  }
  const settled = vaults.findLast((v) => v.state === "settled");
  db.past = null;
  if (settled) {
    const [, endsAt, , , , owed, paid, surplus] = settled.raw.sale;
    db.past = { v: settled.id, at: endsAt * 1000, total: dollars(paid[0] + paid[1] + paid[2] + surplus), rows: [["First rank", dollars(paid[0]), dollars(owed[0])], ["Reserve", dollars(paid[1]), dollars(owed[1])], ["Second rank", dollars(paid[2]), dollars(owed[2])], ["The fund", dollars(surplus), null]] };
  }
  const next = JSON.stringify([account, db]);
  if (next !== seen) {
    seen = next;
    api.loaded = true;
    api.onchange?.();
  }
}
let seen = "";
const feedAbi = [
  { type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "shockBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const satisfies Abi;

const find = (id: string | null) => vaults.find((v) => v.id === id);
/** Collateral of one vault: dollars held, dollars counted after the haircut. Null if this account cannot read it. */
function books(id: string | null) {
  const v = find(id);
  if (!v) return null;
  const rows = [0, 1, 2].map((i) => {
    const units = value(v.raw.books[0][i]), outside = value(v.raw.books[1][i]), price = v.raw.prices[i][0] as bigint;
    if (!same(v.borrower, account) || units === undefined || outside === undefined) return { held: null, counted: null };
    const base = outside > rules[i]!.floor ? outside : rules[i]!.floor;
    return { held: usd(i, units, price), counted: usd(i, weigh(i, base + units) - weigh(i, base), price) / 100 };
  });
  const senior = same(v.borrower, account) ? amount(v.raw.books[2][0]) : null, cure = amount(v.raw.books[3]);
  const known = senior !== null && cure !== null && rows.every((r) => r.counted !== null);
  const limit = known ? (rows.reduce((t, r) => t + r.counted!, 0) + cure!) / (Number(v.raw.threshold) / 100) : null;
  return { rows, senior, limit, room: known ? Math.max(0, limit! - senior!) : null, exc: v.raw.exc, bonus: 100 - Number(v.raw.threshold) };
}

// ---------------------------------------------------------------- writing

async function transact(address: Address, abi: Abi, functionName: string, args: unknown[]) {
  const request = { address, abi, functionName, args, account: account! } as never;
  const gas = await client.estimateContractGas(request);
  const hash = await wallet!.writeContract({ ...(request as object), chain, gas: (gas * 13n) / 10n } as never);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction failed onchain. Nothing moved.");
  return receipt;
}

async function encrypt(contractAddress: Address, ...values: bigint[]) {
  const { encryptedValues, inputProof } = await sdk!.encrypt({ values: values.map((v) => ({ value: v, type: "euint64" as const })), contractAddress, userAddress: account! });
  return [...encryptedValues, inputProof] as Hex[];
}

async function allow(token: Address, vault: Address, step: Step) {
  if (await read<boolean>(token, assetAbi, "isOperator", [account!, vault])) return;
  step("Allow the vault to move the token");
  const time = Number((await client.getBlock()).timestamp);
  await transact(token, assetAbi, "setOperator", [vault, time + 30 * 86_400]);
}

const cashUnits = (thousands: number) => BigInt(Math.round(thousands * K * CASH));

/** An encrypted operation. It succeeds onchain either way, so its real outcome is decrypted afterwards. */
async function operate(vault: Address, step: Step, name: string, args: unknown[], ...values: bigint[]) {
  step("Encrypting");
  const encrypted = await encrypt(vault, ...values);
  step("Confirming onchain");
  const receipt = await transact(vault, vaultAbi, name, [...args, ...encrypted]);
  const log = receipt.logs.filter((l) => same(l.address, vault)).map((l) => { try { return decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics }) as any; } catch { return null; } }).find((e) => e?.eventName === "OperationRecorded");
  let outcome = 1;
  if (log) {
    step("Reading the outcome");
    for (let n = 0; n < 8 && !clear.has(log.args.outcome); n++) {
      refused.delete(log.args.outcome);
      await decrypt([{ handle: log.args.outcome, contract: vault }]);
      if (!clear.has(log.args.outcome)) await new Promise((r) => setTimeout(r, 3_000));
    }
    if (!clear.has(log.args.outcome)) throw new Error("The transaction went through, but its outcome cannot be read yet. See Activity.");
    outcome = Number(clear.get(log.args.outcome));
  }
  await running;
  await refresh();
  return outcome;
}
const plain = async (vault: Address, step: Step, name: string, args: unknown[]) => { step("Confirming onchain"); await transact(vault, vaultAbi, name, args); await running; await refresh(); return 1; };

// ---------------------------------------------------------------- attacks anyone can try from the Attack page

/** A fresh key, made in the browser and never funded: the stranger who tries to break in. */
let thief: { account: ReturnType<typeof privateKeyToAccount>; sdk: ZamaSDK } | null = null;
function stranger() {
  if (thief) return thief;
  const key = privateKeyToAccount(generatePrivateKey()), zamaChain = { ...(local ? zamaLocalStack : zamaBscTestnet), network: rpcUrl };
  const signer = createWalletClient({ account: key, chain, transport: http(rpcUrl) });
  return (thief = { account: key, sdk: new ZamaSDK(createConfig({ chains: [zamaChain], publicClient: client, walletClient: signer, storage: memory(), relayers: { [zamaChain.id]: local ? cleartext() : web() } } as never)) });
}
/** Zama's input verifier rejects a proof made for another account or contract with this error. */
const verifierError = [{ type: "error", name: "InvalidSigner", inputs: [{ type: "address", name: "signer" }] }] as const;
/** Runs a call against the live contract without sending it. Returns the error the contract answers with, or null if it lets the call through. */
async function answer(vault: Address, name: string, args: unknown[], from: Address): Promise<string | null> {
  try {
    await client.simulateContract({ address: vault, abi: [...vaultAbi, ...verifierError], functionName: name, args, account: from } as never);
    return null;
  } catch (error) {
    const revert = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    if (!(revert instanceof ContractFunctionRevertedError)) throw error; // the network failed, which proves nothing
    return revert.data?.errorName ?? revert.signature ?? "Reverted";
  }
}
const own = () => api.own as Address;
const until = async (days: number) => Number((await client.getBlock()).timestamp) + Math.round(days * 86_400);

const api: any = {
  live: true, loaded: false, db, unit: { word: "thousands of dollars", size: 1e3 }, ME: { lender: null, fund: null }, own: null, featured: null, explorer, onchange: null,
  account: () => account, connect, refresh, books,
  name: (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`,
  error: (e: unknown) => {
    if (e instanceof BaseError) {
      const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null, reason = revert?.data?.errorName;
      if (/reject|denied/i.test(e.message)) return "You closed the wallet request. Nothing was sent.";
      return ({ TermsUnavailable: "This offer is no longer available.", DifferentTerms: "This lender already has a loan here with another due date. It has to be the same.", TooEarly: "It is too early to ask again.", NotEnoughLenders: "An exception needs at least four first-rank lenders.", AlarmActive: "A missed due date is proven. Withdrawals and new loans wait until it is cleared.", AlreadyVoted: "You already voted.", ExceptionInProgress: "Lenders are voting on an exception. New loans wait until it ends.", TooManyLenders: "This rank is full.", TooLate: "The time is over.", StalePrice: "The price feed has stopped. Try again later.", WrongState: "The vault is not open any more." } as Record<string, string>)[reason ?? ""] ?? `${reason ?? e.shortMessage} Nothing moved.`;
    }
    return (e as Error).message;
  },
  async lend(id: string, thousands: number, step: Step) {
    const o = db.offers.find((x: any) => x.id === id);
    await allow(factory.cash, o.v, step);
    return operate(o.v, step, o.rank === 1 ? "lend" : "register", [o.n], cashUnits(thousands));
  },
  /** Collateral is worthless and free on testnet, so the missing part is minted first. */
  async deposit(i: number, thousands: number, step: Step) {
    const token = factory.assets[i]!.token, units = unitsOf(i, thousands), handle = await read<string>(token, assetAbi, "confidentialBalanceOf", [account!]);
    await decrypt([{ handle, contract: token }]);
    const held = value(handle) ?? 0n;
    if (held < units) { step(`Getting test ${db.assets[i]}`); await transact(token, assetAbi, "mint", [account!, units - held]); }
    await allow(token, own(), step);
    return operate(own(), step, "deposit", [i], units);
  },
  withdraw: (i: number, thousands: number, step: Step) => operate(own(), step, "withdraw", [i], unitsOf(i, thousands)),
  async repay(id: string, thousands: number, step: Step) {
    const l = db.loans.find((x: any) => x.id === id);
    await allow(factory.cash, own(), step);
    return operate(own(), step, "repay", [l.rank === 1 ? 0 : 2, l.who], cashUnits(Math.min(thousands, l.claim)));
  },
  async propose(o: { to: string; rank: number; days: number; rate: number; asset?: number }, step: Step) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(o.to)) throw new Error("Enter the lender's address.");
    return operate(own(), step, "proposeTerms", [o.rank === 1 ? 0 : 2, o.to, o.rank === 1 ? 0 : (o.asset ?? 0), await until(o.days)], BigInt(Math.round(o.rate * 100)));
  },
  cancelOffer: (id: string, step: Step) => { const o = db.offers.find((x: any) => x.id === id); return plain(o.v, step, "cancelTerms", [o.n]); },
  ask: async (points: number, fee: number, step: Step) => operate(own(), step, "requestException", [points, await until(30)], BigInt(Math.round(fee * 100))),
  vote: (v: Address, minimum: number, step: Step) => operate(v, step, "voteOnException", [], BigInt(Math.round(minimum * 100))),
  sell: (l: any, thousands: number | null, buyer: string | null, step: Step) => (thousands ? operate(l.v, step, "offerPosition", [buyer], cashUnits(thousands)) : plain(l.v, step, "cancelOffer", [])),
  async check(v: Address, step: Step) {
    await plain(v, step, "checkCoverage", []);
    step("Reading the outcome");
    const handle = await read<string>(v, vaultAbi, "coverage");
    for (let n = 0; n < 8 && !clear.has(handle); n++) { refused.delete(handle); await decrypt([{ handle, contract: v }]); if (!clear.has(handle)) await new Promise((r) => setTimeout(r, 3_000)); }
    if (!clear.has(handle)) throw new Error("The answer cannot be read yet. Try again in a moment.");
    return clear.get(handle) === 1n ? 1 : 2;
  },
  async bid(thousands: number, step: Step) {
    await allow(factory.cash, db.sale.v, step);
    return operate(db.sale.v, step, "bid", [], cashUnits(thousands));
  },
  /** Tries one attack on the live contracts. `said` is their answer, or null if the attack went through. */
  async attack(kind: string, step: Step) {
    const target = vaults.find((v) => v.id === api.featured), me = stranger().account.address;
    if (!target) throw new Error("No vault is open right now. Try again in a minute.");
    if (kind === "read") {
      const loan = target.raw.positions.find((p: any) => p.claim !== ZERO);
      if (!loan) throw new Error("No loan is open right now. Try again in a minute.");
      step("Asking for the amount");
      const base = { as: me, vault: target.id, seen: loan.claim as string };
      try {
        await stranger().sdk.decryption.decryptValues([{ encryptedValue: loan.claim, contractAddress: target.id }]);
        return { ...base, said: null };
      } catch (error) {
        if ((error as Error).name !== "NotEntitledError") throw error;
        return { ...base, said: "NotEntitled" };
      }
    }
    if (kind === "take") {
      step("Calling withdraw");
      return { as: me, vault: target.id, said: await answer(target.id, "withdraw", [0, `0x${"1".padStart(64, "0")}`, "0x"], me) };
    }
    if (kind === "copy") {
      step("Copying the encrypted amount");
      const { input } = await archive.getTransaction({ hash: config.story.accepted });
      const [, handle, proof] = decodeFunctionData({ abi: vaultAbi, data: input }).args as [bigint, Hex, Hex];
      step("Sending it again");
      return { as: target.borrower, vault: target.id, seen: handle as string, said: await answer(target.id, "deposit", [0, handle, proof], target.borrower) };
    }
    const lender = target.raw.positions.find((p: any) => p.rank === 0)?.who as Address | undefined;
    if (!lender) throw new Error("No lender is in the vault right now. Try again in a minute.");
    step("Calling the default");
    return { as: lender, vault: target.id, said: await answer(target.id, "confirmShortfall", [], lender) };
  },
  /** Two real loans of the same size, one refused and one accepted: everything the chain shows of them. */
  async duel() {
    const look = async (hash: Hex) => {
      const [receipt, sent] = await Promise.all([archive.getTransactionReceipt({ hash }), archive.getTransaction({ hash })]);
      return { hash, who: receipt.from as string, ok: receipt.status === "success", gas: Number(receipt.gasUsed), events: receipt.logs.length, bytes: sent.input.length / 2 - 1 };
    };
    return Promise.all([look(config.story.refused), look(config.story.accepted)]);
  },
  async open(step: Step) { step("Confirming onchain"); await transact(factory.address, factoryAbi, "createVault", []); await running; await refresh(); return 1; },
  /** Test dollars: a direct mint locally, Zama's mock dollar wrapped into its confidential version on testnet. */
  async faucet(step: Step) {
    const units = 200_000n * BigInt(CASH);
    step("Getting test dollars");
    if (local) await transact(factory.cash, assetAbi, "mint", [account!, units]);
    else {
      const underlying = await read<Address>(factory.cash, wrapperAbi, "underlying");
      await transact(underlying, erc20Abi, "mint", [account!, units]);
      await transact(underlying, erc20Abi, "approve", [factory.cash, units]);
      await transact(factory.cash, wrapperAbi, "wrap", [account!, units]);
    }
    await running; await refresh();
    return 1;
  },
};
const unitsOf = (i: number, thousands: number) => BigInt(Math.round((thousands * K * 10 ** decimals[i]!) / db.price[i]));

(window as any).Model = api;
const provider = ethereum();
provider?.on?.("accountsChanged", (list: Address[]) => { use(list[0] ?? null); void refresh().catch(() => {}); });
// The home page opens at once; the other pages say that they are reading until the first answer of the chain.
const script = document.createElement("script");
script.src = "app.js";
document.body.append(script);
while (!(await refresh().then(() => true, () => false))) await new Promise((r) => setTimeout(r, 2_000));
setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, POLL);

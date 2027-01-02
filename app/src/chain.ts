/**
 * Every figure of the site comes from here. Nothing is stored by the site: public values are read from the contracts,
 * private ones are decrypted by the account in use (a passkey or a wallet), and limits are computed from both at the live price.
 * Amounts given to the pages are in thousands of dollars; `null` means "this account cannot read it".
 */
import { packedCall } from "./pack";
import { encryptWorker, net, close, open as openPrivate, record, rules as gathering, servers } from "./net"; // first: it replaces the fetch of the page
import { follow, realNow } from "./clock"; // then this: it gives the page the time of the chain
import { isLate, isRefusal, otherwise, relayerSaid, tryRival } from "./refusal";
import { insist, toBoth } from "./send";
import { GROUP, Snapshot } from "./snapshot";
import { forget, keep, known, recall, pairings, keepPairings } from "./memory";
import { openMailbox, type Mailbox } from "./letters";
import { readPairing } from "./letter";
import { MINT_MAX, roundAsset, roundCash } from "./round";
import type { Account as ByOrder, Key, Order } from "./account"; // loaded only if someone chooses it
import { accountsOf, deviceAccounts, forgetGuest, guestAccounts, guestIsPostQuantum, hasGuest, keepKind, newAccounts, signIn } from "./passkey";
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaBscTestnet, hardhat as zamaLocal, sepolia as zamaSepolia } from "@zama-fhe/sdk/chains";
import { cleartext } from "@zama-fhe/sdk/cleartext";
import { createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, custom, decodeEventLog, decodeFunctionData, encodeFunctionData, formatTransactionReceipt, getAddress, http, keccak256, multicall3Abi, parseTransaction, toHex, TransactionNotFoundError, type Abi, type Address, type Hex, type LocalAccount, type TransactionReceipt, type Transport } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet, foundry } from "viem/chains";
import vaultJson from "../../deployments/abi/FiligraneVault.json";
import factoryJson from "../../deployments/abi/FiligraneFactory.json";
import assetJson from "../../deployments/abi/TestAsset.json";
import wrapperJson from "../../deployments/abi/ERC7984ERC20Wrapper.json";

const vaultAbi = vaultJson as Abi, factoryAbi = factoryJson as Abi, assetAbi = assetJson as Abi, wrapperAbi = wrapperJson as Abi;
/** The access list of the Zama Protocol. Read-only access is given there, one contract at a time, until a date. */
const aclAbi = [
  { type: "function", name: "delegateForUserDecryption", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "address" }, { type: "uint64" }], outputs: [] },
  { type: "function", name: "revokeDelegationForUserDecryption", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "address" }], outputs: [] },
] as const satisfies Abi;
const aclAddress = () => (local ? zamaLocalStack : zamaBscTestnet).aclContractAddress as Address;
const erc20Abi = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
] as const satisfies Abi;

type Step = (text: string) => void;
type Seat = "public" | "lender" | "fund";
/** Accounts of the demo that a visitor can read as. */
type Role = "lenderA" | "lenderB" | "fund";
interface Factory { address: Address; cash: Address; assets: { token: Address; feed: Address; tiers: string[]; ltv: number[]; floor: string }[]; delays: Record<string, number> }
const NO_ASSET = 255; // the amount of an operation is in cash; otherwise in units of this asset, shown at the live price
const ZERO = `0x${"0".repeat(64)}`;
const CASH = 1e6; // the cash token has 6 decimals
const K = 1e3; // pages count in thousands of dollars
const MAX_VAULTS = net.on ? 2 : 12, MAX_OPERATIONS = net.on ? 6 : 25, MAX_TERMS = net.on ? 6 : 30, POLL = net.on ? 30_000 : 8_000;
const WAIT = net.on ? 60_000 : 10_000; // the mixnet adds about a second to each request, and more to the first ones
const VAULT_STATES = ["open", "confirming", "sale", "tallied", "settled"] as const;
const KINDS = ["Deposit", "Withdraw", "Lend", "Register", "Repay", "Release", "Add cash", "Withdraw cash", "Buy", "Bid", "Tender offer", "Tender loan"];

const config = (await (await fetch("deployment.json")).json()) as { chainId: number; factories: { demo: Factory; standard: Factory }; story: { vault?: Address; refused: Hex; accepted: Hex }; demo: { open: Address; all: Address[]; readers?: Record<Role, Address> } | null; viewers?: Record<Role, Hex> | null; guardian?: { vault: Address; every: number; same: boolean; steps: { at: number; what: string; times: number; hash: Hex }[] }; accounts?: { factory: Address; protocolConfig: Address; signed?: { factory: Address } }; tenders?: boolean };
const local = config.chainId === 31337;
const chain = local ? foundry : bscTestnet;
const rpcUrl = local ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com";
/** A block takes half a second. viem asks every four seconds by default, which a visitor waits for at each transaction. */
const pollingInterval = local ? 200 : net.on ? 1_500 : 500;
/** The public node spreads requests over several machines: after three more blocks, none of them answers with an older state. */
const mined = async (hash: Hex, confirmations = local ? 1 : 3) => {
  const quick = await brought(hash, confirmations), receipt = quick ?? await insist(client.waitForTransactionReceipt({ hash, confirmations }), () => nodes.again(hash));
  if (quick && net.on) void settled(hash).catch(() => {}).finally(() => nodes.forget(hash)); else nodes.forget(hash);
  minedAt = performance.now();
  return receipt;
};
/** A block can still be dropped in its first second. The transaction then waits for another one, and is sent again until it has it. */
async function settled(hash: Hex) {
  await new Promise((r) => setTimeout(r, 8_000));
  if (await client.getTransaction({ hash }).then((t) => !!t.blockHash, (e) => !(e instanceof TransactionNotFoundError))) return; // not the receipt: it weighs up to 45 KB
  await insist(client.waitForTransactionReceipt({ hash }), () => nodes.again(hash));
}
/** The events of one contract in a transaction that succeeded, in place of its receipt. Null if they do not come: it may have failed, or wait. */
async function events(hash: Hex, address: Address): Promise<TransactionReceipt | null> {
  for (let n = 0; n < 5; n++) {
    await new Promise((r) => setTimeout(r, n ? 1_000 : 600));
    const all = await client.getLogs({ address, fromBlock: height }).catch(() => []), logs = all.filter((l) => l.transactionHash === hash);
    if (logs.length) return { transactionHash: hash, status: "success", logs, blockNumber: logs[0]!.blockNumber } as unknown as TransactionReceipt;
  }
  return null;
}
/** The last block this page has heard of. */
let height = 0n;
/** The receipt that came with the answer of a node. For more than one block, one question checks that it is still there. */
async function brought(hash: Hex, confirmations: number) {
  if (!(await nodes.receipt(hash)) && nodes.holds(hash)) await nodes.again(hash).catch(() => {}); // the node answers when it is in a block
  const raw = await nodes.receipt(hash);
  if (!raw) return null;
  if (confirmations < 2) return formatTransactionReceipt(raw as never) as TransactionReceipt;
  await new Promise((r) => setTimeout(r, (confirmations - 1) * 500));
  if (net.on) return formatTransactionReceipt(raw as never) as TransactionReceipt; // `settled` checks it while the visitor goes on
  const [now, head] = await Promise.all([client.getTransactionReceipt({ hash }).catch(() => null), client.getBlockNumber({ cacheTime: 0 }).catch(() => 0n)]);
  return now?.blockHash === raw.blockHash && head >= now.blockNumber + BigInt(confirmations - 1) ? now : null;
}
let minedAt = -Infinity; // on the clock of the page: the one of the chain can go back
/** Some machines are later than that. Just after a transaction, an answer that ignores it is asked again. Nothing was sent when `late` matches. */
async function steady<T>(act: () => Promise<T>, late: RegExp): Promise<T> {
  for (;;) try { return await act(); } catch (error) { if (performance.now() - minedAt > 8_000 || !late.test(String((error as Error).message))) throw error; await new Promise((r) => setTimeout(r, 700)); }
}
/** Through the private connection, large questions leave packed. */
const smaller = (through: Transport): Transport => (options) => {
  let id: Promise<unknown> | null = null; // asked before each use of Zama's library, next to questions that take longer
  const made = through(options), request = (async (q: { method: string; params?: any[] }) => {
    if (q.method === "eth_chainId") return (id ??= made.request(q as never).catch((e) => { id = null; throw e; }));
    const [call, block, ...more] = q.params ?? [], packed = net.on && q.method === "eth_call" && !more.length && call.to && Object.keys(call).length === 2 ? packedCall(call.to, call.data, block) : null;
    return made.request((packed ? { ...q, params: packed } : q) as never);
  }) as typeof made.request;
  return { ...made, request };
};
/** The large reading of the page leaves alone: a small question in the same request would wait for its answer. */
const alone = http(rpcUrl, { retryCount: 4, timeout: WAIT })({ chain });
/** `ccipRead: false`: a contract, or a node that lies, can answer "ask this address instead" (ERC-3668), and viem would obey. The page chooses who it contacts. */
const client = createPublicClient({ ccipRead: false, chain, pollingInterval, transport: smaller(http(rpcUrl, { batch: { batchSize: 40 }, retryCount: 4, timeout: WAIT })), batch: { multicall: local ? false : { batchSize: net.on ? 16_384 : 1_024 } } });
/** The node above forgets receipts after a few hours. BNB Chain's own node keeps the two recorded loans. */
const ARCHIVE = "https://bsc-testnet.bnbchain.org";
/** For a wallet that does not know the chain. It asks its node from the address of the visitor, so it gets another one than the page, which could compare the two. */
const WALLET_NODE = local ? rpcUrl : "https://bsc-testnet.drpc.org";
const archive = local ? client : createPublicClient({ ccipRead: false, chain, transport: http(ARCHIVE, { retryCount: 4, timeout: WAIT }) });
/** The transactions of the accounts of the page go to both nodes. */
const nodes = toBoth(http(rpcUrl, { retryCount: 4, timeout: WAIT })({ chain }), http(ARCHIVE, { retryCount: 0, timeout: WAIT })({ chain }), (raw) => net.on && weighs(parseTransaction(raw).to));
/** An operation of a vault writes dozens of encrypted values: its receipt weighs up to 76 KB, ten seconds of the mixnet. */
const weighs = (to?: Address | null) => same(to, factory.address) || !!last?.get<Address[]>(factory.address, factoryAbi, "vaults")?.some((v) => same(v, to));
const sending = local ? http(rpcUrl, { retryCount: 4, timeout: WAIT }) : custom(nodes, { retryCount: 0 });
const factory = config.factories.demo;
const hello = { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' };
if (!local) {
  const { aclContractAddress: acl, kmsContractAddress, inputVerifierContractAddress, keyVerification } = zamaBscTestnet, proofs = [kmsContractAddress, inputVerifierContractAddress].map((a) => a.toLowerCase());
  const other = new URL(keyVerification.chain.network).host, PERSIST_ALLOWED = "0x1e2f86ba";
  gathering.hosts = [new URL(rpcUrl).host, other];
  gathering.steady = (host, { method, params }, result) => {
    const { to = "", data = "" } = params?.[0] ?? {};
    if (method === "eth_chainId") return "for good";
    if (host === other || proofs.includes(to.toLowerCase())) return "for a while"; // the signers of Zama's network, and its versions
    // A right to read an amount is never taken back. A missing one can still come.
    return to.toLowerCase() === acl.toLowerCase() && (data.length === 10 ? "for a while" : data.startsWith(PERSIST_ALLOWED) && /1$/.test(String(result)) && "for good");
  };
}
if (net.on && !local) { servers.push([rpcUrl, hello], [zamaBscTestnet.relayerUrl], [ARCHIVE, hello], [zamaSepolia.network as string, hello]); void openPrivate().catch(() => {}); }
const explorer = local ? null : "https://testnet.bscscan.com";

const read = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
  client.readContract({ address, abi, functionName, args } as never) as Promise<T>;
/** Zama's list of confidential tokens. A token that it withdraws keeps working in the contracts, so money can come back, but it should not go in. */
const REGISTRY: Address = "0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43", registryAbi = [{ type: "function", name: "isConfidentialTokenValid", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }] }] as const;
let withdrawn: { at: number; value: Promise<boolean> } | null = null;
/** Asked at most every ten minutes, with the other readings. Without an answer, nobody is stopped. */
const isWithdrawn = () => (withdrawn && performance.now() - withdrawn.at < 600_000 ? withdrawn : (withdrawn = { at: performance.now(), value: read<boolean>(REGISTRY, registryAbi, "isConfidentialTokenValid", [factory.cash]).then((ok) => !ok, () => { withdrawn = null; return false; }) })).value;
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------- wallet and decryption

const ethereum = () => (window as any).ethereum;
/** One account in use. A passkey gives two of them, so one person can play the fund and the lender in turn. */
interface Session {
  address: Address;
  /** Read-only: `address` is the account that gave access, and `reader` the key that decrypts in its place. */
  reader?: Address;
  /** Contracts whose amounts this reader may decrypt. */
  may: Map<Address, Promise<boolean>>;
  signer: LocalAccount | Address;
  /** An account that signs without sending: `address` obeys only the key in here, and `signer` carries its orders and pays the gas. */
  orders?: ByOrder;
  /** The creation of this account, while it is on its way. */
  hello?: Promise<unknown>;
  wallet: ReturnType<typeof createWalletClient>;
  sdk: ZamaSDK;
  /** A handle always means the same value, so each one is decrypted once. */
  clear: Map<string, bigint>;
  refused: Set<string>;
  /** Some amounts this account may read did not come out, for a technical reason. */
  failed?: boolean;
  /** What the memory of this browser held for this account, once it was looked up. */
  recalled?: "some" | "nothing";
  /** How many amounts it holds now. */
  kept?: number;
  /** The visitor asked for the amounts that wait. */
  wants?: boolean;
  /** The other keys of the account can be asked for here. Null for a wallet. */
  passkey?: boolean;
}
/** The account that pays the gas of a session. */
const payer = (s: Session) => s.wallet.account!.address;
let session: Session | null = null;
let keys: { lender: Session; fund: Session; helpers: Session[] } | null = null;
let account: Address | null = null;
let clear = new Map<string, bigint>();
let refused = new Set<string>();

// The local test stack signs for other gateway addresses than the SDK preset.
const zamaLocalStack = { ...zamaLocal, gatewayChainId: 100733346448153, verifyingContractAddressInputVerification: "0x6189F6c0c3E40B4a3c72ec86262295D78d845297", verifyingContractAddressDecryption: "0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721" } as const;

function memory() {
  const kept = new Map<string, unknown>();
  return { get: async (k: string) => kept.get(k) ?? null, set: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => void kept.delete(k) };
}

/**
 * How long an answer of Zama's relayer is waited for. It usually takes 3 to 10 seconds, and the library alone would wait for an
 * hour: one question that stays in the queue kept the page from asking again, and a new account from reading anything.
 */
const ANSWER = net.on ? 180_000 : 60_000;
function open(signer: LocalAccount | Address, as?: Address): Session {
  const own = typeof signer !== "string", address = getAddress(own ? signer.address : signer);
  const wallet = createWalletClient({ ccipRead: false, account: signer, chain, transport: own ? sending : custom(ethereum()) });
  const zamaChain = { ...(local ? zamaLocalStack : zamaBscTestnet), network: rpcUrl };
  const sdk = new ZamaSDK(createConfig({ chains: [zamaChain], publicClient: client, walletClient: wallet, storage: memory(), relayers: { [zamaChain.id]: local ? cleartext() : web({ offloadWorker: encryptWorker, batchRpcCalls: true, timeout: ANSWER }) }, telemetry: "off" } as never));
  return { address: as ?? address, reader: as && address, may: new Map(), signer: own ? signer : address, wallet, sdk, clear: new Map(), refused: new Set() };
}

function use(next: Session | null) {
  if (!same(next?.address ?? null, account)) closeMail();
  session = next;
  account = next?.address ?? null;
  clear = next?.clear ?? new Map();
  refused = next?.refused ?? new Set();
  api.own = vaults.find((v) => same(v.borrower, account))?.id ?? made.get(account ?? "") ?? null;
  db.cash.lender = db.cash.fund = null;
  db.payouts = db.forMe = [];
  db.tenders = db.tenders.map((t: any) => ({ ...t, asked: null, rate: null, mine: null }));
  db.reading = null;
  // What the previous account could read must not show under the name of the next one, even for a moment.
  db.loans = db.loans.map((l: any) => ({ ...l, claim: null, reserve: null, declared: null, alarm: null, told: null, sale: null }));
  db.offers = db.offers.map((o: any) => ({ ...o, rate: null }));
  db.ops = db.ops.map((o: any) => ({ ...o, amt: null, out: null }));
  api.ME = viewing ? { lender: viewing.role === "fund" ? null : account, fund: viewing.role === "fund" || !viewing.role ? account : null } : keys ? { lender: keys.lender.address, fund: keys.fund.address } : { lender: account, fund: account };
}
/** What was read for the previous account must not stay on the screen, nor overwrite what is read for this one. */
async function reread(near = false) {
  await running?.catch(() => {});
  await refresh(near);
}

/** The account being looked at, without the right to act. `role` is null when somebody shared it with this visitor. */
let viewing: { role: Role | null; address: Address } | null = null;
let before: Session | null = null;
const viewers = new Map<Role, Session>();
/** The keys of the demo readers are public on purpose: they own nothing and can only decrypt what the page shows. */
function viewerOf(role: Role): Session {
  const key = config.viewers?.[role], owner = config.demo?.readers?.[role];
  if (!key || !owner) throw new Error("This view is not ready yet. Try again later.");
  return viewers.get(role) ?? viewers.set(role, open(privateKeyToAccount(key), getAddress(owner))).get(role)!;
}
/** Shows everything as Lender A, Lender B or the fund sees it, or as an account that gave access to this one. Null goes back. */
async function viewAs(who: Role | Address | null) {
  if (!viewing) before = session;
  if (who === null) {
    const back = before;
    viewing = before = null;
    use(back);
  } else if (who.startsWith("0x")) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(who)) throw new Error("Enter an address.");
    if (!before) throw new Error("Sign in first, with the account that received the access.");
    // An account that only signs reads with its own permits. The network takes them for a value that was shared with it too.
    const next = { ...open(before.signer, getAddress(who)), ...(before.orders && { orders: before.orders, reader: before.address, hello: before.hello }) };
    const may = await mayRead(next, factory.cash).catch(() => { throw new Error("The access could not be checked. Try again in a minute."); });
    if (!may) throw new Error("This account did not give you access, or the access has ended.");
    viewing = { role: null, address: next.address };
    use(next);
  } else {
    const next = viewerOf(who as Role);
    viewing = { role: who as Role, address: next.address };
    use(next);
    const v = vaults.find((x) => same(x.id, config.demo?.open));
    // The page already knows this vault: its amounts show at once, and the next reading brings the rest.
    if (v) { around = [...vaults, ...around].filter((x) => x !== v); vaults = [v]; await arrange(next); return void refresh().catch(() => {}); }
  }
  await reread();
}
/** Throws when the chain does not answer: that is not a "no", and must never look like a private amount. */
const mayRead = (s: Session, contract: Address) => s.may.get(contract) ?? s.may.set(contract, s.sdk.delegations.isActive({ contractAddress: contract, delegatorAddress: s.address, delegateAddress: s.reader! }).catch((e) => { s.may.delete(contract); throw e; })).get(contract)!;

/** `sends`: the wallet sends its own transactions, through its own servers. Otherwise it only signs, and the page carries what it signs. */
async function connect(seat: "lender" | "fund" = "lender", sends = !config.accounts?.signed) {
  viewing = before = null;
  const provider = ethereum();
  if (!provider) throw new Error("No wallet found in this browser. A passkey needs no installation.");
  const [address] = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  const hexId = `0x${config.chainId.toString(16)}`;
  if (Number(await provider.request({ method: "eth_chainId" })) !== config.chainId) {
    try {
      await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error;
      await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: hexId, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [WALLET_NODE], blockExplorerUrls: explorer ? [explorer] : [] }] });
    }
  }
  if (!sends && address) { const { walletKey } = await import("./signed"); return signing(walletKey(provider, address), seat, false); }
  keys = null; guest = false;
  use(address ? open(address) : null);
  void reread().catch(() => {});
}

type Made = ReturnType<typeof guestAccounts>;
/** `pq`: the two seats are held by post-quantum accounts. Otherwise a new passkey signs for accounts that the chain checks itself, if this chain has them. */
async function passkey(create: boolean, seat: "lender" | "fund", pq = false) {
  if (create && !pq && config.accounts?.signed) { const { createPasskey, passkeyKey } = await import("./signed"); return signing(passkeyKey(await createPasskey()), seat, true); }
  const got = create ? null : await signIn();
  if (got && !pq && config.accounts?.signed) {
    const signed = await import("./signed"), known = await signed.found(got);
    if (known) return signing(signed.passkeyKey({ id: known.id, publicKey: await whichKey(known) }), seat, true, known.firstKeyHash);
  }
  const made = got ? accountsOf(got) : await newAccounts(), next = pq ? await postQuantum(made) : {};
  guest = false;
  enter({ ...made, ...next }, seat);
}
/** Which of the two public keys that a sign-in leaves possible is the right one: the one whose account exists, or that an account knows. */
async function whichKey(found: import("./signed").Found): Promise<Hex> {
  const id = `passkey ${toHex(found.id)}`, before = known.get(id) as Hex | null;
  if (before && found.keys.includes(before)) return before; // this browser has met it: the chain is not asked about it again
  const key = await searchKey(found);
  known.set(id, key);
  return key;
}
async function searchKey(found: import("./signed").Found): Promise<Hex> {
  const { kind, askAgain } = await import("./signed"), { factory } = config.accounts!.signed!, { abi, factoryAbi } = kind(0n);
  const used = await Promise.all(found.keys.map(async (key) => {
    const hash = keccak256(key), homes = await Promise.all([0n, 1n].map((n) => read<Address>(factory, factoryAbi, "accountOf", [found.firstKeyHash ?? hash, n])));
    return (await Promise.all(homes.map(async (home) => !!(await client.getCode({ address: home })) && (await read<boolean>(home, abi, "isKey", [hash]))))).some(Boolean);
  }));
  const at = used.indexOf(true);
  if (at >= 0) return found.keys[at]!;
  if (found.firstKeyHash) throw new Error("This passkey was never added to the account. Sign in with the first one.");
  return askAgain(found);
}
/** Two accounts for one key that only signs, a lender and a fund. The page carries the orders, so they follow the private connection. */
async function signing(key: Key, seat: "lender" | "fund", isPasskey: boolean, firstKeyHash = key.keyHash) {
  const [{ Account }, { kind }] = await Promise.all([import("./account"), import("./signed")]), made = deviceAccounts(firstKeyHash);
  const network = { client: client as any, zama: local ? zamaLocalStack : zamaBscTestnet, factory: config.accounts!.signed!.factory, protocolConfig: config.accounts!.protocolConfig, known, now: () => Math.floor((globalThis as any).chainNow() / 1000), patience: ANSWER };
  const [lender, fund] = await Promise.all((["lender", "fund"] as const).map(async (name, n): Promise<Session> => {
    const orders = await Account.open(network, kind(BigInt(n)), key, firstKeyHash);
    return { ...open(made[name]), address: getAddress(orders.address), orders, passkey: isPasskey };
  }));
  guest = false;
  enter({ lender: lender!, fund: fund!, helpers: made.helpers }, seat);
}
/** A second passkey for the two accounts, so that they outlive the device of the first one. The new key signs that it joins, the one in use adds it. */
async function addPasskey(step: Step) {
  const { createPasskey, passkeyKey } = await import("./signed"), { joinOf } = await import("./account"), both = [keys!.lender, keys!.fund];
  step("Creating the second passkey");
  const next = passkeyKey(await createPasskey(both[0]!.orders!.firstKeyHash));
  for (const [i, s] of both.entries()) {
    const { kind, address } = s.orders!, joined = await next.sign(joinOf(kind, config.chainId, address, next.keyHash));
    step(`Adding it, ${i + 1} of 2`);
    await order(s, address, kind.abi, "addKey", [next.publicKey, joined]);
  }
  return 1;
}
/** What the accounts in use come from, to open them again after a recovery. Never stored. */
let opened: Made | null = null;
/** The two seats of a visitor, held by post-quantum accounts. Their library is loaded here, so that nobody else waits for it. */
async function postQuantum(made: Made) {
  opened = made;
  const [{ Account }, { KIND, keyFrom }] = await Promise.all([import("./account"), import("./postquantum")]);
  const zama = local ? zamaLocalStack : zamaBscTestnet, now = () => Math.floor((globalThis as any).chainNow() / 1000);
  const network = { client: client as any, zama, ...config.accounts!, known, now, patience: ANSWER };
  const seat = async (name: "lender" | "fund"): Promise<Session> => {
    const { seed, carrier } = made.postQuantum(name), orders = await Account.open(network, KIND, keyFrom(seed, local));
    return { ...open(carrier), address: getAddress(orders.address), orders };
  };
  const [lender, fund] = await Promise.all([seat("lender"), seat("fund")]);
  return { lender, fund };
}
/** The accounts whose key waits for its turn in this browser. The secret of the file is not kept. */
const RECOVERING = "filigrane.recovering";
const recovering = (): Address[] => { try { const all = JSON.parse(localStorage.getItem(RECOVERING) ?? "[]"); return Array.isArray(all) ? all : []; } catch { return []; } };
const keepRecovering = (all: Address[]) => { try { if (all.length) localStorage.setItem(RECOVERING, JSON.stringify(all)); else localStorage.removeItem(RECOVERING); } catch { /* the file is asked again */ } };
const seats = () => [keys!.lender, keys!.fund];
/** What the chain says about the recovery of an account. `at` is when the key that waits takes its place, in milliseconds, or 0. */
async function recoveryAt(s: Session, address: Address) {
  const { abi } = s.orders!.kind;
  if (!(await client.getCode({ address }))) return { key: ZERO as Hex, number: 0n, holder: ZERO as Hex, next: ZERO as Hex, at: 0 };
  const [key, number, holder, [next, at]] = await Promise.all([read<Hex>(address, abi, "recoveryKey"), read<bigint>(address, abi, "recoveryNumber"), read<Hex>(address, abi, "keyHash"), read<[Hex, bigint]>(address, abi, "pending")]);
  return { key, number, holder, next, at: Number(at) * 1000 };
}
/** Chooses a recovery key for the two accounts. `save` gives the file to the person before the chain hears of it, so that no key is chosen that nobody has. */
async function makeRecovery(save: (name: string, text: string) => void, step: Step) {
  const { backupOf, choiceOf, recoveryKey } = await import("./recovery"), both = seats(), file = backupOf(config.chainId, both.map((s) => s.address));
  save(`filigrane-recovery-${both[0]!.address.slice(2, 8).toLowerCase()}.json`, JSON.stringify(file, null, 2));
  for (const [i, s] of both.entries()) {
    step(`Choosing it, ${i + 1} of 2`);
    await new Promise((r) => setTimeout(r, 30)); // the signature takes a moment: the words show first
    const { kind, address } = s.orders!, key = recoveryKey(file.secret, address, local);
    await order(s, address, kind.abi, "setRecoveryKey", [key.publicKey, key.sign(choiceOf(kind, config.chainId, address, key.publicKey))], 450_000n);
  }
  return 1;
}
/**
 * Gives the accounts of a recovery file to the keys in use: asks for it, or ends what was asked before. Without a file, goes on
 * with what this browser asked. Returns when the keys take their place, in milliseconds, or 0 once it is done.
 */
async function recover(text: string | null, step: Step) {
  const { readBackup, recoveryKey, replacementOf } = await import("./recovery"), both = seats(), file = text === null ? null : readBackup(text, config.chainId), lost = file?.accounts ?? recovering();
  if (lost.length !== both.length) throw new Error("Choose the recovery file.");
  if (lost.some((a) => both.some((s) => same(a, s.address)))) throw new Error("This file is for the accounts in use. Sign in with the new passkey first.");
  const made = config.accounts!.factory, { factoryAbi } = both[0]!.orders!.kind, now = (await chainTime()) * 1000;
  let latest = 0;
  for (const [i, s] of both.entries()) {
    const { kind, key } = s.orders!, address = lost[i]!, before = await recoveryAt(s, address), mine = before.next === key.keyHash;
    if (before.holder === key.keyHash || (mine && before.at <= now)) {
      step(`Finishing, ${i + 1} of 2`);
      if (!same(await read<Address>(made, factoryAbi, "accountOf", [key.keyHash]), address)) await transact(made, factoryAbi, "finishRecovery", [address], purse(s));
      continue;
    }
    if (mine) { latest = Math.max(latest, before.at); continue; }
    if (!file) throw new Error("This recovery was cancelled, or another key was asked for. Choose the recovery file to ask again.");
    if (before.key === ZERO) throw new Error("This account has no recovery key.");
    step(`Asking, ${i + 1} of 2`);
    await new Promise((r) => setTimeout(r, 30));
    const deadline = BigInt(now / 1000 + 600), message = replacementOf(kind, config.chainId, address, key.keyHash, before.number, deadline), old = recoveryKey(file.secret, address, local);
    if (old.publicKey !== before.key) throw new Error("This file was replaced by a later one.");
    await transact(address, kind.abi, "startRecovery", [deadline, key.publicKey, await key.sign(message), old.sign(message)], purse(s));
    latest = Math.max(latest, (await recoveryAt(s, address)).at);
  }
  keepRecovering(latest ? lost : []);
  if (latest) return latest;
  for (const [i, s] of both.entries()) s.orders!.moved(lost[i]!);
  enter({ ...opened!, ...(await postQuantum(opened!)) }, same(account, both[1]!.address) ? "fund" : "lender");
  await reread().catch(() => {});
  return 0;
}
/** What the window of the account shows. Null: with the private connection, an account that did nothing yet is not named to a server. */
async function recoveryState(asked = false) {
  const wait = Number(await read<bigint>(config.accounts!.factory, keys!.fund.orders!.kind.factoryAbi, "recoveryDelay")) * 1000, mine = recovering().length > 0;
  if (!asked && seats().some(discreetly)) return { known: false, set: false, threat: 0, mine, wait };
  const both = await Promise.all(seats().map((s) => recoveryAt(s, s.address)));
  return { known: true, set: both.every((r) => r.key !== ZERO), threat: Math.max(...both.map((r) => r.at)), mine, wait };
}
/** Any order cancels a key that waits. This one does nothing else. */
async function keepKey(step: Step) {
  step("Cancelling");
  for (const s of seats()) if ((await recoveryAt(s, s.address)).at) await inLine(s, async () => carry(s, await s.orders!.hello()));
  return 1;
}
/** An account that this browser has opened before: with the private connection, nobody is asked about it until it acts. Its gas is then checked at that moment. */
const discreetly = (s: Session) => net.on && !guest && !!s.orders?.met;
/** Accounts made by the page, for someone who only wants to try. */
let guest = false;
function enter(made: { lender: LocalAccount | Session; fund: LocalAccount | Session; helpers: LocalAccount[] }, seat: "lender" | "fund", payer: "lender" | "fund" = seat) {
  viewing = before = null;
  const seated = (x: LocalAccount | Session) => ("sdk" in x ? x : open(x));
  keys = { lender: seated(made.lender), fund: seated(made.fund), helpers: made.helpers.map((h) => open(h)) };
  use(keys[seat]);
  if (!discreetly(keys[payer])) void fuel(1n, keys[payer]).catch(() => {}); // an empty account is filled in advance, so that the first action does not wait for it
  aside();
}

/** Passkey accounts start empty. The site gives them the test gas they need, against a small proof of work. */
const LEND_GAS = 330_000_000_000_000n; // 0.00033 tBNB, for a test lender: on BSC testnet a first-rank loan uses 1.7M gas, but the node asks for 2.5M and 10% more
const LOW_GAS = 1_900_000_000_000_000n; // under 0.002 tBNB, api/gas.js fills an account
/** The least gas of an offer that the page sends. It uses 1.3M at most on BSC testnet, but a node that prices it in the block of the offer before says less: some of its encrypted values are already there. The copy of Zama's contracts on a local node uses 2.9M. */
const OFFER_GAS = local ? 3_500_000n : 1_600_000n;
const LEAST: Record<string, bigint> = { offerLoan: OFFER_GAS };
const VOTE_GAS = 80_000_000_000_000n; // and a vote (0.4M)
let filling: Promise<void> | null = null;
/** Asks for test gas if the account in use has less than `need`, so that little is left behind in throwaway accounts. */
const fuel = async (need: bigint, who = session, has?: bigint) => { if (has !== undefined && has >= need) return; await filling?.catch(() => {}); await (filling = fill(need, who).finally(() => (filling = null))); };
/** What an account holds and its next number, in the same request as what else is asked now. */
const standing = (s: Session) => Promise.all([client.request({ method: "eth_getBalance", params: [payer(s), "latest"] }).then(BigInt), client.getTransactionCount({ address: payer(s), blockTag: "pending" })]);
async function fill(need: bigint, s: Session | null) {
  if (!s || s.reader || typeof s.signer === "string" || (await client.getBalance({ address: payer(s) })) >= need) return;
  if (local) return void (await (client as any).request({ method: "anvil_setBalance", params: [payer(s), "0xde0b6b3a7640000"] }));
  const day = Math.floor(Date.now() / 864e5);
  let nonce = 0;
  while (BigInt(keccak256(toHex(`${payer(s).toLowerCase()}:${day}:${nonce}`))) >> 240n) if (++nonce % 2_000 === 0) await new Promise((r) => setTimeout(r));
  const answer = await fetch("/api/gas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: payer(s), day, nonce }) });
  const { error, hash, signed } = (await answer.json().catch(() => ({}))) as { error?: string; hash?: Hex; signed?: Hex };
  if (!answer.ok) throw new Error(error ?? "The test gas could not be sent. Try again in a minute, or connect a wallet.");
  if (hash && signed) nodes.remember(hash, signed); // the page can send the gift again if a node loses it
  if (hash) await mined(hash, 1); // a machine that does not see the gas yet is asked again
  // Without a gift, the server found enough there: nothing will arrive, so the page does not wait for it.
  for (let n = 0; n < (hash ? 60 : 3) && (await client.getBalance({ address: payer(s) })) < need; n++) await new Promise((r) => setTimeout(r, 500));
}

/** Brings a test lender to this much test gas, taken from the account in use. */
async function share(to: Session, amount: bigint) {
  const lacks = amount - (await client.getBalance({ address: to.address }));
  if (lacks <= 0n) return;
  await fuel(lacks + 21_000n * (await gasPrice()));
  const from = session!;
  await mined(await inLine(from, () => submit(from, (nonce) => from.wallet.sendTransaction({ to: to.address, value: lacks, gas: 21_000n, account: from.signer, chain, ...nonce } as never))));
}
/** What an account must hold before it sends: viem offers up to 1.2 times the price of the node. */
const offered = (gas: bigint, at: bigint) => (gas * at * 13n) / 10n;
let price: { at: number; value: Promise<bigint> } | null = null;
/**
 * The price of gas, asked at most every 30 seconds. The public node advises 0.05 or 0.06 gwei, which 2 of the 10 validators of BSC
 * testnet take (1,200 blocks read on 1 January 2027): a transaction could wait 17 seconds for its turn. All of them take 0.1.
 */
const LOWEST = 100_000_000n, HIGHEST = 50n * LOWEST; // and a node that lies cannot make an account burn its gas
function gasPrice() {
  if (!price || Date.now() - price.at > 30_000) price = { at: Date.now(), value: client.getGasPrice().then((p) => (local ? p : p < LOWEST ? LOWEST : p > HIGHEST ? HIGHEST : p)).catch((e) => { price = null; throw e; }) };
  return price.value;
}

/** Creates an account that signs with an order that does nothing. After a failure, a minute goes by before the next try. */
function create(s: Session) {
  const made = inLine(s, async () => { if (!(await s.orders!.exists())) await carry(s, await s.orders!.hello()); });
  made.catch(() => setTimeout(() => (s.hello = undefined), 60_000));
  return made;
}
/** The same values, with a permit that the key of the account signs. */
async function readByOrder(s: Session, list: { handle: string; contract: Address }[]) {
  // An offer can be waiting for a lender that has never acted: its account is created first, or nothing could be read.
  if (!(await s.orders!.exists())) await (s.hello ??= create(s));
  const values = await s.orders!.reader.read(list.map((i) => ({ contract: i.contract, handle: i.handle as Hex })), s.reader && s.address);
  list.forEach((i, n) => s.clear.set(i.handle, values[n]!));
}
const tries = new Map<string, number>();
/** Zama's network decrypts 2,048 bits in one question at most. The type of a value is in its handle. */
const BITS: Record<number, number> = { 0: 2, 2: 8, 3: 16, 4: 32, 5: 64, 6: 128, 7: 160, 8: 256 };
function portions<T extends { handle: string }>(list: T[]): T[][] {
  const out: T[][] = [];
  let room = 0;
  for (const i of list) {
    const bits = BITS[parseInt(i.handle.slice(62, 64), 16)] ?? 256;
    if (bits > room) { out.push([]); room = 2_048; }
    out.at(-1)!.push(i); room -= bits;
  }
  return out;
}
/** Answers that did not come in time, and one amount that was read: see `otherwise`. */
let late = 0, readOnce: { handle: string; contract: Address; by: Session } | null = null;
/** A new permit also makes another question. Only where the page signs it by itself: nobody is asked to sign again for a server that is late. */
const renew = (s: Session) => { if (!s.orders && typeof s.signer !== "string") s.sdk = open(s.signer).sdk; };
/** Decrypts what this account may read. A handle it may not read stays null. A failure is remembered, to be shown. */
async function decrypt(items: { handle: string; contract: Address }[], s = session) {
  if (!s) return;
  let wanted = items.filter((i, n) => i.handle !== ZERO && !s.clear.has(i.handle) && !s.refused.has(i.handle) && items.findIndex((x) => x.handle === i.handle) === n);
  let unsure = false; // the chain did not say what this reader may read
  if (s.reader) {
    const open = await Promise.all(wanted.map((i) => mayRead(s, i.contract).catch(() => null)));
    unsure = open.includes(null);
    wanted = wanted.filter((_, i) => open[i]);
  }
  if (!wanted.length) return void (s.failed = unsure);
  const ask = async (list: { handle: string; contract: Address }[]) => {
    const asked = list.map((i) => ({ encryptedValue: i.handle as Hex, contractAddress: i.contract }));
    if (s.orders) return void (await readByOrder(s, list));
    const values = s.reader ? await s.sdk.decryption.delegatedDecryptValues(asked, s.address, { waitForPropagation: false }) : await s.sdk.decryption.decryptValues(asked);
    for (const i of list) s.clear.set(i.handle, BigInt(values[i.handle as Hex] as bigint | boolean));
  };
  let failures = 0;
  try {
    for (const some of portions(wanted)) { await ask(otherwise(some, late, s.orders && readOnce?.by === s ? readOnce : null)); readOnce = { handle: some[0]!.handle, contract: some[0]!.contract, by: s }; }
  } catch (error) {
    // A question that stays in the queue of the relayer: each of the others would wait as long. The next pass asks again, otherwise.
    if (isLate(error)) { late++; renew(s); s.failed = true; return; }
    // The visitor closed the wallet: asking again and again would be rude. "Try again" asks once more.
    if (/reject|denied by|user denied|request was closed/i.test(String((error as Error).message)) && !isRefusal(error)) { wanted.forEach((i) => s.refused.add(i.handle)); s.failed = true; return; }
    // One unreadable handle must not hide the others. After three failures in a row, the service is down: the next pass tries again.
    for (const i of wanted.filter((i) => !s.clear.has(i.handle))) {
      if (failures === 3) break;
      await ask([i]).then(() => { failures = 0; }, (e) => {
        if (!isRefusal(e)) return void failures++;
        // A node may lag behind the transaction that gave the right.
        const n = (tries.get(i.handle) ?? 0) + 1;
        tries.set(i.handle, n);
        if (n >= 3) s.refused.add(i.handle);
      });
    }
  }
  s.failed = unsure || wanted.some((i) => !s.clear.has(i.handle) && !tries.has(i.handle));
}
/** The letters of the guardians of this account, by vault. They come through the mixnet only, so with the private connection only. */
const mail = new Map<string, Mailbox>();
const closeMail = () => { for (const box of mail.values()) box.close(); mail.clear(); };
async function openMail() {
  const s = session;
  if (!net.on || !s || guest || s.reader) return;
  for (const [vault, code] of Object.entries(await pairings(s.address))) {
    if (s !== session || mail.has(vault)) continue;
    mail.set(vault, openMailbox(readPairing(code), (news) => {
      if (s !== session || !same(news.account, s.address) || !same(news.vault, vault)) return;
      // The guardian has already read these amounts for its owner. The next reading of the page finds them here and asks nobody:
      // it is not made now, or the node would see when the letters come.
      for (const [handle, value] of news.values) if (/^0x[0-9a-f]{64}$/i.test(handle)) s.clear.set(handle as Hex, BigInt(value));
      if (s.clear.size !== s.kept) { void keep(s.address, s.clear); s.kept = s.clear.size; }
      api.onchange?.();
    }));
  }
}
/**
 * What the page decrypts by itself. Zama's relayer sees which account asks, and when: an account that asks just after prices fell
 * says that it worries. So, with the private connection, an account that has read its amounts here before asks nothing on its own.
 * Its amounts come from the memory of this browser, and new ones wait until somebody asks for them. After an operation of this
 * account there is nothing to hide: everyone has just seen it onchain. Returns how many amounts wait. `along` are read with the
 * others, and never make a question by themselves.
 */
/** The outcome of an operation is being read: the other amounts let it pass, since the mixnet carries a few kilobytes a second. */
let urgent: Promise<unknown> | null = null;
async function asked(s: Session, items: { handle: string; contract: Address }[], along: typeof items = []): Promise<number> {
  const discreet = net.on && s === session && !guest && !s.reader;
  if (discreet && !s.recalled) { const kept = await recall(s.address); for (const [h, v] of kept) if (!s.clear.has(h)) s.clear.set(h, v); s.recalled = kept.size ? "some" : "nothing"; }
  const wait = new Set(items.map((i) => i.handle).filter((h) => h !== ZERO && !s.clear.has(h) && !s.refused.has(h)));
  await urgent;
  if (discreet && s.recalled === "some" && !s.wants && performance.now() - minedAt > 180_000) return wait.size;
  await decrypt(wait.size || !discreet ? [...items, ...along] : items, s);
  if (!s.failed) s.wants = false;
  if (discreet && s.clear.size !== s.kept) { await keep(s.address, s.clear); s.kept = s.clear.size; if (s.kept) s.recalled = "some"; }
  return 0;
}
/** Asks again for every amount that did not come out, or that waits. */
async function retry() {
  const s = session;
  if (!s) return;
  s.wants = true;
  s.refused.clear(); s.may.clear(); tries.clear();
  await reread();
  if (s.failed) throw new Error("The amounts still could not be decrypted. Try again in a minute.");
}
const value = (handle: string) => (handle === ZERO ? 0n : clear.get(handle));
const dollars = (units?: bigint | null) => (units === undefined || units === null ? null : Number(units) / CASH / K);
const amount = (handle: string) => dollars(value(handle));

// ---------------------------------------------------------------- reading

interface Vault { id: Address; borrower: Address; state: (typeof VAULT_STATES)[number]; raw: any }
const db: any = { loans: [], offers: [], ops: [], assets: ["BTC", "ETH", "BNB"], cash: { lender: null, fund: null }, exc: null, sale: null, past: null, reading: null, later: 0, forMe: [], payouts: [], votes: [], tenders: [], parts: [], vaults: 0, operations: 0, books: null, nap: { vote: null, sale: null }, delays: {} };
let vaults: Vault[] = [];
/** Offers that this page has taken. One attempt each: they leave the page with the answer, before the chain is read again. */
const taken = new Set<string>();
/** While looking as an account of the demo: the vaults that are not listed. Their votes and sales are public, so they still show. */
let around: Vault[] = [];
/** Vaults opened by this page, known before the next reading of the chain. */
const made = new Map<string, Address>();
let decimals: number[] = [];
const rules = config.factories.demo.assets.map((a) => ({ tiers: a.tiers.map(BigInt), ltv: a.ltv, floor: BigInt(a.floor) }));

/** Reads from one snapshot, which names no account. What is not in it is asked alone: only for an account that takes part in no vault, or in a vault that the snapshot had no room for. */
const from = (snapshot: Snapshot) => <T>(address: Address, abi: Abi, name: string, args: unknown[] = []): Promise<T> => {
  const known = snapshot.get<T>(address, abi, name, args);
  return known === undefined ? read<T>(address, abi, name, args) : Promise.resolve(known);
};
async function readVault(id: Address, look: ReturnType<typeof from> = read): Promise<Vault> {
  const get = <T>(name: string, args: unknown[] = []) => look<T>(id, vaultAbi, name, args);
  const [borrower, state, books, senior, junior, termsCount, opsCount, exception, sale, threshold, prices, coverage, watches, accepts, seats, published] = await Promise.all([
    get<Address>("borrower"), get<number>("state"), get<any[]>("books"), get<Address[]>("lenders", [0]), get<Address[]>("lenders", [2]), get<bigint>("termsCount"), get<bigint>("operationsCount"), get<any>("exception"), get<any[]>("sale"), get<bigint>("coverageThreshold"),
    Promise.all([0, 1, 2].map((i) => get<[bigint, boolean]>("priceOf", [i]))), get<string>("coverage"), get<[{ at: number }[], number]>("watches"), get<boolean>("acceptsDeclarations"), get<bigint>("invitesPerLender"), get<any[]>("publishedAnswer"),
  ]);
  const last = (n: bigint, max: number) => Array.from({ length: Math.min(Number(n), max) }, (_, k) => Number(n) - 1 - k);
  const [positions, terms, operations, bidders] = await Promise.all([
    Promise.all([...senior.map((a) => [0, a] as const), ...junior.map((a) => [2, a] as const)].map(async ([rank, who]) => ({ rank, who, ...(await get<any>("position", [rank, who])), offer: rank === 2 ? await get<any>("offerOf", [who]) : null, from: same(who, account) ? Number(await get<bigint>("overdueFrom", [rank, who])) : 0 }))),
    Promise.all(last(termsCount, MAX_TERMS).map(async (n) => ({ n, ...(await get<any>("terms", [n])) }))),
    Promise.all(last(opsCount, MAX_OPERATIONS).map(async (n) => ({ n, ...(await get<any>("operation", [n])) }))),
    sale[0] > 0 ? get<Address[]>("bidders", [sale[0]]) : Promise.resolve([]),
  ]);
  // A question about an account that has nothing here would only tell the node who is looking.
  const lends = [...senior, ...junior].some((a) => same(a, account)), round = sale[0] as number, [lot, soldInPart, refusedAt, declared] = await Promise.all([
    round > 0 ? get<[boolean, string, string[]]>("lot") : null, round > 0 && state === 0 ? get<boolean>("soldInPart", [round]) : false, lends ? get<number>("refusedAt", [account, false]) : 0,
    accepts ? Promise.all([...new Set([...senior, ...junior])].map(async (who) => ({ who, ...(await get<{ until: number; debt: string; maximum: string }>("declarationOf", [who])) }))) : [],
  ]);
  const tender = config.tenders ? await tenderOf(id, get, senior) : null;
  const own = account && sale[0] > 0 ? await Promise.all([get<any>("bidOf", [sale[0], account]), get<boolean>("isInvited", [account])]) : null;
  const voted = senior.some((a) => same(a, account)) && exception.round > 0 ? await get<boolean>("hasVoted", [exception.round, account]) : false;
  const collected = account && VAULT_STATES[state] === "settled" ? await Promise.all([0, 1, 2].map((rank) => get<boolean>("hasCollected", [rank, account]))) : [];
  return { id, borrower, state: VAULT_STATES[state]!, raw: { surplusLeft: surplusLeft(id, borrower, VAULT_STATES[state] === "settled" && sale[7] > 0n), coverage, published, tender, watches: watches[0], lastWatch: watches[1], accepts, declared: declared.filter((d) => d.until > 0), lot, soldInPart, refusedAt, seats: Number(seats), collected, books, positions, terms, operations, opsCount, exception, sale, threshold, prices, bidders, own, voted } };
}

/** Funds that can still collect what remains of their sale. No reader of the vault says it, so the call is tried, for every sold vault and whoever is looking. Once collected, it is never asked again. */
const surpluses = new Map<Address, boolean>(), collected = new Set<Address>();
function surplusLeft(id: Address, borrower: Address, some: boolean): boolean {
  if (!some || collected.has(id)) return false;
  void answer(id, "collectSurplus", [], borrower).then((no) => { const left = no === null; if (!left) collected.add(id); if (surpluses.get(id) !== left && (left || surpluses.has(id))) { surpluses.set(id, left); aside(); } }, () => {});
  return surpluses.get(id) ?? false;
}

/** The last tender of a vault, and what the account in use has to do with it. */
async function tenderOf(id: Address, get: <T>(name: string, args?: unknown[]) => Promise<T>, senior: Address[]) {
  const round = Number(await get<number>("tenderRound"));
  if (!round) return null;
  const [t, ...offers] = await Promise.all([get<any>("tender", [round]), ...senior.map((who) => get<any>("tenderOffer", [round, who]).then((o) => ({ who, ...o })))]);
  return { ...t, id, round, offers: offers.filter((o) => o.locked !== ZERO), seats: senior };
}

const usd = (i: number, units: bigint, price: bigint) => Number((units * price) / 10n ** 9n) / CASH / K;
/** Same marginal haircut as `Risk.weigh`, in asset units x 100. */
const weigh = (i: number, units: bigint) => {
  const { tiers, ltv } = rules[i]!, min = (a: bigint, b: bigint) => (a < b ? a : b);
  return min(units, tiers[0]!) * BigInt(ltv[0]! - ltv[1]!) + min(units, tiers[1]!) * BigInt(ltv[1]! - ltv[2]!) + min(units, tiers[2]!) * BigInt(ltv[2]!);
};

const busyWith = (v: Vault) => !!account && (same(v.borrower, account) || v.raw.positions.some((p: any) => same(p.who, account)) || v.raw.bidders.some((b: string) => same(b, account)));
let running: Promise<void> | null = null;
const refresh = (near = false) => (running ??= load(near).finally(() => (running = null)));
/** The private connection carries a few kilobytes a second. While a step of the story uses it, what only refreshes the page waits. */
let steps = 0, owed = false;
const aside = () => { if (net.on && steps) owed = true; else void reread().catch(() => {}); };
const undisturbed = <A extends unknown[], T>(act: (...args: A) => Promise<T>) => async (...args: A) => {
  steps++;
  try { return await act(...args); } finally { if (!--steps && owed) { owed = false; aside(); } }
};

/** The groups of the last vaults, as the last reading found them, and where this browser keeps those of an account. */
let recent: number[] = [];
const GROUPS = "groups ", pairs = (l: number[]) => Array.from({ length: Math.ceil(l.length / 2) }, (_, i) => l.slice(2 * i, 2 * i + 2));
/** The last reading, and the vaults that this page has just changed. */
let last: Snapshot | null = null;
const touched = new Set<string>();
/** `near`: just after an operation, only the group of the vault it changed and those of the account are read. The next reading takes the others. */
async function load(near = false) {
  const at = session, block = client.getBlock({ blockTag: "latest" }).then((b) => { if (b.number > height) height = b.number; follow(b.timestamp); });
  const me = account, fixed = [...(config.demo?.all ?? []), ...(config.story.vault ? [config.story.vault] : [])];
  // Through the private connection the page opens with the vault of the demo and those of this account. The others follow.
  const first = net.on && !api.loaded && !!config.demo, always = first ? [config.demo!.open] : fixed, mine = known.get(GROUPS + me)?.split(",").map(Number) ?? [];
  const feeds = factory.assets.flatMap(({ feed }) => ["latestRoundData", "decimals"].map((name) => ({ to: feed, name }))).concat({ to: factory.assets[0]!.feed, name: "shockBps" });
  const others = [...feeds.map(({ to, name }) => ({ to, data: encodeFunctionData({ abi: feedAbi, functionName: name as "decimals" }) })), ...factory.assets.map(({ token }) => ({ to: token, data: encodeFunctionData({ abi: assetAbi, functionName: "decimals" }) }))];
  const take = (groups: number[], more: Address[]) => Snapshot.take((q) => alone.request(q as never) as Promise<Hex>, { factory: factory.address, groups, more, tokens: [factory.cash], terms: MAX_TERMS, operations: MAX_OPERATIONS, others });
  // The first question holds what the last one found: usually, one is enough.
  const before = near && last ? last : null, listing = before?.get<Address[]>(factory.address, factoryAbi, "vaults") ?? [], changed = [...touched].map((t) => Math.floor(listing.findIndex((v) => same(v, t)) / GROUP)).filter((g) => g >= 0);
  const few = before && mine.length + changed.length > 0;
  touched.clear();
  const guessed = [...new Set([...(first || few ? [] : recent), ...changed, ...mine])], parts = await Promise.all([take(guessed.slice(0, 1), few ? [] : always), ...pairs(guessed.slice(1)).map((g) => take(g, []))]);
  const all = parts[0]!.get<Address[]>(factory.address, factoryAbi, "vaults")!, groupOf = (v: Address) => Math.floor(all.indexOf(v) / GROUP);
  // Where this account takes part is found here, in the list of everyone.
  const linked = !me ? [] : all.filter((v) => same(parts[0]!.get(v, vaultAbi, "borrower"), me) || [0, 2].some((rank) => parts[0]!.get<Address[]>(v, vaultAbi, "lenders", [rank])?.some((a) => same(a, me))));
  const latest = all.slice(-MAX_VAULTS), groups = [...new Set([...(first || few ? [] : latest), ...linked].map(groupOf))], missing = groups.filter((g) => !guessed.includes(g));
  recent = [...new Set(latest.map(groupOf))];
  if (me && net.on && linked.length) known.set(GROUPS + me, [...new Set(linked.map(groupOf))].join());
  parts.push(...(await Promise.all(pairs(missing).map((g) => take(g, [])))));
  last = (few ? [before, ...parts] : parts).reduce((a, b) => a.with(b));
  const look = from(last);
  if (account) void isWithdrawn(); // known before the first loan
  // The vaults of the demo and those of this account stay in the list, however many vaults visitors create.
  const wanted = all.filter((v) => linked.includes(v) || always.some((d) => same(d, v)) || (!first && latest.includes(v)));
  const listed = await Promise.all(wanted.map((v) => readVault(v, look)));
  Object.assign(db, { delays: factory.delays, real: config.factories.standard.delays, ltv: rules.map((r) => r.ltv[0]) });
  decimals = await Promise.all(factory.assets.map(({ token }) => look<number>(token, assetAbi, "decimals")));
  db.shock = Number(await look<bigint>(factory.assets[0]!.feed, feedAbi, "shockBps")) / 100;
  db.price = await Promise.all(factory.assets.map(async ({ feed }) => Number((await look<any[]>(feed, feedAbi, "latestRoundData"))[1]) / 10 ** (await look<number>(feed, feedAbi, "decimals"))));
  await block;
  if (session !== at) return; // the account changed on the way: the next pass reads for the new one
  // The loans of an account of the demo are only shown in the vault it shares with visitors.
  const shown = (v: Vault) => !viewing?.role || same(v.id, config.demo!.open);
  vaults = listed.filter(shown);
  around = listed.filter((v) => !shown(v));
  db.vaults = all.length;
  api.partial = first;
  await arrange(at, look);
  if (first) setTimeout(aside);
}

/** Decrypts what this account may read in the vaults, and prepares every figure of the page. */
async function arrange(at: Session | null, look: ReturnType<typeof from> = read, heard = false) {
  if (account) {
    const ask: { handle: string; contract: Address }[] = [], along: typeof ask = [];
    const me = (a: string) => same(a, account);
    // The figures do not wait for the published answers. They are drawn again when these come, or fail to.
    if (!heard) void hear(vaults.filter((v) => me(v.borrower) || v.raw.positions.some((p: any) => me(p.who))), look).then((some) => { if (some && session === at) return arrange(at, look, true).then(() => api.onchange?.()); }).catch(() => {});
    for (const v of vaults) {
      const add = (...handles: string[]) => handles.forEach((handle) => ask.push({ handle, contract: v.id })), r = v.raw, mine = me(v.borrower);
      const lender = r.positions.some((p: any) => p.rank === 0 && me(p.who));
      if (mine) add(...r.books[0], ...r.books[1], ...r.books[2], r.books[3]);
      if (r.lot && (r.own?.[1] || (mine && r.lot[0]))) add(...r.lot[2]);
      // The mask says every answer that the vault publishes, so the account asks for it once, and for none of the answers.
      const mask = (mine || lender) && maskOf(v);
      if (mask) { add(mask.mask); along.push({ handle: mask.next, contract: v.id }); }
      const [count, , checked, word] = r.published;
      if ((mine || lender) && (!mask || (mask.from < count && (checked !== r.coverage || (deafTo.get(word) ?? 0) > 1)))) add(r.coverage); // a later check, or a number that does not come
      for (const d of r.declared) if (mine || me(d.who)) add(d.debt, ...(me(d.who) ? [d.maximum] : []));
      for (const p of r.positions) if (mine || me(p.who)) add(p.claim, ...(p.rank === 2 ? [p.reserve] : []));
      for (const t of r.terms) if (mine || me(t.lender)) add(t.interestBps);
      for (const o of r.operations) if (me(o.actor) || me(o.counterparty)) add(o.amount, o.outcome);
      for (const p of r.positions) if (p.offer && (me(p.who) || me(p.offer.buyer))) add(p.offer.price, p.claim, p.reserve);
      if (r.exception.round > 0 && (mine || lender)) add(r.exception.feeBps);
      if (r.own?.[0].placed) add(r.own[0].amount);
      if (r.tender && mine) add(r.tender.asked, r.tender.rate);
      for (const o of r.tender?.offers ?? []) if (me(o.who)) add(o.rate, o.least, o.locked);
    }
    const balance = await look<string>(factory.cash, assetAbi, "confidentialBalanceOf", [account]);
    ask.push({ handle: balance, contract: factory.cash });
    const later = await asked(at!, ask, along);
    if (session !== at) return;
    db.cash.lender = db.cash.fund = amount(balance);
    // What the page may say about them: all of them, some, none, or nothing to read.
    db.later = later;
    db.reading = later ? "later" : !at!.failed ? (at!.clear.size ? "all" : "nothing") : at!.clear.size ? "some" : "none";
  } else { db.cash.lender = db.cash.fund = null; db.reading = null; }

  const own = vaults.find((v) => same(v.borrower, account));
  const open = vaults.filter((v) => v.state === "open").sort((a, b) => b.raw.positions.length - a.raw.positions.length);
  api.own = own?.id ?? made.get(account ?? "") ?? null;
  api.featured = (open.find((v) => same(v.id, config.demo?.open)) ?? open[0] ?? vaults.at(-1))?.id ?? null;
  if (!viewing?.role) db.operations = vaults.reduce((n, v) => n + Number(v.raw.opsCount), 0);
  const now = Date.now();
  db.loans = vaults.filter((v) => v.state === "open" || v.state === "confirming" || (v.state !== "settled" && v.raw.lot?.[0])).flatMap((v) => v.raw.positions.filter((p: any) => p.due > 0).map((p: any) => ({ id: `${v.id}${p.rank}${p.who}`, v: v.id, who: p.who, rank: p.rank === 0 ? 1 : 2, claim: amount(p.claim), reserve: p.rank === 2 ? amount(p.reserve) : null, due: p.due * 1000, accepts: v.raw.accepts, declared: declarationOf(v, p.who), alarm: alarmOf(v, p), told: p.rank === 0 ? toldOf(v) : null, alone: v.raw.positions.filter((q: any) => q.rank === 0).length === 1, sale: p.offer && BigInt(p.offer.buyer) !== 0n ? { buyer: p.offer.buyer, price: amount(p.offer.price) } : null })));
  db.offers = vaults.filter((v) => v.state === "open").flatMap((v) => v.raw.terms.filter((t: any) => !t.used && !taken.has(`${v.id}${t.n}`) && t.due * 1000 > now).map((t: any) => { const rate = value(t.interestBps); return { id: `${v.id}${t.n}`, n: t.n, v: v.id, to: t.lender, accepts: v.raw.accepts, rank: t.rank === 0 ? 1 : 2, days: Math.max(1, Math.round((t.due * 1000 - now) / 864e5)), due: t.due * 1000, rate: rate === undefined ? null : Number(rate) / 100 }; }));
  db.ops = vaults.flatMap((v) => v.raw.operations.map((o: any) => { const units = value(o.amount), out = value(o.outcome); return { id: `${v.id}${o.n}`, n: o.n, at: o.timestamp * 1000, v: v.id, who: o.actor, to: BigInt(o.counterparty) === 0n ? null : o.counterparty, kind: KINDS[o.kind], amt: o.asset === NO_ASSET || units === undefined ? dollars(units) : usd(o.asset, units, v.raw.prices[o.asset][0]), out: out === undefined ? null : Number(out), handle: o.amount }; })).sort((a: any, b: any) => b.at - a.at);
  /** Positions other lenders offer to this account. */
  db.forMe = vaults.filter((v) => v.state === "open").flatMap((v) => v.raw.positions.filter((p: any) => p.offer && same(p.offer.buyer, account)).map((p: any) => ({ id: `${v.id}${p.who}`, v: v.id, who: p.who, price: amount(p.offer.price), gets: value(p.claim) === undefined || value(p.reserve) === undefined ? null : dollars(value(p.claim)! + value(p.reserve)!), due: p.due * 1000 })));
  /** What a sold vault still owes to this account. */
  db.payouts = vaults.filter((v) => v.state === "settled" && account).flatMap((v) => {
    const { sale, positions, collected } = v.raw, owed = sale[5] as bigint[], paid = sale[6] as bigint[], out: any[] = [];
    for (const [rank, seat, field] of [[0, 0, "claim"], [1, 2, "reserve"], [2, 2, "claim"]] as const) {
      const p = positions.find((p: any) => p.rank === seat && same(p.who, account)), claim = p && value(p[field]);
      if (p && paid[rank]! > 0n && !collected[rank] && claim !== 0n) out.push({ id: `${v.id}${rank}`, v: v.id, rank, what: ["First-rank loan", "Reserve", "Second-rank loan"][rank], amt: claim === undefined ? null : dollars((claim * paid[rank]!) / owed[rank]!) });
    }
    if (same(v.borrower, account) && v.raw.surplusLeft) out.push({ id: `${v.id}s`, v: v.id, rank: null, what: "What remains", amt: dollars(sale[7]) });
    return out;
  });
  /** Tenders that take offers, are being counted, or still hold the money of their lenders. The figures are those that this account reads. */
  db.tenders = vaults.filter((v) => v.raw.tender).map((v) => {
    const t = v.raw.tender, closes = t.closesAt * 1000, over = closes + db.delays.proofWindow * 1000, mine = t.offers.find((o: any) => same(o.who, account)), rate = value(t.rate), place = v.raw.positions.find((p: any) => p.rank === 0 && same(p.who, account)), left = t.offers.some((o: any) => !o.refunded);
    const state = t.phase === 2 ? (left ? "refund" : "done") : t.phase === 3 || over < now || v.state !== "open" ? (left ? "refund" : "ended") : t.complete || closes < now ? "count" : "open";
    return { id: `${v.id}t${t.round}`, v: v.id, round: t.round, due: t.due * 1000, closes, state, lent: t.phase === 2, step: t.step, offers: t.offers.length, of: t.seats.length, fund: same(v.borrower, account), admitted: !!place, moves: !!place && place.due > 0 && place.due < t.due, later: !!place && place.due > t.due,
      asked: same(v.borrower, account) ? amount(t.asked) : null, rate: same(v.borrower, account) && rate !== undefined ? Number(rate) / 100 : null,
      mine: mine ? { amount: t.phase === 1 ? amount(mine.locked) : null, rate: value(mine.rate) === undefined ? null : Number(value(mine.rate)) / 100 } : null };
  }).filter((t) => t.state !== "ended" && (t.state !== "done" || t.fund || t.mine));
  const everyone = [...vaults, ...around];
  for (const v of everyone) {
    const e = v.raw.exception, fee = value(e.feeBps);
    v.raw.exc = e.round === 0 ? null : { v: v.id, round: e.round, points: e.points || e.grantedPoints, fee: fee === undefined || e.feeBps === ZERO ? null : Number(fee) / 100, ends: e.voteEnds * 1000, voted: v.raw.voted, votes: e.votesCast, of: v.raw.positions.filter((p: any) => p.rank === 0).length,
      // A yes copies the date that was asked for. If the dates differ, the last answer was no.
      state: e.phase !== 0 ? "open" : e.grantedUntil !== e.until ? "no" : e.grantedUntil * 1000 > now ? "yes" : "done" };
  }
  /** Votes in progress, for everyone. The vaults of this account come first, then those of the demo. */
  const near = (v: Vault) => (same(v.borrower, account) || v.raw.positions.some((p: any) => same(p.who, account)) ? 0 : config.demo?.all.some((d) => same(d, v.id)) ? 1 : 2);
  db.votes = everyone.filter((v) => v.state === "open" && v.raw.exc?.state === "open").sort((a, b) => near(a) - near(b)).slice(0, 4).map((v) => v.raw.exc);
  const ours = (v: { v: string }) => config.demo!.all.some((d) => same(d, v.v)), quiet = config.demo ? nap() : null;
  const inSale = everyone.filter((v) => v.state === "sale" || v.state === "tallied"), party = (v: Vault) => same(v.borrower, account) || !!v.raw.own?.[1] || v.raw.positions.some((p: any) => same(p.who, account));
  // Without a sale of their own, everyone sees the sale of the demo: one abandoned by a visitor must not hide it.
  const selling = inSale.findLast(party) ?? inSale.find((v) => config.demo?.all.some((d) => same(d, v.id))) ?? inSale.at(-1);
  db.sale = null;
  if (selling) {
    const { sale, bidders, own: bid, lot, prices } = selling.raw, mine = lot[0] && same(selling.borrower, account);
    const held = lot[2].map((h: string, i: number) => { const units = value(h); return (bid?.[1] || mine) && units !== undefined ? usd(i, units, prices[i][0]) : null; });
    const market = held.some((x: number | null) => x === null) ? null : held.reduce((a: number, b: number) => a + b, 0), pct = Number(sale[3]) / 100;
    db.sale = { v: selling.id, part: lot[0], fund: mine, held, market, pct, min: market === null ? null : (market * pct) / 100, bids: bidders, mine: bid?.[0].placed ? amount(bid[0].amount) : null, placed: !!bid?.[0].placed, invited: !!bid?.[1], ends: sale[1] * 1000, open: selling.state === "sale" && sale[1] * 1000 > now, lender: selling.raw.positions.some((p: any) => same(p.who, account)), seats: selling.raw.seats };
  }
  /** Why the vote or the sale of the demo is not there, when the reason is known. */
  db.nap = { vote: quiet && !db.votes.some((x: any) => ours(x) && x.ends > now) ? quiet : null, sale: quiet && db.sale && ours(db.sale) && !db.sale.open && !db.sale.bids.length ? quiet : null };
  /** Vaults that sold a part and went on. The amounts of such a sale are never published. */
  db.parts = everyone.filter((v) => v.raw.soldInPart).map((v) => ({ v: v.id, at: v.raw.sale[1] * 1000, bids: v.raw.bidders.length }));
  // The finished sale to show: one of this account, else the one of the full story, where every rank was at stake.
  const over = everyone.filter((v) => v.state === "settled"), settled = over.findLast(party) ?? over.find((v) => same(v.id, config.story.vault ?? null)) ?? over.at(-1);
  db.past = null;
  if (settled) {
    const [, endsAt, , , , owed, paid, surplus] = settled.raw.sale;
    db.past = { v: settled.id, at: endsAt * 1000, total: dollars(paid[0] + paid[1] + paid[2] + surplus), rows: [["First rank", dollars(paid[0]), dollars(owed[0])], ["Reserve", dollars(paid[1]), dollars(owed[1])], ["Second rank", dollars(paid[2]), dollars(owed[2])], ["The fund", dollars(surplus), null]] };
  }
  void openMail().catch(() => {});
  const next = JSON.stringify([account, api.partial, db, [...mail].map(([v, box]) => [v, box.reader.state(realNow() / 1_000)])]); // a silence has to show too
  if (next !== seen) {
    seen = next;
    api.loaded = true;
    api.onchange?.();
  }
}
let seen = "";

/**
 * The votes and the sale of the demo only exist while somebody visits the site. The page says that somebody is here when it
 * opens, then every three minutes while it is used. "soon": they are opening. "rest": the server reached its limit of the day.
 */
let mood: "awake" | "resting" | "away" | null = null, wokenAt = -Infinity, usedAt = 0;
for (const sign of ["pointerdown", "pointermove", "keydown", "scroll"]) addEventListener(sign, () => { usedAt = performance.now(); }, { passive: true, capture: true });
async function wake() {
  if (!config.demo || document.hidden || performance.now() - usedAt > 600_000 || performance.now() - wokenAt < 60_000) return;
  wokenAt = performance.now();
  mood = await fetch("/api/wake", { method: "POST" }).then(async (r) => (await r.json()).state, () => "away");
  // What opens now shows within seconds, and not at the next reading.
  for (let n = 0; n < 15 && (n === 0 || (db.nap.vote ?? db.nap.sale) === "soon"); n++) { await refresh().catch(() => {}); await new Promise((r) => setTimeout(r, net.on ? 15_000 : 2_500)); }
}
const nap = () => (mood === "resting" ? "rest" : mood === "awake" && performance.now() - wokenAt < 240_000 ? "soon" : null);
/** What a lender said it lent to the fund elsewhere. The fund reads the amount, never the maximum. */
function declarationOf(v: Vault, who: string | null) {
  const d = v.raw.declared.find((d: any) => same(d.who, who));
  return d && d.until * 1000 > Date.now() ? { until: d.until * 1000, debt: amount(d.debt), maximum: amount(d.maximum) } : null;
}
/**
 * The answers on coverage that the vaults publish under the masks of their readers (Masks.sol). Anyone can have them decrypted, and the
 * question names no account. It is asked for the whole group of eight vaults at once, always the same way, so that it says no more
 * than the reading of the chain: somebody who takes part in this group looks at it, whatever its vault and its rank.
 */
const words = new Map<string, bigint>(), deafTo = new Map<string, number>();
const maskOf = (v: Vault) => { const [, , , , who, readers] = v.raw.published as [number, number, string, string, string[], { seat: number; from: number; mask: string; next: string }[]], n = account ? who.findIndex((a) => same(a, account)) : -1; return n >= 0 && readers[n]!.seat > 0 ? readers[n]! : null; };
/** One question for each group of these vaults, if any answer of the group is new. Returns false if there was none. */
async function hear(list: Vault[], look: ReturnType<typeof from>): Promise<boolean> {
  const all = last?.get<Address[]>(factory.address, factoryAbi, "vaults") ?? [], groups = [...new Set(list.map((v) => Math.floor(all.indexOf(v.id) / GROUP)))].filter((g) => g >= 0), s = session!;
  const some = await Promise.all(groups.map(async (g) => {
    const answers = (await Promise.all(all.slice(g * GROUP, (g + 1) * GROUP).map((v) => look<any[]>(v, vaultAbi, "publishedAnswer")))).filter((a) => a[0] > 0).map((a) => a[3] as string);
    if (answers.every((h) => words.has(h))) return false;
    const ask = async (list: string[]) => { const { clearValues } = await s.sdk.decryption.decryptPublicValues(list as Hex[]); for (const h of list) words.set(h, BigInt((clearValues as any)[h])); };
    // One number that is not ready must not hide the seven others. The button that reads with the account comes back after two failures.
    await ask(answers).catch(() => Promise.all(answers.map((h) => ask([h]).catch(() => void deafTo.set(h, (deafTo.get(h) ?? 0) + 1)))));
    return true;
  }));
  return some.includes(true);
}
/** What the last published answer says to this account. */
function heard(v: Vault): bigint | undefined {
  const [count, , , word] = v.raw.published, mask = maskOf(v), held = mask && clear.get(mask.mask), said = words.get(word);
  if (!mask || held === undefined || held === null || said === undefined || mask.from >= count) return undefined;
  return ((said ^ held) >> BigInt((count - 1 + 28 * mask.seat) % 256)) & 1n;
}
/** Was the vault covered at its last check? Unknown if the last check came too soon after the last published answer. */
const covers = (v: Vault) => value(v.raw.coverage) ?? (v.raw.published[2] === v.raw.coverage ? heard(v) : undefined);
/** The last answer that the page can show, with its time when the chain gives it. */
function toldOf(v: Vault) {
  const own = v.raw.coverage === ZERO ? undefined : clear.get(v.raw.coverage), covered = own ?? heard(v), [, at, checked] = v.raw.published;
  return covered === undefined ? null : { covered: covered === 1n, at: own === undefined || v.raw.coverage === checked ? at * 1000 : null };
}
/** First check of this page that found a vault short. An answer kept before it may be a good one. */
const shortSince = new Map<Address, number>();
/** The problem that concerns a position: a missed due date of its own, or a shortfall of the vault for the first rank. `ready` is when it can ask for the public answer, 0 if a private check must come first. */
function alarmOf(v: Vault, p: any) {
  const { grace, alarmWindow } = db.delays, now = Date.now() / 1000;
  if (p.due > 0 && p.due < now) return value(p.claim) === 0n ? null : { kind: "overdue", ready: p.from * 1000 };
  if (p.rank !== 0) return null;
  const list = v.raw.watches.map((w: any) => w.at) as number[], next = (list[v.raw.lastWatch]! + grace / (list.length - 1)) * 1000;
  if (covers(v) !== 0n) return { kind: "shortfall", ready: 0, short: false, next };
  const kept = list.filter((at) => at > 0 && at >= (shortSince.get(v.id) ?? 0) && now < at + grace + alarmWindow);
  return { kind: "shortfall", ready: kept.length ? (Math.max(Math.min(...kept), v.raw.refusedAt) + grace) * 1000 : 0, short: true, next };
}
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
  // A second-rank loan past its date must stay covered too, and in full: its lender never voted for an exception.
  const late = v.raw.positions.reduce((t: number, p: any) => t + (p.rank === 2 && p.due > 0 && p.due * 1000 < Date.now() ? (amount(p.claim) ?? 0) : 0), 0);
  const limit = known ? Math.max(0, rows.reduce((t, r) => t + r.counted!, 0) + cure! - late) / (Number(v.raw.threshold) / 100) : null;
  return { rows, senior, limit, cash: cure, accepts: v.raw.accepts, short: known ? Math.max(0, senior! - limit!) : null, room: known ? Math.max(0, limit! - senior!) : null, exc: v.raw.exc, bonus: 100 - Number(v.raw.threshold) };
}

// ---------------------------------------------------------------- writing

/** Transactions leave one after the other. One line for each address that sends: an account that only signs and its purse are two sessions with one carrier: with a line each, they took the same number. */
const lines = new Map<string, { last?: Promise<unknown>; sent?: { nonce: number; at: number } }>();
const lineOf = (s: Session) => { const who = payer(s).toLowerCase(); return lines.get(who) ?? lines.set(who, {}).get(who)!; };
function inLine<T>(s: Session, send: () => Promise<T>): Promise<T> {
  const line = lineOf(s), turn = (line.last ?? Promise.resolve()).then(send, send);
  line.last = turn.catch(() => {});
  return turn;
}
/** Sends with the next number of the account. Just after a transaction, a machine may not count it yet. A wallet counts by itself. */
async function submit(s: Session, send: (nonce: { nonce?: number; chainId?: number; type?: "eip1559"; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }) => Promise<Hex>, count?: number) {
  if (typeof s.signer === "string") return send({});
  return steady(async () => {
    const known = count ?? (await client.getTransactionCount({ address: payer(s), blockTag: "pending" }));
    count = undefined; // asked again if this one is refused
    const line = lineOf(s), nonce = line.sent && Date.now() - line.sent.at < 20_000 ? Math.max(known, line.sent.nonce + 1) : known;
    const at = await gasPrice(); // with the number and the price, viem has nothing left to ask
    const hash = await send({ nonce, chainId: chain.id, type: "eip1559", maxFeePerGas: (at * 12n) / 10n, maxPriorityFeePerGas: at });
    line.sent = { nonce, at: Date.now() };
    return hash;
  }, /insufficient funds|exceeds the balance|nonce too low|lower than the current nonce/i);
}
/** The same call, as an order that the key of the account signs. The next one waits until this one is confirmed: orders are numbered. */
const order = (s: Session, address: Address, abi: Abi, functionName: string, args: unknown[], least = 0n) => inLine(s, async () => {
  const call = { address, abi, functionName, args };
  const gas = (await steady(() => client.estimateContractGas({ ...call, account: s.address, prepare: false } as never), /revert/i)) * 12n / 10n;
  return carry(s, await s.orders!.order(address, encodeFunctionData(call), gas > least ? gas : least));
});
async function carry(s: Session, signed: Order) {
  const carried = await s.orders!.carry(signed);
  const [at, [has, count]] = await steady(() => Promise.all([gasPrice(), standing(s)]), /./);
  await fuel(offered(carried.gas, at), s, has);
  let failure: unknown = new Error("The transaction failed onchain. Nothing moved.");
  let receipt = await submit(s, (nonce) => s.wallet.sendTransaction({ ...carried, account: s.signer, chain, ...nonce } as never), count).then(((hash) => mined(hash))).catch((error) => { failure = error; return null; });
  // Anyone can bring an order. If someone was faster, it was carried out all the same.
  if (receipt?.status !== "success") receipt = await s.orders!.landed(signed).catch(() => null);
  if (!receipt) throw failure;
  s.orders!.done(signed);
  return receipt;
}
/** The two public addresses of each guardian, so that the page can show it and stop it. */
const GUARDS = "filigrane.guards", ALL_POWERS = 7;
const readGuards = (): Record<string, unknown> => { try { return JSON.parse(localStorage.getItem(GUARDS) ?? "{}"); } catch { return {}; } };
const keepGuards = (all: Record<string, unknown>) => { try { localStorage.setItem(GUARDS, JSON.stringify(all)); } catch { /* private window */ } };
/** What the private connection said, if it is the one that failed. */
function privately(error: unknown): string | null {
  for (let e = error as Error | undefined, n = 0; e && n < 8; e = e.cause as Error | undefined, n++) { const said = /The private connection[^"\n]*/.exec(String(e.message)); if (said) return said[0]; }
  return null;
}
/** Zama checks each encrypted amount before it leaves. Without its answer there is nothing to send. */
const NO_PROOF = "The Zama network does not answer, so your encrypted amount was not sent. Try again in a minute.";
const LOOKING = "You are only looking. Open a test account to act.";
async function transact(address: Address, abi: Abi, functionName: string, args: unknown[], s = session!, { value = 0n, quick = false, least = LEAST[functionName] ?? 0n } = {}) {
  if (s.reader) throw new Error(LOOKING);
  if (s.orders) { const receipt = await order(s, address, abi, functionName, args, least); touched.add(address); return receipt; }
  const request = { address, abi, functionName, args, value, account: s.signer } as never;
  const hash = await inLine(s, async () => {
    // A lender paid by the account in use has just enough for its loan. The others keep a larger margin.
    const ours = (s === session || [session, keys?.lender, keys?.fund].some((k) => k && s === carriers.get(k)) || (guest && s === keys?.fund)) && typeof s.signer !== "string", estimate = () => client.estimateContractGas({ ...(request as object), prepare: false } as never);
    // A node refuses to estimate for an account that cannot pay: it is filled first, then asked again.
    const ask = () => Promise.all([gasPrice(), typeof s.signer === "string" ? [0n, undefined] as const : standing(s)]), all = ask();
    all.catch(() => {});
    const guess = ours ? await estimate().catch(async (e) => { if (!/insufficient funds|exceeds/i.test(String(e.message))) throw e; await fuel(LOW_GAS, s); return null; }).catch(() => null) : null;
    const enough = ((guess ?? (await steady(estimate, /revert|insufficient funds|exceeds/i))) * (keys && s !== session && s !== keys.fund ? 11n : 13n)) / 10n, gas = enough > least ? enough : least;
    const [at, [has, count]] = await all.catch(() => steady(ask, /./)); // a machine that is late can refuse the whole request
    if (ours) await fuel(offered(gas, at) + value, s, has); // the account that sends, which is not always the one that looks
    return submit(s, (nonce) => s.wallet.writeContract({ ...(request as object), chain, gas, ...nonce } as never), count);
  });
  const heavy = net.on && !local && typeof s.signer !== "string" && weighs(address) ? await events(hash, address) : null;
  if (heavy) { minedAt = performance.now(); void settled(hash).catch(() => {}).finally(() => nodes.forget(hash)); }
  const receipt = heavy ?? await mined(hash, quick ? 1 : undefined); // the story does not wait for the slowest machines: `steady` asks them again
  if (receipt.status !== "success") throw new Error("The transaction failed onchain. Nothing moved.");
  touched.add(address);
  return receipt;
}

async function encryptAs(s: Session, contractAddress: Address, ...values: bigint[]) {
  if (s.reader) throw new Error(LOOKING);
  // Nothing is sent onchain here: a node or a relayer that failed once is asked again.
  for (let n = 1; ; n++) try {
    const { encryptedValues, inputProof } = await s.sdk.encrypt({ values: values.map((v) => ({ value: v, type: "euint64" as const })), contractAddress, userAddress: s.address }).catch((cause) => { throw new Error(privately(cause) ?? NO_PROOF, { cause }); });
    return [...encryptedValues, inputProof] as Hex[];
  } catch (error) { if (n === 4) throw error; await new Promise((r) => setTimeout(r, 1_000 * n)); }
}
/** Amounts being encrypted while the transactions before theirs go through. Each one is used once. */
const ahead = new Map<string, Promise<Hex[]>>();
const sealFor = (contract: Address, values: bigint[]) => [account, contract, ...values].join();
function prepare(contract: Address, ...values: bigint[]) {
  const key = sealFor(contract, values), made = encryptAs(session!, contract, ...values);
  made.catch(() => ahead.delete(key)); // then it is tried again when it is needed
  ahead.set(key, made);
}
function encrypt(contract: Address, ...values: bigint[]) {
  const key = sealFor(contract, values), made = ahead.get(key);
  ahead.delete(key);
  return made ?? encryptAs(session!, contract, ...values);
}

async function allow(token: Address, vault: Address, step: Step) {
  if (await read<boolean>(token, assetAbi, "isOperator", [account!, vault])) return;
  step("Allow the vault to move the token");
  const time = Math.floor((globalThis as any).chainNow() / 1000);
  await transact(token, assetAbi, "setOperator", [vault, time + 30 * 86_400], undefined, { quick: true });
}

/** Test dollars are free, so the missing part is created first instead of failing. */
async function topUp(units: bigint, step: Step) {
  const handle = await read<string>(factory.cash, assetAbi, "confidentialBalanceOf", [account!]);
  await decrypt([{ handle, contract: factory.cash }]);
  if ((value(handle) ?? 0n) < units) await mintCash(roundCash(units), step);
}
/** Test money can be sent to anyone, so the carrier of an account that only signs gets it, and nobody is asked to sign for it. */
const purse = (s: Session): Session => (s.orders ? carriers.get(s) ?? carriers.set(s, open(s.signer)).get(s)! : s);
const carriers = new Map<Session, Session>();
async function mintCash(units: bigint, step: Step) {
  step("Getting test dollars");
  const by = purse(session!), to = account!;
  if (local) return void (await transact(factory.cash, assetAbi, "mint", [to, units], by));
  await wrapFor([to], units, by);
}
/** Creates test dollars and wraps the same round sum for each address, in one transaction instead of three. They pass through Multicall3 and leave it in the same call. */
async function wrapFor(people: Address[], each: bigint, by = session!) {
  const underlying = await read<Address>(factory.cash, wrapperAbi, "underlying"), through = chain.contracts!.multicall3!.address, total = each * BigInt(people.length);
  const calls: { target: Address; allowFailure: boolean; callData: Hex }[] = [], call = (target: Address, abi: Abi, functionName: string, args: unknown[]) => void calls.push({ target, allowFailure: false, callData: encodeFunctionData({ abi, functionName, args } as never) });
  for (let left = total; left > 0n; left -= MINT_MAX) call(underlying, erc20Abi as unknown as Abi, "mint", [through, left < MINT_MAX ? left : MINT_MAX]);
  call(underlying, erc20Abi as unknown as Abi, "approve", [factory.cash, total]);
  for (const to of people) call(factory.cash, wrapperAbi, "wrap", [to, each]);
  await transact(through, multicall3Abi as unknown as Abi, "aggregate3", [calls], by);
}

const cashUnits = (thousands: number) => BigInt(Math.round(thousands * K * CASH));

/** An encrypted operation. It succeeds onchain either way, so its real outcome is decrypted afterwards. */
async function operate(vault: Address, step: Step, name: string, args: unknown[], ...values: bigint[]) {
  step("Encrypting");
  const encrypted = await encrypt(vault, ...values);
  step("Confirming onchain");
  const receipt = await transact(vault, vaultAbi, name, [...args, ...encrypted]);
  if (name === "lend" || name === "register") taken.add(`${vault}${args[0]}`);
  const log = receipt.logs.filter((l) => same(l.address, vault)).map((l) => { try { return decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics }) as any; } catch { return null; } }).find((e) => e?.eventName === "OperationRecorded");
  let outcome = 1, fresh: Promise<void> | null = null;
  if (log) {
    step("Reading the outcome");
    if (!net.on) { fresh = reread(true); fresh.catch(() => {}); } // the new figures are read meanwhile. The mixnet is too narrow for both
    const reading = (async () => {
      for (let n = 0; n < 8 && !clear.has(log.args.outcome); n++) {
        refused.delete(log.args.outcome);
        await decrypt([{ handle: log.args.outcome, contract: vault }]);
        if (!clear.has(log.args.outcome)) await new Promise((r) => setTimeout(r, 3_000));
      }
    })();
    if (net.on) urgent = reading.catch(() => {}).finally(() => { urgent = null; void reread(true).catch(() => {}); });
    await reading;
    db.offers = db.offers.filter((o: any) => !taken.has(o.id));
    if (!clear.has(log.args.outcome)) throw new Error("The transaction went through, but its outcome cannot be read yet. See Activity.");
    outcome = Number(clear.get(log.args.outcome));
  }
  if (!net.on || !log) await (fresh ?? reread(true)); // through the mixnet the answer is shown first, and the figures follow
  return outcome;
}
/** Publishes an answer that only Zama's network can prove. The crank does it within seconds; this is for when it is away. */
async function publish(step: Step, handles: string[]) {
  step("Waiting for the proof");
  for (let n = 0; ; n++) {
    try {
      const r = await session!.sdk.decryption.decryptPublicValues(handles as Hex[]);
      return { values: handles.map((h) => (r.clearValues as any)[h] as bigint | boolean), proof: r.decryptionProof as Hex };
    } catch (error) { if (n === 7) throw error; await new Promise((r) => setTimeout(r, 3_000)); }
  }
}
/** Lets the crank go first, then does the public step itself. `done` tells from the chain that the step is over. */
async function settle(done: () => Promise<boolean>, act: () => Promise<unknown>, step: Step, what = "Waiting for the proof", patience = 5) {
  step(what);
  for (let n = 0; ; n++) { if (await done()) return; if (n >= patience) break; await new Promise((r) => setTimeout(r, local ? 100 : 3_000)); }
  try { await act(); } catch (error) { if (!(await done())) throw error; }
}
/** Time of the chain, in seconds. */
const chainTime = async () => Number((await client.getBlock()).timestamp);
/** Brings the proof of a verdict, or unfreezes the vault if the proof never came. */
async function resolveVerdict(v: Address, step: Step) {
  const waiting = async () => (await read<number>(v, vaultAbi, "state")) === 1;
  await settle(async () => !(await waiting()), async () => {
    const [inDefault, inPart, since] = await read<[string, string, number]>(v, vaultAbi, "verdict");
    if ((await chainTime()) > since + db.delays.proofWindow) return void (await transact(v, vaultAbi, "unfreeze", []));
    const { values, proof } = await publish(step, [inDefault, inPart]);
    await transact(v, vaultAbi, "resolveVerdict", [...values, proof]);
  }, step);
}
/** Frees the place of a repaid lender. False if something is still owed. */
async function closePlace(v: Address, rank: number, who: Address, step: Step) {
  const at = () => read<any>(v, vaultAbi, "position", [rank, who]);
  let p = await at();
  if (p.closeCheck === ZERO || (await chainTime()) >= p.closeAsked + 2 * db.delays.proofWindow) { step("Freeing its place"); await transact(v, vaultAbi, "requestClose", [rank, who]); p = await at(); }
  let empty = true;
  await settle(async () => (await at()).due === 0, async () => { const { values, proof } = await publish(step, [p.closeCheck]); empty = values[0] as boolean; if (empty) await transact(v, vaultAbi, "closePosition", [rank, who, true, proof]); }, step);
  return empty;
}
/** Gives, changes or ends the read-only access of an address: one transaction for the cash, one for each vault of this account. */
async function access(to: string, name: string, step: Step, ...end: bigint[]) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("Enter the address of the reader.");
  if (same(to, account)) throw new Error("This is your own address.");
  const acl = aclAddress(), mine = vaults.filter((v) => same(v.borrower, account) || v.raw.positions.some((p: any) => same(p.who, account))).map((v) => v.id);
  for (const [i, contract] of [factory.cash, ...mine].entries()) {
    step(`Confirming onchain, ${i + 1} of ${mine.length + 1}`);
    if (name.startsWith("revoke") && !(await endOf(to, contract))) continue;
    await transact(acl, aclAbi, name, [to, contract, ...end]);
  }
  return 1;
}
const endOf = async (to: string, contract: Address) => Number(await session!.sdk.delegations.getExpiry({ contractAddress: contract, delegatorAddress: account!, delegateAddress: getAddress(to) }));
const plain = async (vault: Address, step: Step, name: string, args: unknown[]) => { step("Confirming onchain"); await transact(vault, vaultAbi, name, args); await reread(true); return 1; };

// ---------------------------------------------------------------- attacks anyone can try from the Attack page

/** A fresh key, made in the browser and never funded: the stranger who tries to break in. */
let thief: { account: ReturnType<typeof privateKeyToAccount>; sdk: ZamaSDK } | null = null;
function stranger() {
  if (thief) return thief;
  const key = privateKeyToAccount(generatePrivateKey());
  return (thief = { account: key, sdk: open(key).sdk });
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
const named = (logs: readonly any[], v: Address, name: string) => logs.filter((l) => same(l.address, v)).map((l) => { try { return decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics }) as any; } catch { return null; } }).find((e) => e?.eventName === name);
/** The same round sum for every test lender: it is wrapped in public, so it must say nothing about the loan. */
const HELPER_CASH = 200_000n * BigInt(CASH);
/** Test dollars and a little gas for lenders played by the page. The account in use, a fund, pays. Safe to call again. */
async function supply(list: Session[]) {
  const held = await Promise.all(list.map((h) => read<string>(factory.cash, assetAbi, "confidentialBalanceOf", [h.address]))), poor = list.filter((_, i) => held[i] === ZERO);
  if (local) {
    for (const h of poor) await transact(factory.cash, assetAbi, "mint", [h.address, HELPER_CASH]);
    for (const h of list) await (client as any).request({ method: "anvil_setBalance", params: [h.address, "0xde0b6b3a7640000"] });
    return;
  }
  if (poor.length) {
    await Promise.all([wrapFor(poor.map((h) => h.address), HELPER_CASH), ...list.map((h) => share(h, LEND_GAS))]);
  } else await Promise.all(list.map((h) => share(h, LEND_GAS)));
}
/** The fund in use sends an offer at 2% to a lender played by the page, which answers with this amount. An offer still open is used again. */
async function lendAs(h: Session, v: Address, amount: bigint, due: number, ready = encryptAs(h, v, amount)) {
  const now = await chainTime(), position = await read<any>(v, vaultAbi, "position", [0, h.address]);
  let terms: bigint | number | undefined = find(v)?.raw.terms.find((t: any) => !t.used && t.rank === 0 && t.due > now && same(t.lender, h.address))?.n;
  if (terms === undefined) terms = named((await transact(v, vaultAbi, "proposeTerms", [0, h.address, 0, position.due || due, ...(await encrypt(v, 200n))])).logs, v, "TermsProposed").args.termsId;
  if (!(await read<boolean>(factory.cash, assetAbi, "isOperator", [h.address, v]))) await transact(factory.cash, assetAbi, "setOperator", [v, now + 30 * 86_400], h);
  return transact(v, vaultAbi, "lend", [terms, ...(await ready)], h);
}
/** Two lenders of the page that answer a tender. The story of the Play page uses the same ones. */
const rivalSeats = () => [keys!.helpers[3]!, keys!.helpers[2]!];
/** Their offers: one under the highest rate, one much lower, half of the sum each. Nobody reads them, the visitor included. */
async function rivalsAnswer(v: Address, amount: number, rate: number, list: Session[]) {
  await supply(list);
  const round = await read<number>(v, vaultAbi, "tenderRound"), sum = cashUnits(Math.min(amount / 2, Number(HELPER_CASH) / CASH / K / 4)), bps = Math.round(rate * 100);
  await Promise.all(list.map((h, i) => offerAs(h, v, round, [sum, BigInt(Math.round(bps * [0.5, 0.9][i]!)), 0n])));
}
async function offerAs(h: Session, v: Address, round: number, values: bigint[], ready = encryptAs(h, v, ...values), after: Promise<unknown> = Promise.resolve()) {
  if (!(await read<boolean>(factory.cash, assetAbi, "isOperator", [h.address, v]))) await transact(factory.cash, assetAbi, "setOperator", [v, (await chainTime()) + 30 * 86_400], h);
  const sealed = await ready;
  await after;
  return transact(v, vaultAbi, "offerLoan", [round, true, ...sealed], h);
}
/** Every step of a count, then the refunds. The server does it within seconds: this waits for it a little, then does what is left. */
/** `patience`: how many times it looks if the server of the demo has done a step, before it sends it. The story does not wait for it. */
async function count(v: Address, step: Step, by = session!, patience = 5) {
  const round = await read<number>(v, vaultAbi, "tenderRound"), get = () => read<any>(v, vaultAbi, "tender", [round]);
  step("The contract is choosing");
  for (let n = 0; n < 8; n++) {
    const t = await get(), now = await chainTime();
    if (t.phase !== 1 || now >= t.closesAt + db.delays.proofWindow) break;
    if (now < t.closesAt) {
      if (!t.complete) throw new Error("This tender still takes offers.");
      await new Promise((r) => setTimeout(r, (t.closesAt - now + 1) * 1_000)); // the last offer settles for a few seconds: its block could still be dropped
    }
    const at = t.step, moved = async () => { const x = await get(); return x.phase !== 1 || x.step !== at; };
    await settle(moved, () => transact(v, vaultAbi, "countTender", [], by), step, "The contract is choosing", patience);
  }
  const t = await get(), back = async () => (await Promise.all(t.lenders.map((who: Address) => read<any>(v, vaultAbi, "tenderOffer", [round, who])))).every((o) => o.refunded);
  // A refund that fails is skipped, even for want of gas: the least gas that a node finds "enough" pays one lender only.
  const least = 500_000n + 900_000n * BigInt(t.lenders.length);
  await settle(back, () => transact(v, vaultAbi, "refundTender", [round], by, { least }), step, "Giving back what was not lent", patience);
}
/** Waits for the transactions these accounts already sent, whose answer may have been lost. Then reads the chain again. */
async function caughtUp(...list: Session[]) {
  const count = (address: Address, blockTag: "latest" | "pending") => client.getTransactionCount({ address, blockTag });
  for (let n = 0; n < 20 && (await Promise.all(list.map(async (s) => (await count(payer(s), "latest")) < (await count(payer(s), "pending"))))).some(Boolean); n++) await new Promise((r) => setTimeout(r, 1_000));
  await running?.catch(() => {});
  await refresh();
}
/** Decrypts the outcome of an operation. Throws if it cannot be read: the visitor can try again. */
async function outcomeOf(handle: string, contract: Address, s = session!) {
  for (let n = 0; n < 8 && !s.clear.has(handle); n++) { s.refused.delete(handle); await decrypt([{ handle, contract }], s); if (!s.clear.has(handle)) await new Promise((r) => setTimeout(r, 3_000)); }
  if (!s.clear.has(handle)) throw new Error("The transaction went through, but its outcome cannot be read yet. Try again in a moment.");
  return Number(s.clear.get(handle));
}
/** The receipt of a recent operation, found again from its encrypted outcome. */
async function receiptOf(v: Address, outcome: string) {
  const last = await client.getBlockNumber(), logs = await client.getLogs({ address: v, fromBlock: last > 9_000n ? last - 9_000n : 0n, toBlock: last });
  const log = logs.find((l) => { try { const e = decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics }) as any; return e.eventName === "OperationRecorded" && e.args.outcome === outcome; } catch { return false; } });
  return log ? client.getTransactionReceipt({ hash: log.transactionHash! }) : null;
}

// ---------------------------------------------------------------- the story of the Play page

/** One fund and three rival lenders. The visitor is one of them, and the page plays the others. */
const cast = () => ({ fund: keys!.fund, you: keys!.lender, lenderB: keys!.helpers[3]!, lenderC: keys!.helpers[2]! });
type Cast = "fund" | "you" | "lenderB" | "lenderC";
type Rival = "you" | "lenderB" | "lenderC";
const RIVALS: Rival[] = ["you", "lenderB", "lenderC"];
/** What each account of the story does, in thousands of dollars and in percent. The visitor chooses its rate. */
const PLAN = { fund: 100, asked: 60, top: 5, offer: 40, lenderB: 2, lenderC: 4 };
/** What everyone sees of a transaction, whoever sent it and whatever its amount. */
export interface Trace { what: string; hash: Hex; gas: number; events: number }
type Receipt = Awaited<ReturnType<typeof transact>>;
/**
 * The parts of the story, by name. A step waits only for the parts it needs, and the parts of the next step are done while the
 * visitor reads. A part that fails is forgotten and done again the next time, unless the chain shows that it went through.
 */
const parts = new Map<string, Promise<any>>();
let traces: Trace[] = [];
/** True if transactions of this page may have gone through without an answer: after a failure, or after a reload. */
let unsure = true;
function part<T>(name: string, run: () => Promise<T>): Promise<T> {
  const key = `${keys!.fund.address}${name}`, begun = parts.get(key);
  if (begun) return begun;
  const work = run();
  parts.set(key, work);
  work.catch(() => { unsure = true; if (parts.get(key) === work) parts.delete(key); });
  return work;
}
const quick = { quick: true };
const saw = (what: string, receipt: Receipt) => { const trace = { what, hash: receipt.transactionHash, gas: Number(receipt.gasUsed), events: receipt.logs.length }; if (!traces.some((t) => t.hash === trace.hash)) traces = [...traces, trace]; api.story.onsee?.(); return trace; };
/** The vault of the story, read again when something may have gone through unseen. No amount is decrypted here. */
let found: any = null;
async function certain() {
  if (!unsure) return;
  await Promise.allSettled(parts.values());
  const all = Object.values(cast()), count = (address: Address, blockTag: "latest" | "pending") => client.getTransactionCount({ address, blockTag });
  for (let n = 0; n < 20 && (await Promise.all(all.map(async (s) => (await count(payer(s), "latest")) < (await count(payer(s), "pending"))))).some(Boolean); n++) await new Promise((r) => setTimeout(r, 1_000));
  for (const s of all) lineOf(s).sent = undefined;
  const vault = await read<Address>(factory.address, factoryAbi, "vaultOf", [cast().fund.address]);
  found = BigInt(vault) ? (await readVault(vault)).raw : null;
  if (found) { made.set(cast().fund.address, vault); if (!parts.has(`${cast().fund.address}vault`)) void part("vault", async () => vault); }
  unsure = false;
}
/** An operation already onchain: it must not be done twice. */
const already = (kind: string, who: Cast) => found?.operations.find((o: any) => KINDS[o.kind] === kind && same(o.actor, cast()[who].address));
const theVault = () => part("vault", async () => {
  const receipt = await transact(factory.address, factoryAbi, "createVault", [true], cast().fund, quick);
  const vault = receipt.logs.filter((l) => same(l.address, factory.address)).map((l) => decodeEventLog({ abi: factoryAbi, data: l.data, topics: l.topics }) as any).find((e) => e.eventName === "VaultCreated").args.vault as Address;
  made.set(cast().fund.address, vault);
  if (same(account, cast().fund.address)) api.own = vault;
  saw("The fund opens a vault", receipt);
  return vault;
});
const MULTICALL = chain.contracts?.multicall3?.address ?? bscTestnet.contracts.multicall3.address;
/** One public transaction brings all the test money: collateral for the fund, dollars and a little gas for the three lenders. Round sums, always the same. */
const money = () => part("money", async () => {
  const { fund } = cast(), btc = factory.assets[0]!.token, empty = (token: Address, who: Session) => read<string>(token, assetAbi, "confidentialBalanceOf", [who.address]).then((h) => h === ZERO);
  if (local && !(await client.getCode({ address: MULTICALL }))) { // every public chain has this contract, a fresh local node has not
    // @ts-expect-error: viem does not export it
    const { multicall3Bytecode } = await import("../node_modules/viem/_esm/constants/contracts.js");
    await (client as any).request({ method: "anvil_setCode", params: [MULTICALL, (await client.call({ data: multicall3Bytecode as Hex })).data] });
  }
  const [noBtc, ...rest] = await Promise.all([empty(btc, fund), ...RIVALS.map(async (who) => ({ to: cast()[who].address, poor: await empty(factory.cash, cast()[who]), lacks: LEND_GAS * (local ? 100n : 1n) - (await client.getBalance({ address: cast()[who].address })) }))]);
  const calls: { target: Address; value: bigint; callData: Hex }[] = [], call = (target: Address, abi: Abi, functionName: string, args: unknown[]) => calls.push({ target, value: 0n, callData: encodeFunctionData({ abi, functionName, args }) });
  if (noBtc) call(btc, assetAbi, "mint", [fund.address, roundAsset(unitsOf(0, PLAN.fund))]);
  const poor = rest.filter((r) => r.poor), total = HELPER_CASH * BigInt(poor.length);
  if (local) for (const { to } of poor) call(factory.cash, assetAbi, "mint", [to, HELPER_CASH]);
  else if (poor.length) {
    const underlying = await read<Address>(factory.cash, wrapperAbi, "underlying");
    call(underlying, erc20Abi, "mint", [MULTICALL, total]);
    call(underlying, erc20Abi, "approve", [factory.cash, total]);
    for (const { to } of poor) call(factory.cash, wrapperAbi, "wrap", [to, HELPER_CASH]);
  }
  for (const { to, lacks } of rest) if (lacks > 0n) calls.push({ target: to, value: lacks, callData: "0x" });
  if (calls.length) await transact(MULTICALL, multicall3Abi, "aggregate3Value", [calls.map((c) => ({ ...c, allowFailure: false }))], fund, { ...quick, value: calls.reduce((sum, c) => sum + c.value, 0n) });
});
/** Everything the fund encrypts: its collateral, then the sum it asks for and its highest rate. */
const sealedByFund = () => part("sealed fund", async () => { const [units, asked, top, proof] = await encryptAs(cast().fund, await theVault(), unitsOf(0, PLAN.fund), cashUnits(PLAN.asked), BigInt(PLAN.top * 100)); return { units: units!, asked: asked!, top: top!, proof: proof! }; });
const operator = (name: string, who: Session, token: Address) => part(name, async () => {
  const vault = await theVault();
  await money();
  if (!(await read<boolean>(token, assetAbi, "isOperator", [who.address, vault]))) await transact(token, assetAbi, "setOperator", [vault, (await chainTime()) + 30 * 86_400], who, quick);
});
interface Done { outcome: string; trace: Trace | null }
/** The result of an operation: found on the chain, or sent now. */
async function operation(kind: "Deposit" | "Tender offer", who: Cast, what: string, send: () => Promise<Receipt>): Promise<Done> {
  const vault = await theVault(), known = already(kind, who);
  if (!known) { const receipt = await send(); return { outcome: named(receipt.logs, vault, "OperationRecorded").args.outcome, trace: saw(what, receipt) }; }
  const receipt = await receiptOf(vault, known.outcome).catch(() => null);
  return { outcome: known.outcome, trace: receipt && saw(what, receipt) };
}
const deposited = () => part("deposit", () => operation("Deposit", "fund", "The fund adds collateral", async () => {
  const [vault, sealed] = await Promise.all([theVault(), sealedByFund(), operator("operator fund", cast().fund, factory.assets[0]!.token)]);
  return transact(vault, vaultAbi, "deposit", [0, sealed.units, sealed.proof], cast().fund, quick);
}));
/** The three lenders have to be known before the tender opens. */
const admitted = () => part("admitted", async () => {
  const vault = await theVault();
  await Promise.all(RIVALS.filter((who) => !found?.positions.some((p: any) => p.rank === 0 && same(p.who, cast()[who].address))).map((who) => transact(vault, vaultAbi, "admitLender", [0, cast()[who].address], cast().fund, quick)));
});
const live = (t: any, now: number) => !!t && t.phase === 1 && t.closesAt > now + 60;
const tendered = () => part("tender", async () => {
  await deposited();
  const vault = await theVault(), now = await chainTime();
  if (found?.tender && (found.tender.phase !== 1 || found.tender.complete || live(found.tender, now))) return { round: found.tender.round as number, trace: null };
  const [sealed] = await Promise.all([sealedByFund(), admitted()]);
  const receipt = await transact(vault, vaultAbi, "openTender", [midnight(now + 60 * 86_400), now + 3_600, sealed.asked, sealed.top, sealed.proof], cast().fund, quick);
  return { round: named(receipt.logs, vault, "TenderOpened").args.round as number, trace: saw("The fund asks its lenders for money", receipt) };
});
/** A rival encrypts its offer while the visitor thinks, and sends it as soon as the tender is open. */
const sealedBy = (who: "lenderB" | "lenderC") => part(`sealed ${who}`, async () => { const vault = await theVault(); if (who === "lenderC" && !already("Tender offer", "lenderB")) await sealedBy("lenderB").catch(() => {}); return encryptAs(cast()[who], vault, cashUnits(PLAN.offer), BigInt(PLAN[who] * 100), 0n); });
const NAMES: Record<Cast, string> = { fund: "The fund", you: "You", lenderB: "Lender B", lenderC: "Lender C" };
const answered = (who: Rival, rate = 0) => part(`offer ${who}`, () => operation("Tender offer", who, `${NAMES[who]} answer${who === "you" ? "" : "s"} in secret`, async () => {
  const vault = await theVault(), sealed = who === "you" ? encryptAs(cast().you, vault, cashUnits(PLAN.offer), BigInt(Math.round(rate * 100)), 0n) : sealedBy(who);
  const [{ round }, values] = await Promise.all([tendered(), sealed, operator(`operator ${who}`, cast()[who], factory.cash)]);
  return transact(vault, vaultAbi, "offerLoan", [round, false, ...values], cast()[who], quick);
}));
const rivals = () => Promise.all([answered("lenderB"), answered("lenderC")]);
/** The transactions of the count, whoever sent them. */
async function sawCount(vault: Address) {
  const last = await client.getBlockNumber(), logs = await client.getLogs({ address: vault, fromBlock: last > 9_000n ? last - 9_000n : 0n, toBlock: last });
  const count = logs.flatMap((l) => { try { const e = decodeEventLog({ abi: vaultAbi, data: l.data, topics: l.topics }) as any; return ["TenderCounted", "TenderEnded", "TenderRefunded"].includes(e.eventName) ? [{ hash: l.transactionHash!, name: e.eventName as string }] : []; } catch { return []; } });
  for (const { hash, name } of count) if (!traces.some((t) => t.hash === hash)) saw(name === "TenderRefunded" ? "What was not lent goes back to all three" : "The contract compares the offers", await client.getTransactionReceipt({ hash }));
}
const decided = (step: Step) => part("count", async () => {
  await Promise.all(RIVALS.map((who) => answered(who))); // all three first: the last offer also closes the tender, and must keep its own name
  const vault = await theVault();
  await count(vault, step, cast().fund, 0);
  await sawCount(vault).catch(() => {});
});
const story = {
  start() { if (!guest || !keys || keys.fund.orders) { guest = true; keepKind(false); traces = []; found = null; unsure = hasGuest(); enter(guestAccounts(), "lender", "fund"); } else if (!same(account, keys.lender.address)) use(keys.lender); },
  plan: PLAN,
  /** What the public saw of this story, in order. `onsee` is called at each new line. */
  traces: () => traces, onsee: null as (() => void) | null,
  /**
   * Each step ends when its transaction is confirmed. Its answer is encrypted: `answer` reads it, and takes longer.
   * Every part of a step that is already onchain is skipped, so it can be tried again.
   */
  async ask(step: Step): Promise<Trace | null> {
    story.start();
    await certain();
    step("Opening the vault");
    void money().catch(() => {}); // at the same time
    await theVault();
    void admitted().catch(() => {});
    if (!net.on) void sealedBy("lenderB").catch(() => {});
    step("Encrypting the sum");
    await sealedByFund();
    if (net.on) void sealedBy("lenderB").catch(() => {}); // two proofs at the same time would share a slow connection
    step("Confirming onchain");
    await deposited();
    const { trace } = await tendered();
    for (const work of [operator("operator you", cast().you, factory.cash), rivals()]) work.catch(() => {});
    return trace;
  },
  async offer(rate: number, step: Step): Promise<Trace | null> {
    story.start();
    await certain();
    if (!already("Tender offer", "you")) {
      const { round } = await tendered(), t = await read<any>(await theVault(), vaultAbi, "tender", [round]);
      if (!live(t, await chainTime())) { parts.delete(`${keys!.fund.address}tender`); unsure = true; await certain(); step("Asking again: the first request is over"); await tendered(); }
      step("Encrypting your offer");
    }
    void rivals().catch(() => {});
    const work = answered("you", rate);
    await new Promise((r) => setTimeout(r, 0));
    step("Encrypting your offer");
    return (await work).trace;
  },
  /** The count: two transactions that anyone can send, then the money that was not lent goes back. */
  async choose(step: Step): Promise<Trace | null> {
    story.start();
    await certain();
    step("Waiting for the two other lenders");
    await decided(step);
    aside(); // the other pages show this vault next: a reading begun before the refunds would miss them
    return traces.at(-1) ?? null;
  },
  /** The answer of a step, really decrypted by the account that may read it. 0 and 1: 1 if it went through. 2: what the visitor lent, in thousands. */
  async answer(n: number) {
    story.start();
    await certain();
    if (n < 2) { const { outcome } = await (n === 0 ? deposited() : answered("you")); return outcomeOf(outcome, await theVault(), cast()[n === 0 ? "fund" : "you"]); }
    const [seen] = await Promise.all([story.see("you"), Promise.all(RIVALS.map((who) => answered(who))).catch(() => {})]); // after a reload, the public side of the offers is found again
    if (seen.loans.you === null) throw new Error("Your loan cannot be read yet. Try again in a moment.");
    return seen.loans.you;
  },
  /** What one of the four can read. Amounts in thousands of dollars, rates in percent, null if this account cannot read them. */
  async see(who: Cast) {
    if (keys?.fund.orders) story.start(); // the story has its own accounts, ordinary ones
    const s = cast()[who], v = await current(), t = v.raw.tender, all = who === "fund", one = (k: Rival) => k === who;
    const offer = (k: Rival) => t.offers.find((o: any) => same(o.who, cast()[k].address))?.rate as string | undefined;
    const mine = [...(all ? [t.asked, t.rate] : []), ...RIVALS.flatMap((k) => [one(k) && offer(k), (all || one(k)) && claimOf(v, k)])].filter(Boolean) as string[];
    await decrypt(mine.map((handle) => ({ handle, contract: v.id })), s);
    const get = (h?: string) => (!h ? undefined : h === ZERO ? 0n : s.clear.get(h)), rate = (h?: string) => { const x = get(h); return x === undefined ? null : Number(x) / 100; };
    const each = <T>(f: (k: Rival) => T) => Object.fromEntries(RIVALS.map((k) => [k, f(k)])) as Record<Rival, T>;
    return { asked: all ? dollars(get(t.asked)) : null, top: all ? rate(t.rate) : null, rates: each((k) => (one(k) ? rate(offer(k)) : null)), loans: each((k) => (all || one(k) ? dollars(get(claimOf(v, k))) : null)) };
  },
  /** One lender really asks the network for the rate of a rival. */
  async pry(who: Rival) {
    if (keys?.fund.orders) story.start();
    const s = cast()[who], v = await current(), of = (k: Rival) => v.raw.tender.offers.find((o: any) => same(o.who, cast()[k].address)).rate as Hex, mine = of(who), other = of(who === "lenderB" ? "you" : "lenderB");
    const ask = (h: Hex) => open(s.signer).sdk.decryption.decryptValues([{ encryptedValue: h, contractAddress: v.id }]);
    return tryRival(async () => (await ask(mine))[mine] as bigint, async () => { await ask(other); return { said: null }; });
  },
};
const claimOf = (v: Vault, who: Cast) => v.raw.positions.find((p: any) => p.rank === 0 && same(p.who, cast()[who].address))?.claim as string | undefined;
for (const step of ["ask", "offer", "choose", "answer"] as const) (story as any)[step] = undisturbed(story[step] as (...args: any[]) => Promise<unknown>);
/** The vault of the story, as it is now. The lists of the page can be some seconds late. */
const current = async () => { await certain(); return readVault(await theVault()); };
/** A loan counted in days ends at midnight UTC. A lender can only sell its loan to one with the same due date, to the second. */
const midnight = (time: number) => Math.round(time / 86_400) * 86_400;
const until = async (days: number) => Number((await client.getBlock()).timestamp) + Math.round(days * 86_400);

const api: any = {
  live: true, loaded: false, /** Only the first vaults are read. */ partial: false, db, unit: { word: "thousands of dollars", size: 1e3 }, ME: { lender: null, fund: null }, own: null, featured: null, explorer, onchange: null,
  account: () => account, connect, refresh, books, net,
  state: (id: string | null) => find(id)?.state,
  kind: () => (keys ? "passkey" : account ? "wallet" : null),
  /** How the account in use signs. "sends" is a wallet that sends its transactions itself, so outside the private connection. */
  method: () => (!account ? null : !keys ? "sends" : guest ? "guest" : keys.fund.passkey === false ? "signs" : keys.fund.passkey ? "passkey" : "derived"),
  canSign: () => !!config.accounts?.signed, addPasskey,
  /** Accounts of this tab, without a passkey or a wallet. */
  guest: () => (guest && !!keys) || (!account && hasGuest()), async enterGuest(seat: "lender" | "fund", pq = false) { const made = guestAccounts(), next = pq ? await postQuantum(made) : {}; guest = true; keepKind(pq); enter({ ...made, ...next }, seat); }, story,
  /** Whether this chain has post-quantum accounts, and whether the account in use is one. */
  postQuantum: () => !!config.accounts, isPostQuantum: () => keys?.fund.orders?.kind.name.includes("Post-Quantum") ?? false,
  /** The recovery key of post-quantum accounts. */
  makeRecovery, recover, recoveryState, keepKey,
  passkey,
  /** Changes the account in use. With a wallet, both seats are the same account. */
  play(seat: Seat) { if (viewing) return; if (!keys || seat === "public" || same(account, keys[seat].address)) return; use(keys[seat]); if (!discreetly(session!)) void fuel(1n).catch(() => {}); void reread().catch(() => {}); },
  leave() {
    if (guest) forgetGuest();
    const gone = [session, keys?.lender, keys?.fund].flatMap((s) => (s ? [s] : [])), clean = forget(gone.map((s) => s.address));
    known.drop(gone.flatMap((s) => [s.address, ...(s.orders ? [s.orders.key.keyHash] : [])]));
    guest = false; keys = null; viewing = before = null; use(null);
    if (!net.on) return void reread().catch(() => {});
    // A question about this account that is still waiting, or asked again after a failure, would leave by the exit of the next one. A new page has none.
    close();
    void clean.finally(() => location.reload());
  },
  name: (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`,
  error: (e: unknown) => {
    if (e instanceof BaseError) {
      const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null, reason = revert?.data?.errorName;
      // The token speaks for itself, in words that the ABI of the vault does not have.
      if (/0xca86d8c9/.test(e.message)) return "The dollar token has blocked one of these addresses. Nothing moved. Only the operator of the token can change that.";
      if (/0xd93c0665/.test(e.message)) return "The dollar token is paused. Nothing moved. Try again later.";
      if (/reject|denied/i.test(e.message)) return "You closed the wallet request. Nothing was sent.";
      if (/insufficient funds|exceeds the balance|exceeds allowance/i.test(e.message)) return "This account has no test gas left. Nothing was sent. Try again in a minute.";
      // The network failed, not the contract: a transaction may have left just before, and its answer got lost.
      if (!revert) return "The network did not answer. This may have gone through all the same: look at Activity before you try again.";
      return ({ TermsUnavailable: "This offer is no longer available.", DifferentTerms: "This lender already has a loan here with another due date. It has to be the same.", TooEarly: "It is too early to ask again.", NotEnoughLenders: "An exception needs at least four first-rank lenders.", NoAlarm: "No answer is old enough yet. Check the coverage first, then wait.", NotDue: "This loan is not due yet.", Blocked: "The dollar token has blocked this account, so the fund cannot repay it. It cannot call the loan late.", NotAccepted: "This fund does not accept declarations.", NothingToProve: "There is nothing left to do here.", AlreadyVoted: "You already voted.", ExceptionInProgress: "Lenders are voting on an exception. New loans wait until it ends.", TooManyLenders: "This rank is full.", TooLate: "The time is over.", StalePrice: "The price feed has stopped. Try again later.", WrongState: "The vault has moved on. Look again in a moment.", NoInviteLeft: "You have used all your invitations for this round.", AlreadyInvited: "This account is already invited.", NothingToCollect: "There is nothing left to collect.", NoOffer: "This position is no longer offered to you.", AlreadyAdmitted: "This account can already hold a loan here.", AlreadyBid: "You already made your offer.", NoTender: "This tender is over.", TenderInProgress: "A tender is in progress. Wait until it ends.", InvalidDate: "These dates are not possible: at most 7 days for the answers, and a due date after them." } as Record<string, string>)[reason ?? ""] ?? `${reason ?? revert.shortMessage} Nothing moved.`;
    }
    return (e as Error).message.split("\n")[0];
  },
  async lend(id: string, thousands: number, step: Step) {
    const o = db.offers.find((x: any) => x.id === id);
    prepare(o.v, cashUnits(thousands));
    await Promise.all([topUp(cashUnits(thousands), step), allow(factory.cash, o.v, step)]);
    return operate(o.v, step, o.rank === 1 ? "lend" : "register", [o.n], cashUnits(thousands));
  },
  /** Collateral is worthless and free on testnet, so it is minted first if needed: a round sum, since a mint is public. */
  async deposit(i: number, thousands: number, step: Step) {
    const vault = own(), token = factory.assets[i]!.token, units = unitsOf(i, thousands), handle = await read<string>(token, assetAbi, "confidentialBalanceOf", [account!]);
    await decrypt([{ handle, contract: token }]);
    const held = value(handle) ?? 0n;
    prepare(vault, units);
    if (held < units) { step(`Getting test ${db.assets[i]}`); await transact(token, assetAbi, "mint", [account!, roundAsset(units)], purse(session!)); }
    await allow(token, vault, step);
    return operate(vault, step, "deposit", [i], units);
  },
  withdraw: (i: number, thousands: number, step: Step) => operate(own(), step, "withdraw", [i], unitsOf(i, thousands)),
  async repay(id: string, thousands: number, step: Step) {
    const l = db.loans.find((x: any) => x.id === id);
    await allow(factory.cash, own(), step);
    return operate(own(), step, "repay", [l.rank === 1 ? 0 : 2, l.who], cashUnits(Math.min(thousands, l.claim)));
  },
  /** A position has one due date until it is closed, even if its first loan was refused. */
  async propose(o: { to: string; rank: number; days: number; rate: number; asset?: number }, step: Step) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(o.to)) throw new Error("Enter the lender's address.");
    const v = own(), rank = o.rank === 1 ? 0 : 2, now = Number((await client.getBlock()).timestamp);
    const p = await read<any>(v, vaultAbi, "position", [rank, o.to]);
    let due = o.days < 1 ? await until(o.days) : midnight(await until(o.days)), asset = rank === 0 ? 0 : (o.asset ?? 0);
    if (p.due > now + 60) { due = p.due; if (rank === 2) asset = p.asset; }
    else if (p.due > 0) {
      await decrypt([{ handle: p.claim, contract: v }]);
      if (value(p.claim) !== 0n) throw new Error("This lender has a loan here that is due. Repay it first.");
      if (!(await closePlace(v, rank, o.to as Address, step))) throw new Error("The reserve of this lender is still in the vault. It goes back once the first rank is covered without it.");
    }
    return operate(v, step, "proposeTerms", [rank, o.to, asset, due], BigInt(Math.round(o.rate * 100)));
  },
  /** Whether this chain has blind tenders. */
  tenders: () => !!config.tenders,
  /**
   * Asks the first-rank lenders for a sum, in secret. `invite` holds the lenders to admit first. With accounts of the page,
   * two more lenders are played by it, so that there is somebody to choose from. `alone`: real lenders only, the page plays none.
   */
  async openTender(o: { amount: number; rate: number; days: number; minutes: number; invite: string[]; alone?: boolean }, step: Step) {
    const v = own(), seats = find(v)!.raw.positions.filter((p: any) => p.rank === 0).map((p: any) => p.who), rivals = keys && !o.alone ? rivalSeats() : [];
    const wanted = [...o.invite, ...rivals.map((h) => h.address)].filter((a) => a && !seats.some((x: string) => same(x, a)));
    for (const a of wanted) if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("Enter the lender's address.");
    prepare(v, cashUnits(o.amount), BigInt(Math.round(o.rate * 100)));
    for (const [i, a] of [...new Set(wanted)].entries()) { step(`Admitting the lenders, ${i + 1} of ${wanted.length}`); await transact(v, vaultAbi, "admitLender", [0, a], undefined, { quick: true }); }
    step("Encrypting");
    const sealed = await encrypt(v, cashUnits(o.amount), BigInt(Math.round(o.rate * 100)));
    step("Confirming onchain");
    await transact(v, vaultAbi, "openTender", [midnight(await until(o.days)), (await chainTime()) + o.minutes * 60, ...sealed]);
    if (rivals.length) {
      const answers = (step("The test lenders are answering"), rivalsAnswer(v, o.amount, o.rate, rivals));
      // The tender is open. Through the mixnet, nobody waits a minute for lenders that the page plays itself.
      if (net.on) void answers.catch(() => {}).then(() => reread(true)).catch(() => {}); else await answers;
    }
    await reread(true);
    return 1;
  },
  cancelTender: (v: Address, step: Step) => plain(v, step, "cancelTender", []),
  /** One secret offer. The money is locked until the count. */
  async offer(t: any, thousands: number, rate: number, least: number, step: Step) {
    const values = [cashUnits(thousands), BigInt(Math.round(rate * 100)), cashUnits(least)];
    prepare(t.v, ...values);
    await Promise.all([topUp(cashUnits(thousands), step), allow(factory.cash, t.v, step)]);
    return operate(t.v, step, "offerLoan", [t.round, t.moves], ...values);
  },
  /** Counts a closed tender and pays back what it did not lend, if the server has not done it. Anyone can. */
  async countTender(v: Address, step: Step) { await count(v, step); await reread(true); return 1; },
  /** How many test lenders this passkey still has to add before a vote is possible. Null with a wallet. */
  missing() {
    const v = keys && find(api.own);
    if (!v) return null;
    const held = v.raw.positions.filter((p: any) => p.rank === 0 && value(p.claim) !== 0n);
    return { lenders: Math.max(0, 4 - held.length), me: held.some((p: any) => same(p.who, keys!.lender.address)), need: 2 * Math.max(0, 4 - held.length) };
  },
  /** Three more first-rank lenders, played by the page: a vote needs four. Their accounts come from the same passkey. */
  async practice(step: Step) {
    await caughtUp(session!, ...keys!.helpers);
    const v = own(), lent = new Set(find(v)!.raw.positions.filter((p: any) => p.rank === 0 && value(p.claim) !== 0n).map((p: any) => p.who.toLowerCase()));
    const list = keys!.helpers.filter((h) => !lent.has(h.address.toLowerCase())).slice(0, api.missing().lenders), amount = 2_000n * BigInt(CASH), due = midnight(await until(60)); // the same date as every loan in days, so that they can answer a tender later
    step("Creating the lenders");
    await supply(list);
    for (const [i, h] of list.entries()) {
      step(`Lender ${i + 1} of ${list.length} is lending`);
      await lendAs(h, v, amount, due);
    }
    await reread(true);
    return api.missing()?.lenders ? 2 : 1;
  },
  /** The test lenders say yes at once, whatever the fee. The last word belongs to the visitor. */
  async helpersVote(v: Address, step: Step) {
    const round = (await read<any>(v, vaultAbi, "exception")).round;
    for (const h of keys?.helpers ?? []) {
      const [p, voted] = await Promise.all([read<any>(v, vaultAbi, "position", [0, h.address]), read<boolean>(v, vaultAbi, "hasVoted", [round, h.address])]);
      if (!p.admitted || voted) continue;
      step("The test lenders are voting");
      if (!local) await share(h, VOTE_GAS);
      await transact(v, vaultAbi, "voteOnException", await encryptAs(h, v, 0n), h);
    }
  },
  /** Counts a finished vote and publishes yes or no. 1: accepted, 2: refused. */
  async conclude(v: Address, step: Step) {
    const get = () => read<any>(v, vaultAbi, "exception"), past = (phase: number) => async () => { const e = await get(); return e.phase === 0 || e.phase > phase; };
    step("Counting the votes");
    const now = await get();
    if (now.phase === 2 && (await chainTime()) > now.talliedAt + db.delays.proofWindow) return (await plain(v, step, "abandonVote", [])) && 2; // the proof never came
    await settle(past(1), () => transact(v, vaultAbi, "tallyVote", []), step);
    await settle(past(2), async () => { const { values, proof } = await publish(step, [(await get()).consent]); await transact(v, vaultAbi, "resolveVote", [values[0], proof]); }, step);
    for (let n = 0; n < 2; n++) await settle(async () => (await get()).phase === 0, () => transact(v, vaultAbi, "creditFees", []), step);
    const e = await get();
    await reread(true);
    return e.phase === 0 && e.grantedUntil === e.until ? 1 : 2;
  },
  cancelOffer: (id: string, step: Step) => { const o = db.offers.find((x: any) => x.id === id); return plain(o.v, step, "cancelTerms", [o.n]); },
  ask: async (points: number, fee: number, step: Step) => operate(own(), step, "requestException", [points, await until(30)], BigInt(Math.round(fee * 100))).then(async (out) => { if (keys) { await api.helpersVote(own(), step); await reread(true); } return out; }),
  vote: (v: Address, minimum: number, step: Step) => operate(v, step, "voteOnException", [], BigInt(Math.round(minimum * 100))),
  sell: (l: any, thousands: number | null, buyer: string | null, step: Step) => (thousands ? operate(l.v, step, "offerPosition", [buyer], cashUnits(thousands)) : plain(l.v, step, "cancelOffer", [])),
  async check(v: Address, step: Step) {
    step("Confirming onchain");
    const { blockNumber } = await transact(v, vaultAbi, "checkCoverage", []), at = Number((await client.getBlock({ blockNumber })).timestamp);
    step("Reading the outcome");
    const handle = await read<string>(v, vaultAbi, "coverage");
    for (let n = 0; n < 8 && !clear.has(handle); n++) { refused.delete(handle); await decrypt([{ handle, contract: v }]); if (!clear.has(handle)) await new Promise((r) => setTimeout(r, 3_000)); }
    if (!clear.has(handle)) throw new Error("The answer cannot be read yet. Try again in a moment.");
    const short = clear.get(handle) !== 1n;
    if (!short) shortSince.delete(v);
    else if (!shortSince.has(v)) shortSince.set(v, at);
    await refresh();
    return short ? 2 : 1;
  },
  async bid(thousands: number, step: Step) {
    await topUp(cashUnits(thousands), step);
    await allow(factory.cash, db.sale.v, step);
    return operate(db.sale.v, step, "bid", [], cashUnits(thousands));
  },
  /** Asks for the public answer, once the grace period is over. 1: everything goes on sale, 3: only a part, 2: there is no default. */
  async confirm(l: any, step: Step) {
    const v = l.v as Address, late = l.alarm.kind === "overdue";
    step("Confirming onchain");
    await transact(v, vaultAbi, late ? "confirmOverdue" : "confirmShortfall", late ? [l.rank === 1 ? 0 : 2] : []);
    await resolveVerdict(v, step);
    await reread(true);
    return (await read<number>(v, vaultAbi, "state")) !== 2 ? 2 : (await read<any[]>(v, vaultAbi, "lot"))[0] ? 3 : 1;
  },
  /** What this account declared in a vault, or null. */
  declared: (v: string) => { const x = find(v); return x ? declarationOf(x, account) : null; },
  /** Declares, encrypted, what this lender lent to the fund elsewhere, and the most total debt with which it still lends. */
  async declare(v: Address, debt: number, maximum: number, step: Step) {
    step("Encrypting");
    const encrypted = await encrypt(v, cashUnits(debt), cashUnits(maximum));
    return plain(v, step, "declareDebt", encrypted);
  },
  undeclare: (v: Address, step: Step) => plain(v, step, "removeDeclaration", [account]),
  /** Cash of the fund kept in the vault. It counts one for one as coverage. */
  async addCash(thousands: number, step: Step) {
    await topUp(cashUnits(thousands), step);
    await allow(factory.cash, own(), step);
    return operate(own(), step, "addCash", [], cashUnits(thousands));
  },
  takeCash: (thousands: number, step: Step) => operate(own(), step, "withdrawCash", [], cashUnits(thousands)),
  /** A repaid lender takes back what is left of its reserve. */
  reserve: (l: any, step: Step) => { step("Confirming onchain"); return operate(l.v, step, "releaseReserve", [account]); },
  /** A repaid lender leaves the vault. Its declaration goes with it. */
  async quit(l: any, step: Step) { const done = await closePlace(l.v, l.rank === 1 ? 0 : 2, account!, step); await reread(true); return done ? 1 : 2; },
  /** Lets an address read what this account reads, and nothing more, until a date in milliseconds. */
  shareAccess: (address: string, until: number, step: Step = () => {}) => { if (!(until > Date.now() + 36e5)) throw new Error("The access must last more than one hour."); return access(address, "delegateForUserDecryption", step, BigInt(Math.floor(until / 1000))); },
  endAccess: (address: string, step: Step = () => {}) => access(address, "revokeDelegationForUserDecryption", step),
  /**
   * The guardian, a program that the lender runs at home (scripts/src/guardian). One key reads this vault and nothing else.
   * The other one may ask for the three things below, and only if the account obeys signed orders.
   */
  /** What the guardian did alone on this chain, when prices fell. */
  watched: () => config.guardian ?? null,
  canGuard: () => !!session?.orders && !session.reader && !api.isPostQuantum(),
  /** What this browser wrote about the guardian of a vault, if the chain still agrees. */
  async guardian(vault: string, sure = false) {
    const kept = readGuards()[`${account}/${vault}`.toLowerCase()] as { reader: Address; guard?: Address; until?: number } | undefined;
    if (!kept || !session || session.reader) return null;
    // Asking the chain names the account, and somebody who worries opens this panel. What this browser wrote is enough to show it.
    if (net.on && !sure && kept.until) return kept.until > Date.now() ? { ...kept, until: kept.until, acts: !!kept.guard } : null;
    const until = Number(await session.sdk.delegations.getExpiry({ contractAddress: vault as Address, delegatorAddress: account!, delegateAddress: kept.reader }));
    const acts = kept.guard && api.canGuard() ? ((await read<any>(session.address, (await import("./signed")).kind(0n).abi, "guardOf", [kept.guard])) as { vault: Address; until: number }) : null;
    return until * 1000 > Date.now() ? { ...kept, until: until * 1000, acts: !!acts && same(acts.vault, vault) && Number(acts.until) * 1000 > Date.now() } : null;
  },
  async protect(vault: string, reader: string, guard: string, dayCount: number, step: Step) {
    const until = Math.floor(Date.now() / 1000) + dayCount * 86_400, [read, act] = [reader, guard].map((a) => { if (!/^0x[0-9a-fA-F]{40}$/.test(a.trim())) throw new Error("This is not an address. Copy the two lines that the program shows."); return getAddress(a.trim()); }) as [Address, Address];
    if (same(read, act)) throw new Error("The two keys must be different.");
    step("Giving the reading key");
    await transact(aclAddress(), aclAbi, "delegateForUserDecryption", [read, vault, BigInt(until)]);
    if (api.canGuard()) { step("Giving the guard key"); await transact(session!.address, (await import("./signed")).kind(0n).abi, "setGuard", [act, vault, until, ALL_POWERS]); }
    keepGuards({ ...readGuards(), [`${account}/${vault}`.toLowerCase()]: { reader: read, until: until * 1000, ...(api.canGuard() ? { guard: act } : {}) } });
    return 1;
  },
  /** The letters of the guardian of a vault: null if it is not paired. `heard` and the events are in seconds ago. `canPair`: letters need the private connection. */
  letters(vault: string) {
    const box = mail.get(vault.toLowerCase()), now = realNow() / 1_000, news = box?.reader.news;
    return box ? { state: box.reader.state(now), heard: box.reader.heardAt ? now - box.reader.heardAt : null, refused: box.reader.refused, error: box.error, news: news && { ...news, events: news.events.map(([at, text]) => [now - at, text]) } } : null;
  },
  canPair: () => net.on && !!session && !guest && !session.reader,
  async pair(vault: string, code: string) {
    if (!session) throw new Error("Open an account first.");
    readPairing(code);
    if (!(await keepPairings(session.address, { ...(await pairings(session.address)), [vault.toLowerCase()]: code.trim() }))) throw new Error("This browser keeps nothing, so it would forget the pairing at once.");
    mail.get(vault.toLowerCase())?.close(); mail.delete(vault.toLowerCase());
    await openMail();
    return 1;
  },
  async unpair(vault: string) {
    if (!session) return;
    const { [vault.toLowerCase()]: _gone, ...rest } = await pairings(session.address);
    await keepPairings(session.address, rest);
    mail.get(vault.toLowerCase())?.close(); mail.delete(vault.toLowerCase());
  },
  async unprotect(vault: string, step: Step) {
    const now = await api.guardian(vault, true);
    if (now?.acts) { step("Removing the guard key"); await transact(session!.address, (await import("./signed")).kind(0n).abi, "removeGuard", [now.guard]); }
    if (now) { step("Removing the reading key"); await transact(aclAddress(), aclAbi, "revokeDelegationForUserDecryption", [now.reader, vault]); }
    const { [`${account}/${vault}`.toLowerCase()]: _gone, ...rest } = readGuards();
    keepGuards(rest);
    return 1;
  },
  /** End of the access of an address, in milliseconds. 0 if it has none. */
  accessOf: async (address: string) => { const end = await endOf(address, factory.cash); return end * 1000 > Date.now() ? end * 1000 : 0; },
  viewAs, retry, viewing: () => viewing && { ...viewing, back: !!before }, roles: () => (config.viewers && config.demo?.readers ? (["lenderA", "lenderB", "fund"] as Role[]) : []),
  /** What Lender A, Lender B or the fund reads in the vault of the home page, without changing the rest of the page. Real decryptions, no account. */
  async peek(role: Role) {
    const v = vaults.find((x) => x.id === config.demo?.open), s = viewerOf(role);
    if (!v) throw new Error("The vault is not open right now.");
    const all = role === "fund", { books: b, positions, prices, terms } = v.raw, me = (p: any) => same(p.who, s.address), item = (handle: string) => ({ handle, contract: v.id });
    await decrypt([...(all ? [...b[0], ...b[2], b[3]] : []), ...positions.filter((p: any) => all || me(p)).map((p: any) => p.claim), ...terms.filter((t: any) => t.used && (all || same(t.lender, s.address))).map((t: any) => t.interestBps)].map(item), s);
    const get = (handle: string) => (handle === ZERO ? 0n : s.clear.get(handle)), readers = config.demo!.readers!;
    const letters = positions.filter((p: any) => !same(p.who, readers.lenderA) && !same(p.who, readers.lenderB)).map((p: any) => p.who as string);
    const name = (who: string) => `Lender ${same(who, readers.lenderA) ? "A" : same(who, readers.lenderB) ? "B" : "CDEFGHIJKLMNOP"[letters.indexOf(who)]}`;
    const lenders = positions.map((p: any) => { const rate = get(terms.find((t: any) => t.used && same(t.lender, p.who))?.interestBps ?? "?"); return { name: name(p.who), who: p.who, rank: p.rank === 0 ? 1 : 2, due: p.due * 1000, mine: me(p), claim: all || me(p) ? dollars(get(p.claim)) : null, rate: rate === undefined ? null : Number(rate) / 100, handle: p.claim }; }).sort((x: any, y: any) => (x.name < y.name ? -1 : 1));
    return { role, vault: v.id, fund: v.borrower, address: s.address, lenders, collateral: db.assets.map((asset: string, i: number) => { const units = all ? get(b[0][i]) : undefined; return { asset, held: units === undefined ? null : usd(i, units, prices[i][0]), handle: b[0][i] }; }), owed: all ? dollars(get(b[2][0])) : null, cash: all ? dollars(get(b[3])) : null };
  },
  /**
   * Really asks for the loan of a rival with the key of a reader. The same key opens its own loan first, and `own` is that
   * amount: a refusal counts only then. On chain 97, the very same signed request is sent again with the other loan, and
   * `said` is the answer of Zama's relayer. Null if the amount came out. Throws if the test could not be done.
   */
  async tryAs(role: "lenderA" | "lenderB", handle: string) {
    const s = viewerOf(role), id = config.demo!.open, fresh = open(s.signer, s.address).sdk.decryption; // nothing kept from before
    const mine = vaults.find((v) => same(v.id, id))?.raw.positions.find((p: any) => same(p.who, s.address) && p.claim !== ZERO)?.claim as Hex | undefined;
    if (same(mine, handle)) throw new Error("This is its own loan. Choose the loan of another lender.");
    const ask = (h: string) => fresh.delegatedDecryptValues([{ encryptedValue: h as Hex, contractAddress: id }], s.address, { waitForPropagation: false });
    let sent: { url: string; init: RequestInit } | undefined;
    return tryRival(async () => {
      if (!mine) return null;
      const [values, requests] = await record(() => ask(mine));
      sent = requests.find((q) => /delegated-user-decrypt$/.test(q.url) && String(q.init.body).toLowerCase().includes(mine.slice(2).toLowerCase()));
      return dollars(values[mine] as bigint);
    }, async () => {
      if (local) { await ask(handle); return { said: null }; }
      if (!sent) throw new Error("the first request was not seen");
      const body = String(sent.init.body).replaceAll(new RegExp(mine!.slice(2), "gi"), handle.slice(2));
      let answer = await fetch(sent.url, { ...sent.init, signal: undefined, body }), data: any = await answer.json();
      const job = data?.result?.jobId;
      for (let n = 0; job && answer.status === 202 && n < 20; n++) {
        await new Promise((r) => setTimeout(r, 1_000));
        answer = await fetch(`${sent.url}/${job}`);
        data = await answer.json();
      }
      return relayerSaid(answer.status, data);
    });
  },
  invite: (v: Address, who: string, step: Step) => { if (!/^0x[0-9a-fA-F]{40}$/.test(who)) throw new Error("Enter the bidder's address."); return plain(v, step, "inviteBidder", [who]); },
  /** Does the next public step of a vault that is frozen or for sale: the proof of a verdict, the end of a round, its result. */
  async finish(v: Address, step: Step) {
    const state = () => read<number>(v, vaultAbi, "state");
    if ((await state()) === 1) { await resolveVerdict(v, step); await reread(true); return 1; }
    const [round] = await read<any[]>(v, vaultAbi, "sale");
    if ((await state()) === 2) { step("Confirming onchain"); await transact(v, vaultAbi, "tallyBids", []); }
    if ((await state()) === 3) await settle(async () => (await state()) !== 3, async () => {
      const [sale, held, lot] = await Promise.all([read<any[]>(v, vaultAbi, "sale"), read<any[]>(v, vaultAbi, "books"), read<[boolean, string]>(v, vaultAbi, "lot")]);
      if ((await chainTime()) > sale[2] + db.delays.proofWindow) return void (await transact(v, vaultAbi, "restartSale", [])); // the proof never came
      if (lot[0]) { const { values, proof } = await publish(step, [lot[1]]); return void (await transact(v, vaultAbi, "settlePartialSale", [values[0], proof])); }
      const { values, proof } = await publish(step, [sale[4], ...held[2]]);
      await transact(v, vaultAbi, "settleSale", [values[0], values.slice(1), proof]);
    }, step);
    const mine = await read<any>(v, vaultAbi, "bidOf", [round, account]), after = await state(), last = Number((await read<any[]>(v, vaultAbi, "sale"))[0]);
    if (mine.placed && !mine.settled && (after === 4 || after === 0 || last > Number(round))) { step("Getting your bid back or your collateral"); await transact(v, vaultAbi, "settleBid", [round, account]); }
    await reread(true);
    return 1;
  },
  async buy(o: any, step: Step) {
    await topUp(cashUnits(o.price), step);
    await allow(factory.cash, o.v, step);
    const p = find(o.v)!.raw.positions.find((p: any) => p.rank === 2 && same(p.who, o.who)); // the exact units, so that a change of price or claim cancels the purchase
    return operate(o.v, step, "buyPosition", [o.who], value(p.offer.price)!, value(p.claim)! + value(p.reserve)!);
  },
  collect: (p: any, step: Step) => plain(p.v, step, p.rank === null ? "collectSurplus" : "collect", p.rank === null ? [] : [p.rank]),
  /** The address this page shows to the servers it talks to. Asked only when the visitor presses the button. */
  async trace() { return (await (await fetch("https://api.ipify.org")).text()).trim(); },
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
    const lender = target.raw.positions.find((p: any) => p.rank === 0 && p.due * 1000 > Date.now())?.who as Address | undefined;
    if (!lender) throw new Error("No lender is in the vault right now. Try again in a minute.");
    step("Calling the default");
    return { as: lender, vault: target.id, said: await answer(target.id, "confirmOverdue", [0], lender) };
  },
  /** One request of each kind, with an account made for this: a reading, an encryption, a decryption. Nothing is sent onchain. */
  async probe(step: Step) {
    const v = vaults[0]!, sold = vaults.find((x) => x.state === "settled"), me = stranger(), out: [string, number, string?][] = [];
    const run = async (name: string, f: () => Promise<unknown>) => { step(name); const from = performance.now(); try { await f(); out.push([name, performance.now() - from]); } catch (e) { out.push([name, performance.now() - from, (e as Error).message.split("\n")[0]!.slice(0, 120)]); } };
    await run("Read the chain", () => client.getBlockNumber({ cacheTime: 0 }));
    await run("Encrypt an amount", () => me.sdk.encrypt({ values: [{ value: 1n, type: "euint64" }], contractAddress: v.id, userAddress: me.account.address }));
    if (sold) await run("Decrypt a published amount", () => me.sdk.decryption.decryptPublicValues([sold.raw.sale[4]]));
    return out;
  },
  /** Decrypts a loan of the account in use again, with nothing kept from before. For the measures of docs/ROUTING-REPORT.md. */
  async again() {
    const s = session!, v = vaults.find((v) => v.raw.positions.some((p: any) => same(p.who, s.address) && p.claim !== ZERO))!, claim = v.raw.positions.find((p: any) => same(p.who, s.address) && p.claim !== ZERO).claim as Hex;
    return dollars((await open(s.signer).sdk.decryption.decryptValues([{ encryptedValue: claim, contractAddress: v.id }]))[claim] as bigint);
  },
  /** Two real loans of the same size, one refused and one accepted: everything the chain shows of them. */
  async duel() {
    const look = async (hash: Hex) => {
      const [receipt, sent] = await Promise.all([archive.getTransactionReceipt({ hash }), archive.getTransaction({ hash })]);
      return { hash, who: receipt.from as string, ok: receipt.status === "success", gas: Number(receipt.gasUsed), events: receipt.logs.length, bytes: sent.input.length / 2 - 1 };
    };
    return Promise.all([look(config.story.refused), look(config.story.accepted)]);
  },
  async open(declarations: boolean, step: Step) { step("Confirming onchain"); await transact(factory.address, factoryAbi, "createVault", [declarations]); await reread(true); return 1; },
  /** Test dollars: a direct mint locally, Zama's mock dollar wrapped into its confidential version on testnet. */
  async faucet(step: Step) {
    await mintCash(200_000n * BigInt(CASH), step);
    await reread(true);
    return 1;
  },
};
const unitsOf = (i: number, thousands: number) => BigInt(Math.round((thousands * K * 10 ** decimals[i]!) / db.price[i]));

for (const act of ["lend", "propose", "openTender", "offer"] as const) { const go = api[act] as (...args: any[]) => Promise<unknown>; (api as any)[act] = async (...args: any[]) => { if (await isWithdrawn()) throw new Error("Zama has withdrawn this dollar token from its list. No new loan here. Repayments, refunds and sales still work."); return go(...args); }; }
// While an operation is on its way, the connection is for it: what only refreshes the page waits.
for (const act of ["lend", "deposit", "withdraw", "repay", "propose", "openTender", "cancelTender", "offer", "countTender", "practice", "helpersVote", "conclude", "cancelOffer", "ask", "vote", "sell", "check", "bid", "confirm", "declare", "undeclare", "addCash", "takeCash", "reserve", "quit", "protect", "unprotect", "invite", "finish", "buy", "collect", "attack", "open", "faucet"] as const) (api as any)[act] = undisturbed(api[act] as (...args: any[]) => Promise<unknown>);
(window as any).Model = api;
net.onchange = () => api.onnet?.();
const provider = ethereum();
provider?.on?.("accountsChanged", (list: Address[]) => { if (keys || !account || same(list[0], account)) return; use(list[0] ? open(list[0]) : null); void reread().catch(() => {}); });
// The home page opens at once; the other pages say that they are reading until the first answer of the chain.
const script = document.createElement("script");
script.src = "app.js";
document.body.append(script);
while (!(await refresh().then(() => true, () => false))) await new Promise((r) => setTimeout(r, 2_000));
if (hasGuest() && !account) void api.enterGuest("fund", !!config.accounts && guestIsPostQuantum()).catch(() => {}); // the same tab was reloaded
setInterval(() => { if (!document.hidden && !running) aside(); }, POLL);
void wake();
setInterval(wake, 180_000);
document.addEventListener("visibilitychange", () => { usedAt = performance.now(); void wake(); });

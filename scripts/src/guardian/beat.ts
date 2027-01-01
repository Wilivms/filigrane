/**
 * One beat of the guardian. What leaves depends on the settings and on what everyone can read on the chain, never on an amount
 * or on an answer: the same three messages, padded to the same sizes, at the same moments.
 *
 *   0 s    the public state of the vault, in one message
 *   10 s   a decryption of what this lender may read, even of values already known
 *   40 s   one message of the size of a transaction: the action decided at the beat before, or a question without effect
 */
import "../zama-v2.js"; // before the library is loaded
import { readFileSync } from "node:fs";
import { createPublicClient, decodeEventLog, decodeFunctionResult, encodeFunctionData, http, parseAbi, toEventSelector, type Abi, type Address, type Chain, type Hex, type LocalAccount } from "viem";
import type { Action, Answer, Settings, View } from "./rules.js";
import { path } from "../paths.js";

const { createFhevmDecryptClient, hasFhevmRuntimeConfig, setFhevmRuntimeConfig } = await import("@fhevm/sdk/viem");
const { decryptValuesFromPairs, generateTransportKeyPair } = await import("@fhevm/sdk/actions/decrypt");
const { decryptPublicValuesWithSignatures, signLegacyDecryptionPermit } = await import("@fhevm/sdk/actions/base");

const abiOf = (name: string): Abi => JSON.parse(readFileSync(path(`deployments/abi/${name}.json`), "utf8"));
const vaultAbi = abiOf("FiligraneVault"), accountAbi = abiOf("SignedAccount");
const multicallAbi = parseAbi(["struct Call { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call[] calls) payable returns (Result[] returnData)", "function getCurrentBlockTimestamp() view returns (uint256)"]);
const aclAbi = parseAbi(["function getUserDecryptionDelegationExpirationDate(address delegator, address delegate, address contractAddress) view returns (uint64)"]);
const CHECKED = toEventSelector("CoverageChecked(bytes32)");
const ZERO = `0x${"0".repeat(64)}`, DOLLAR = 1e6;
/** Sizes of the messages, in bytes. Each one is filled up with spaces, which JSON ignores. */
export const SIZE = { state: 9_000, message: 6_000 } as const;
/** Gas of each action, at most. Measured on BSC testnet, with room for more lenders. Fixed, so that no estimate has to be asked. */
const GAS = { guard: 4_000_000n, check: 3_000_000n, finish: 2_000_000n };
const RANKS = [0, 1, 2] as const;
/** A lender has a day of permits, renewed at a fixed beat. */
const PERMIT_SECONDS = 86_400, RENEW_SECONDS = 72_000;
const MOST = 20;
/** Blocks of history asked at most: public nodes of BSC keep and serve about 10,000, a little more than an hour. */
const LOGS = 9_000, ROUND = 500;

/**
 * The price a guardian offers: what the node advises, but never under what every validator takes, because its orders leave when time
 * counts, and never over fifty times that, because a node can lie and the gas comes from the account of the guardian.
 */
export const fair = (advised: bigint, lowest: bigint) => (advised < lowest ? lowest : lowest && advised > 50n * lowest ? 50n * lowest : advised);
export interface Place {
  /** The lowest price of gas that every validator takes. On BSC testnet 2 of 10 take less than 0.1 gwei (1 January 2027), and the public node advises 0.06. */
  lowest: bigint;
  rpcUrl: string;
  chain: Chain;
  /** As the library of Zama describes this chain. */
  zama: { id: number; relayerUrl: string; gatewayChainId: number; aclContractAddress: string; kmsContractAddress: string; inputVerifierContractAddress: string; verifyingContractAddressDecryption: string; verifyingContractAddressInputVerification: string };
  protocolConfig: Address;
  /** On a local node, values are read from the contract that plays Zama's network. */
  readLocally?: (handle: Hex) => Promise<bigint>;
  /** Seconds after the start of a beat. */
  moments: { read: number; act: number };
  multicall: Address;
}
export interface Keys { reader: LocalAccount; guard: LocalAccount }
type Raw = View & { handles: { claims: Record<number, Hex>; verdict: Hex[] }; nonce: number; price: bigint; guardNonce: number; block: number };

export interface Memory { vault: Address; knownFrom: number; lastBlock: number; checks: [Hex, number][] }

export class Watcher {
  private readonly zama;
  private permit: { made: number; parts: Promise<{ transportKeyPair: unknown; signedPermit: unknown }> } | null = null;
  private readonly clear = new Map<Hex, bigint>();
  /** Every check seen, by its handle. */
  private readonly checks = new Map<Hex, number>();
  private knownFrom = 0;
  private lastBlock = 0;
  last: Raw | null = null;
  /** What a restart must not lose: which checks took place, and since when none was missed. All of it is public. */
  get memory(): Memory { return { vault: this.s.vault, knownFrom: this.knownFrom, lastBlock: this.lastBlock, checks: [...this.checks] }; }
  set memory(m: Memory) {
    if (m.vault !== this.s.vault) return;
    [this.knownFrom, this.lastBlock] = [m.knownFrom, m.lastBlock];
    for (const [handle, at] of m.checks) this.checks.set(handle, at);
  }

  constructor(readonly s: Settings, readonly keys: Keys, readonly place: Place) {
    if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
    const z = place.zama, at = (address: string) => ({ address: address as Address });
    const contracts = { acl: at(z.aclContractAddress), inputVerifier: at(z.inputVerifierContractAddress), kmsVerifier: at(z.kmsContractAddress), protocolConfig: at(place.protocolConfig) };
    const gateway = { id: z.gatewayChainId, contracts: { decryption: at(z.verifyingContractAddressDecryption), inputVerification: at(z.verifyingContractAddressInputVerification) } };
    const publicClient = createPublicClient({ chain: place.chain, transport: http(place.rpcUrl, { retryCount: 0, timeout: 60_000 }) });
    this.zama = createFhevmDecryptClient({ publicClient, chain: { id: z.id, fhevm: { contracts, relayerUrl: z.relayerUrl, gateway } } as never });
  }

  /** One message to the node, always of the same size. It is not sent again if it fails: the next beat asks anyway. */
  private async post(calls: { method: string; params: unknown[] }[], bytes: number): Promise<{ result?: any; error?: { message: string } }[]> {
    const text = JSON.stringify(calls.map((c, id) => ({ jsonrpc: "2.0", id, ...c })));
    if (text.length > bytes) throw new Error(`this message takes ${text.length} bytes, more than the ${bytes} of every beat`);
    const answer = await fetch(this.place.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: text.padEnd(bytes, " "), signal: AbortSignal.timeout(90_000) });
    const list = (await answer.json()) as { id: number }[];
    if (!Array.isArray(list)) throw new Error("the node did not answer the question");
    return [...list].sort((a, b) => a.id - b.id) as never;
  }

  /** The public state: the same questions at each beat. */
  async look(): Promise<Raw> {
    const { vault, account } = this.s, guard = this.keys.guard.address;
    const ask: [Address, Abi, string, unknown[]][] = [
      [this.place.multicall, multicallAbi as unknown as Abi, "getCurrentBlockTimestamp", []],
      ...(["state", "delays", "watches", "sale", "verdict"] as const).map((name) => [vault, vaultAbi, name, []] as [Address, Abi, string, unknown[]]),
      [vault, vaultAbi, "refusedAt", [account, false]],
      ...[0, 2].flatMap((rank) => [[vault, vaultAbi, "position", [rank, account]], [vault, vaultAbi, "overdueFrom", [rank, account]]] as [Address, Abi, string, unknown[]][]),
      ...RANKS.map((rank) => [vault, vaultAbi, "hasCollected", [rank, account]] as [Address, Abi, string, unknown[]]),
      [account, accountAbi, "guardOf", [guard]],
    ];
    const data = encodeFunctionData({ abi: multicallAbi, functionName: "aggregate3", args: [ask.map(([target, abi, functionName, args]) => ({ target, allowFailure: true, callData: encodeFunctionData({ abi, functionName, args }) }))] });
    // Always the same range behind the last block, on round numbers, and never "since the last beat": a guardian that starts again
    // would otherwise tell the node where it had stopped. (What nym-swizzle calls the range problem: nym.com/docs/developers/swizzle.)
    const head = this.last ? this.lastBlock : Number((await this.post([{ method: "eth_blockNumber", params: [] }], 200))[0]!.result);
    const start = Math.max(0, Math.ceil((head - LOGS) / ROUND) * ROUND);
    const [state, nonce, price, height, logs] = await this.post([
      { method: "eth_call", params: [{ to: this.place.multicall, data }, "latest"] },
      { method: "eth_getTransactionCount", params: [guard, "latest"] },
      { method: "eth_gasPrice", params: [] },
      { method: "eth_blockNumber", params: [] },
      { method: "eth_getLogs", params: [{ address: vault, topics: [CHECKED], fromBlock: `0x${start.toString(16)}`, toBlock: "latest" }] },
    ], SIZE.state);
    const wrong = [state, nonce, price, height, logs].find((x) => x?.result === undefined);
    if (wrong) throw new Error(`the node answers: ${wrong.error?.message ?? "nothing"}`);
    const results = decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: state!.result }) as readonly { success: boolean; returnData: Hex }[];
    let n = 0;
    const next = <T>(need = true): T | null => { const [, abi, functionName] = ask[n]!, r = results[n++]!; if (!r.success || r.returnData === "0x") { if (need) throw new Error(`the vault does not answer "${functionName}"`); return null; } return decodeFunctionResult({ abi, functionName, data: r.returnData } as never) as T; };
    const now = Number(next<bigint>()), stateNow = Number(next<number>()), delays = next<Record<string, number>>()!, [kept, lastKept] = next<[{ at: number }[], number]>()!;
    const sale = next<unknown[]>()!, verdict = next<unknown[]>()!, refusedAt = Number(next<number>());
    const [senior, seniorFrom, junior, juniorFrom] = [next<any>(), next<bigint>(), next<any>(), next<bigint>()], collected = RANKS.map(() => next<boolean>()!), guardOf = next<any>(false);

    const block = Number(height!.result);
    for (const log of logs!.result as { topics: Hex[]; data: Hex; blockNumber: Hex; blockTimestamp?: Hex }[]) {
      const { args } = decodeEventLog({ abi: vaultAbi, topics: log.topics as never, data: log.data }) as unknown as { args: Record<string, Hex> };
      const handle = Object.values(args)[0]!;
      // Without its own time, a check is dated as late as it can be: it then counts for less.
      if (!this.checks.has(handle)) this.checks.set(handle, log.blockTimestamp ? Number(log.blockTimestamp) : now - Math.floor((block - Number(log.blockNumber)) * this.blockTime * 0.9));
    }
    const missed = this.lastBlock > 0 && start > this.lastBlock;
    if (!this.knownFrom || missed) this.knownFrom = now - Math.floor((block - start) * this.blockTime * 0.9);
    this.lastBlock = block;
    const oldest = now - Number(delays.grace) - Number(delays.alarmWindow) - 3_600;
    for (const [handle, at] of this.checks) if (at < oldest) { this.checks.delete(handle); this.clear.delete(handle); }

    const claims = { 0: senior.claim as Hex, 1: junior.reserve as Hex, 2: junior.claim as Hex };
    return (this.last = {
      now, block, state: stateNow, grace: Number(delays.grace), alarmWindow: Number(delays.alarmWindow), admitted: senior.admitted, refusedAt,
      due: { 0: Number(senior.due), 2: Number(junior.due) }, overdueFrom: { 0: Number(seniorFrom), 2: Number(juniorFrom) },
      kept: kept.map((_, k) => Number(kept[(Number(lastKept) + kept.length - k) % kept.length]!.at)),
      paid: { ...(sale[6] as bigint[]).map(Number) }, owed: { ...(sale[5] as bigint[]).map(Number) }, collected: { ...collected },
      guard: guardOf && guardOf.vault.toLowerCase() === vault.toLowerCase() ? { until: Number(guardOf.until), powers: Number(guardOf.powers) } : null,
      guardNonce: guardOf ? Number(guardOf.nonce) : 0, nonce: Number(nonce!.result), price: fair(BigInt(price!.result), this.place.lowest), handles: { claims, verdict: (verdict as Hex[]).slice(0, 2) },
      ...this.known(claims), knownFrom: this.knownFrom,
    });
  }
  /** What the owner may read in the page without asking Zama again: the claims, and the last check. */
  get opened(): [string, string][] {
    const { handles } = this.last!, last = [...this.checks].sort((a, b) => b[1] - a[1])[0]?.[0];
    return [...Object.values(handles.claims), ...(last ? [last] : [])].flatMap((h) => (this.clear.has(h) ? [[h, String(this.clear.get(h))] as [string, string]] : []));
  }
  private get blockTime() { return this.place.chain.id === 31337 ? 1 : 0.45; }
  private known(handles: Record<number, Hex>) {
    const amount = (h: Hex) => (h === ZERO ? 0 : this.clear.has(h) ? Number(this.clear.get(h)) / DOLLAR : null);
    const answers: Answer[] = [...this.checks].map(([h, at]) => ({ at, covered: this.clear.has(h) ? this.clear.get(h) === 1n : null })).sort((a, b) => a.at - b.at);
    return { claims: Object.fromEntries(Object.entries(handles).map(([k, h]) => [k, amount(h)])) as Record<number, number | null>, answers };
  }

  /**
   * Decrypts the claims, the last check, and the checks that were never read. How many there are is public: everyone sees the
   * checks. A value already known is asked again, so that nothing shows which answer was a surprise.
   */
  async read(): Promise<View> {
    const raw = this.last!, checks = [...this.checks].sort((a, b) => b[1] - a[1]).map(([h]) => h);
    const wanted = [...new Set([...Object.values(raw.handles.claims).filter((h) => h !== ZERO), ...checks.slice(0, 1), ...checks.filter((h) => !this.clear.has(h)).reverse()])].slice(0, MOST);
    if (wanted.length) {
      if (this.place.readLocally) for (const h of wanted) this.clear.set(h, await this.place.readLocally(h));
      else {
        const { transportKeyPair, signedPermit } = (await this.allowed(raw.now)) as { transportKeyPair: never; signedPermit: never };
        const values = await decryptValuesFromPairs(this.zama, { pairs: wanted.map((h) => ({ encryptedValue: h, contractAddress: this.s.vault })), transportKeyPair, signedPermit }).catch((e) => { this.permit = null; throw e; });
        values.forEach((v, i) => this.clear.set(wanted[i]!, BigInt(v.value as bigint | boolean)));
      }
    }
    return this.view();
  }
  /** What is known now. */
  view = (): View => ({ ...this.last!, ...this.known(this.last!.handles.claims) });
  private allowed(now: number) {
    if (this.permit && now < this.permit.made + RENEW_SECONDS) return this.permit.parts;
    const parts = (async () => {
      const transportKeyPair = await generateTransportKeyPair(this.zama), { reader } = this.keys;
      const signedPermit = await signLegacyDecryptionPermit(this.zama, { contractAddresses: [this.s.vault], startTimestamp: now - 60, durationSeconds: PERMIT_SECONDS, signerAddress: reader.address, signer: reader as never, transportKeyPair, ...(reader.address === this.s.account ? {} : { delegatorAddress: this.s.account }) });
      return { transportKeyPair, signedPermit };
    })();
    this.permit = { made: now, parts };
    parts.catch(() => { this.permit = null; });
    return parts;
  }

  /** The transaction of an action, signed and not sent. */
  async prepare(action: Action): Promise<Hex> {
    const { last: raw, keys: { guard }, s, place } = this, { nonce, price, now, guardNonce } = raw!;
    const send = (to: Address, data: Hex, gas: bigint) => guard.signTransaction({ type: "legacy", chainId: place.chain.id, to, data, gas, nonce, gasPrice: price, value: 0n });
    if (action.kind === "check") return send(s.vault, encodeFunctionData({ abi: vaultAbi, functionName: "checkCoverage" }), GAS.check);
    if (action.kind === "finish") {
      const [handles, plain] = [raw!.handles.verdict, raw!.handles.verdict.map((h) => h === ZERO)];
      const { clearValues, checkSignaturesArgs } = await decryptPublicValuesWithSignatures(this.zama, { encryptedValues: handles.filter((_, i) => !plain[i]) });
      const values = handles.map((_, i) => (plain[i] ? false : Boolean(clearValues[handles.slice(0, i).filter((_, k) => !plain[k]).length]!.value)));
      return send(s.vault, encodeFunctionData({ abi: vaultAbi, functionName: "resolveVerdict", args: [...values, checkSignaturesArgs.decryptionProof] }), GAS.finish);
    }
    const order = { vault: s.vault, action: action.power, rank: action.rank, nonce: BigInt(guardNonce), deadline: BigInt(now + 3 * s.every + 600) };
    const signature = await guard.signTypedData({
      domain: { name: "Filigrane Account", version: "1", chainId: place.chain.id, verifyingContract: s.account }, primaryType: "GuardOrder", message: order,
      types: { GuardOrder: [{ name: "vault", type: "address" }, { name: "action", type: "uint8" }, { name: "rank", type: "uint8" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
    });
    return send(s.account, encodeFunctionData({ abi: accountAbi, functionName: "executeAsGuard", args: [order, signature] }), GAS.guard);
  }

  /** The third message: a transaction, or a question whose answer has the same size. */
  async send(transaction: Hex | null): Promise<Hex | null> {
    const [answer] = await this.post([transaction ? { method: "eth_sendRawTransaction", params: [transaction] } : { method: "eth_getStorageAt", params: [this.s.vault, "0x0", "latest"] }], SIZE.message);
    if (!transaction) return null;
    if (!answer?.result) throw new Error(`the node refused the transaction: ${answer?.error?.message ?? "no answer"}`);
    return answer.result as Hex;
  }

  /** Until when the reading key may read for the lender. Asked once, at the start. */
  async readsUntil(): Promise<number> {
    if (this.keys.reader.address === this.s.account) return Infinity;
    const [answer] = await this.post([{ method: "eth_call", params: [{ to: this.place.zama.aclContractAddress, data: encodeFunctionData({ abi: aclAbi, functionName: "getUserDecryptionDelegationExpirationDate", args: [this.s.account, this.keys.reader.address, this.s.vault] }) }, "latest"] }], SIZE.message);
    return Number(BigInt(answer?.result ?? 0));
  }
}

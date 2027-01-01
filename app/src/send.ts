import { keccak256, type Hex } from "viem";

/** Something that answers JSON-RPC requests, such as a viem transport. */
type Node = { request: (q: { method: string; params?: any }) => Promise<any> };
/** A receipt as the node writes it. */
type Raw = Record<string, any> & { transactionHash: Hex; blockHash: Hex };

/** How long a node keeps the question open while the transaction waits for its block, in milliseconds. A block takes half a second. */
const OPEN = 4_000;
const words = (e: unknown) => String((e as Error)?.message ?? e);
/** Taken by the node, without a block yet. Both nodes of chain 97 say it in their own words. */
const WAITS = /was added to the (mempool|transaction pool)|already known/i;
const UNKNOWN = /method .*(not|n't)|(not|n't) support/i, TAKEN = /nonce too low|lower than the current nonce/i, NOTHING = /nothing was sent/i;
/** A refusal has a code. Without one nobody answered, and the transaction may have arrived. */
const refused = (e: any): boolean => typeof e?.code === "number" || (!!e?.cause && refused(e.cause));

/**
 * A public node sometimes refuses a transaction because its waiting room is full. The same signed transaction is given to
 * both nodes: it has one hash and can only be mined once, so one yes is enough. Everything else goes to the first node.
 *
 * `eth_sendRawTransactionSync` (EIP-7966) answers with the receipt once the transaction is in a block: the page does not ask
 * again and again whether it is mined, which through the mixnet takes over a second each time. Not for the transactions that are
 * `light`: their receipt is too heavy for the mixnet, and the page asks for the one event it needs.
 */
export function toBoth(main: Node, spare: Node, light: (raw: Hex) => boolean = () => false) {
  /** Signed transactions by hash, until they are mined, and the receipts that came with an answer. */
  const signed = new Map<string, Hex>(), receipts = new Map<string, Raw>(), old = new Set<Node>();
  /** The answer of the second node, on its way: it brings the receipt, after the first one has said yes. */
  const coming = new Map<string, Promise<unknown>>();
  const keep = (r: Raw | null) => { if (r?.blockHash) receipts.set(r.transactionHash, r); return !!r?.blockHash; };
  /**
   * Resolves once this node has the transaction. Only the second one is asked for the receipt, which weighs up to 45 KB when it
   * lists encrypted amounts. It is BNB Chain's own node: it waits for the block even if the transaction reached it by another way,
   * or answers at once if it is mined. The other one then says "already known" (both tried on 1 January 2027).
   */
  async function give(node: Node, raw: Hex, waits: boolean): Promise<void> {
    if (node === spare && waits && !old.has(node)) try { return void keep(await node.request({ method: "eth_sendRawTransactionSync", params: [raw, OPEN] })); } catch (e) {
      if (WAITS.test(words(e))) return;
      if (!UNKNOWN.test(words(e))) throw e;
      old.add(node);
    }
    try { await node.request({ method: "eth_sendRawTransaction", params: [raw] }); } catch (e) { if (!WAITS.test(words(e))) throw e; }
  }
  /** Is it in a block already? One of the nodes may be late. */
  async function landed(hash: Hex) {
    for (let n = 0; n < 2; n++) {
      if (n) await new Promise((r) => setTimeout(r, 700));
      const found = await Promise.allSettled([main, spare].map((node) => node.request({ method: "eth_getTransactionReceipt", params: [hash] })));
      if (found.some((f) => f.status === "fulfilled" && keep(f.value))) return true;
    }
    return false;
  }
  /** One yes is enough. */
  const both = (raw: Hex, hash: string, waits: boolean) => { const second = give(spare, raw, waits); coming.set(hash, second.catch(() => {})); return Promise.any([give(main, raw, waits), second]); };
  async function send(raw: Hex): Promise<Hex> {
    const hash = keccak256(raw);
    signed.set(hash, raw);
    try { await both(raw, hash, !light(raw)); return hash; } catch (all) {
      const errors = (all as AggregateError).errors;
      // The number was taken: by this very transaction, if an earlier answer was lost. Whoever hears "refused" signs another one.
      if (errors.some((e) => TAKEN.test(words(e))) && (await landed(hash))) return hash;
      if (!errors.some((e) => refused(e) || NOTHING.test(words(e)))) return hash; // whoever waits for it sends it again
      signed.delete(hash);
      throw errors[0];
    }
  }
  return {
    request: async (q: Parameters<Node["request"]>[0]) => (q.method === "eth_sendRawTransaction" ? send(q.params[0]) : main.request(q)),
    /** Gives the same signed transaction to both nodes again. It has one hash, so it cannot be carried out twice. */
    async again(hash: string) { const raw = signed.get(hash); if (raw) await both(raw, hash, true); },
    /** The receipt, if it comes with the answer of the second node. */
    async receipt(hash: string) { await coming.get(hash); return receipts.get(hash); },
    holds: (hash: string) => signed.has(hash),
    remember: (hash: string, raw: Hex) => void signed.set(hash, raw),
    forget: (hash: string) => { signed.delete(hash); receipts.delete(hash); coming.delete(hash); },
  };
}

/** A node can answer yes and lose the transaction: it is sent again, every few seconds, for as long as we wait for it. */
export async function insist<T>(wait: Promise<T>, again: () => Promise<unknown>, every = 5_000): Promise<T> {
  const timer = setInterval(() => void again().catch(() => {}), every);
  try { return await wait; } finally { clearInterval(timer); }
}

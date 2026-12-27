/** Something that answers JSON-RPC requests, such as a viem transport. */
type Node = { request: (q: { method: string; params?: any }) => Promise<any> };

/**
 * A public node sometimes refuses a transaction because its waiting room is full. The same signed transaction is given to
 * both nodes: it has one hash and can only be mined once, so one yes is enough. Everything else goes to the first node.
 */
export function toBoth(main: Node, spare: Node) {
  /** Signed transactions by hash, until they are mined. */
  const signed = new Map<string, string>();
  const send = async (q: Parameters<Node["request"]>[0]) => {
    const [a, b] = await Promise.allSettled([main.request(q), spare.request(q)]);
    if (a.status === "fulfilled") return a.value;
    if (b.status === "fulfilled") return b.value;
    throw a.reason;
  };
  return {
    async request(q: Parameters<Node["request"]>[0]) {
      if (q.method !== "eth_sendRawTransaction") return main.request(q);
      const hash = await send(q);
      signed.set(hash, q.params?.[0]);
      return hash;
    },
    /** Gives the same signed transaction to both nodes again. It has one hash, so it cannot be carried out twice. */
    async again(hash: string) {
      const raw = signed.get(hash);
      if (raw) await send({ method: "eth_sendRawTransaction", params: [raw] });
    },
    remember: (hash: string, raw: string) => void signed.set(hash, raw),
    forget: (hash: string) => void signed.delete(hash),
  };
}

/** A node can answer yes and lose the transaction: it is sent again, every few seconds, for as long as we wait for it. */
export async function insist<T>(wait: Promise<T>, again: () => Promise<unknown>, every = 5_000): Promise<T> {
  const timer = setInterval(() => void again().catch(() => {}), every);
  try { return await wait; } finally { clearInterval(timer); }
}

/** Something that answers JSON-RPC requests, such as a viem transport. */
type Node = { request: (q: { method: string; params?: any }) => Promise<any> };

/**
 * A public node sometimes refuses a transaction because its waiting room is full. The same signed transaction is given to
 * both nodes: it has one hash and can only be mined once, so one yes is enough. Everything else goes to the first node.
 */
export const toBoth = (main: Node, spare: Node): Node => ({
  async request(q) {
    if (q.method !== "eth_sendRawTransaction") return main.request(q);
    const [a, b] = await Promise.allSettled([main.request(q), spare.request(q)]);
    if (a.status === "fulfilled") return a.value;
    if (b.status === "fulfilled") return b.value;
    throw a.reason;
  },
});

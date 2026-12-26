/** A connection that can only read. Everything that could sign or send is refused before it leaves this program. */
const READS = new Set(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getCode", "eth_getStorageAt", "eth_call"]);

export function reader(url: string, send: typeof fetch = fetch) {
  return async function read(method: string, ...params: unknown[]): Promise<any> {
    if (!READS.has(method)) throw new Error(`${method} is refused: this connection only reads`);
    const answer = await send(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
    const { result, error } = (await answer.json()) as { result?: unknown; error?: { message: string } };
    if (error) throw new Error(error.message);
    return result;
  };
}

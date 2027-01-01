/** The only way out of the guardian: the Nym mixnet. There is no direct path to fall back on. */
import { subscribe } from "node:diagnostics_channel";
import { Socket } from "node:net";

const DIRECTORY = "validator.nymtech.net", GATEWAY_PORT = 9001;
/** Earlier versions of Node can miss connections in that announcement. */
export function nodeIsRecentEnough(version = process.versions.node): boolean {
  const [major, minor] = version.split(".").map(Number) as [number, number];
  return (major === 22 && minor >= 17) || (major === 24 && minor >= 2) || major > 24;
}

export interface Exchange { at: number; host: string; sent: number; received: number; ms: number; ok: boolean }
export const traffic: Exchange[] = [];
export const sockets = new Map<string, number>();
export const LEAK = 3;
/** What to do when the process that watches has ended. Only a leak, or an end that was asked, is final. */
export const afterExit = (code: number | null): "again" | "stop" => (code === LEAK || code === 0 ? "stop" : "again");

const allowed = (host: string, port: number) => (host === DIRECTORY && port === 443) || port === GATEWAY_PORT;
/**
 * Calls `stop` at the first connection that does not belong to Nym, and refuses it before its first packet. `also` is for the
 * local node of the tests. `block: false` only listens: it is there to show that the second control works without the first.
 *
 * Two controls. Every connection of Node starts in `Socket.connect`, which is where one is refused. `net.client.socket`, where
 * Node itself announces every connection, checks that none was opened another way. A worker has a `Socket` and announcements of
 * its own, that this thread does not hear: the guardian needs none, so a worker stops it too.
 */
export function watchSockets(stop: (what: string) => void, also: (host: string, port: number) => boolean = () => false, block = true) {
  const seen = new WeakSet<object>(), connect = Socket.prototype.connect as (...a: unknown[]) => Socket;
  if (block) Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const first = (Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0]) as { host?: string; port?: number | string; path?: string } | number | string;
    const { host, port, path } = typeof first === "object" ? first : typeof first === "number" ? { host: typeof args[1] === "string" ? args[1] : undefined, port: first, path: undefined } : { host: undefined, port: 0, path: first };
    const to = path ?? `${host || "localhost"}:${port}`;
    seen.add(this);
    sockets.set(to, (sockets.get(to) ?? 0) + 1);
    if (!path && (allowed(host || "localhost", Number(port)) || also(host || "localhost", Number(port)))) return connect.apply(this, args);
    stop(to);
    return this.destroy(new Error(`refused: ${to} does not go through Nym`));
  } as Socket["connect"];
  subscribe("net.client.socket", (message) => {
    const { socket } = message as { socket: Socket };
    if (seen.has(socket)) return;
    let host = "";
    socket.once("lookup", (_e, _ip, _family, name) => { host = name; });
    socket.once("connectionAttempt", (ip: string, port: number) => { if (block || !(allowed(host || ip, port) || also(host || ip, port))) stop(`${host || ip}:${port}`); });
  });
  process.on("worker", () => stop("something in a worker, which cannot be watched"));
}

type Fetch = typeof fetch;
const size = (body: unknown) => (typeof body === "string" ? Buffer.byteLength(body) : body instanceof Uint8Array ? body.byteLength : 0);
/** Every request of the program goes through `through`, the libraries included, and is counted. Only Nym's own list of nodes does not. */
export function install(through: Fetch) {
  const native = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null, url = new URL(request?.url ?? String(input));
    if (url.protocol === "data:" || url.protocol === "file:" || url.protocol === "blob:" || url.origin === `https://${DIRECTORY}`) return native(input, init);
    const line: Exchange = { at: Date.now(), host: url.host, sent: size(init?.body), received: 0, ms: 0, ok: false };
    traffic.push(line);
    if (traffic.length > 5_000) traffic.shift();
    const answer = await through(url.href, init ?? (request ? { method: request.method, headers: request.headers, ...(request.body ? { body: new Uint8Array(await request.arrayBuffer()) } : {}) } : undefined));
    const body = await answer.arrayBuffer();
    Object.assign(line, { received: body.byteLength, ms: Date.now() - line.at, ok: answer.ok });
    return new Response(body, { status: answer.status, statusText: answer.statusText, headers: [...answer.headers] });
  }) as Fetch;
}

/** Opens the tunnel, once per process: the library cannot open a second one. */
export async function openNym(): Promise<Fetch> {
  const nym = await import("@nymproject/mix-fetch");
  // The library asks 9.9.9.9 first for the address of a server, and it refuses most exits: five seconds lost (measured in app/src/net.ts).
  await nym.setupMixTunnel({ forceTls: true, dohEndpoints: ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"] });
  return nym.mixFetch as unknown as Fetch;
}

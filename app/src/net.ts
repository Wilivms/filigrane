/**
 * One door for every request of the page. By default it is the browser's own fetch. With the private connection on, every
 * request to another server goes through the Nym mixnet, and nothing falls back to the open internet: if the mixnet is
 * down, the request fails. index.html also adds a content security policy, so the browser itself blocks what would go around
 * (test/leaks.mjs tries every way out, and names the two that no policy covers).
 * Import this file before anything that makes requests.
 */
import { pulse, TICK } from "./alive";
import { Tunnels, type Tunnel } from "./tunnels";
import { patient } from "./late";
import { gather, type Rules } from "./gather";
export const PRIVATE_KEY = "filigrane.private";
const SITE = "https://filigrane-nu.vercel.app";
const native = window.fetch.bind(window);
const stored = (area: "localStorage" | "sessionStorage", key: string) => { try { return window[area].getItem(key); } catch { return null; } };
const store = (area: "localStorage" | "sessionStorage", key: string, value: string | null) => { try { if (value === null) window[area].removeItem(key); else window[area].setItem(key, value); } catch { /* private window: the choice lasts until the page is closed */ } };

export interface Flow { host: string; route: "nym" | "direct" | "here"; count: number; failed: number; ms: number[] }
type State = "off" | "connecting" | "ready" | "failed";
export const net = {
  /** The choice of this tab, or the last one made for the whole browser. */
  on: (stored("sessionStorage", PRIVATE_KEY) ?? stored("localStorage", PRIVATE_KEY)) === "1",
  state: "off" as State,
  error: "",
  flows: new Map<string, Flow>(),
  /** Every request that left, for the report of docs/ROUTING-REPORT.md. It stays in the page. */
  log: [] as { at: number; host: string; route: Flow["route"]; what: string; sent: number; received: number; ms: number }[],
  onchange: null as (() => void) | null,
  /** Tunnels this page tried to open. */
  get tried() { return tunnels.tried; },
  /**
   * The choice applies to the whole life of a page, so that no request can slip out in between. `here`: for this tab only. The
   * other tabs keep what they have in any case: one that is private stays private when it is loaded again.
   */
  toggle(on: boolean, here = false) { if (!here) store("localStorage", PRIVATE_KEY, on ? "1" : null); store("sessionStorage", PRIVATE_KEY, on ? "1" : "0"); location.reload(); },
};
if (net.on) store("sessionStorage", PRIVATE_KEY, "1");
const say = (state: State, error = "") => { net.state = state; net.error = error; net.onchange?.(); };

/** The servers of this page, the most needed first. chain.ts names them before the first request, with a question that says nothing about the visitor. */
export const servers: [url: string, question?: RequestInit][] = [];
/**
 * What the page already wants to read from its node while no tunnel is open. It then serves as the first question of each try,
 * instead of an empty one, so that the tunnel which wins brings the answer with it. Never a transaction: a try can be repeated.
 */
let wanted: { url: string; init: RequestInit } | null = null;
const reads = (init?: RequestInit) => typeof init?.body === "string" && !/"method":"(?!eth_(call|getBlockByNumber|getBalance|chainId)")/.test(init.body);
const brought = new WeakMap<Tunnel, { body: unknown; answer: Promise<Response> }>();
/** The first requests of each tunnel to each server, while they are on their way. */
const contacts = new WeakMap<Tunnel, Map<string, Promise<unknown>>>();
/** Fails when the page leaves a tunnel. What was on its way there would otherwise wait for an answer that cannot come. */
const ends = new WeakMap<Tunnel, Promise<never>>();
const outlive = <T>(tunnel: Tunnel, work: Promise<T>): Promise<T> => Promise.race([work, ends.get(tunnel)!]);
/** The library, loaded once from this site: the module, to copy, and its worker. A worker made from a blob obeys the policy of the page. */
let library: Promise<Blob> | null = null;
const script = async (name: string) => {
  const r = await native(name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return new Blob([await r.arrayBuffer()], { type: "text/javascript" });
};
const load = () => (library ??= Promise.all([script("tunnel.js"), script("tunnel.worker.js")]).then(
  ([module, worker]) => { (globalThis as { filigraneTunnel?: string }).filigraneTunnel = URL.createObjectURL(worker); return module; },
  (e) => { library = null; throw e; }));
/**
 * Who tells the address of a server, through the mixnet. The library asks 9.9.9.9 first, which refuses most exits: on 1 January 2027
 * the first answer of a server came after 9.5 seconds with its list, and 4.8 with this one (median, 8 tunnels each).
 */
export const LOOKUP = ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"];
const STORE = "filigrane-tunnel-", KEPT = "wasm-client-storage-";
/** The library keeps the keys of each tunnel in this browser. Those of tunnels that no page uses any more are deleted. A tunnel in use holds a lock with its name, in this tab or in another. */
async function tidy() {
  for (const { name } of await indexedDB.databases())
    if (name?.startsWith(KEPT + STORE)) await navigator.locks.request(name, { ifAvailable: true }, (free) => { if (free) indexedDB.deleteDatabase(name); });
}

/**
 * Opens one tunnel, and contacts all the servers at once: finding the address of a server through the mixnet takes about seven
 * seconds the first time. The first answer proves that the exit works: many do not.
 *
 * The library keeps one tunnel per module. Each copy of the module, which an address of its own makes, has its own: its own
 * worker, its own identity at Nym and its own exit. So a tunnel is replaced without a new page.
 */
async function dig(late: () => boolean): Promise<Tunnel> {
  const address = URL.createObjectURL(await load());
  const nym = (await import(address)) as typeof import("./tunnel");
  URL.revokeObjectURL(address);
  const id = STORE + crypto.randomUUID();
  let gone!: (e: Error) => void;
  const closed = new Promise<never>((_, no) => (gone = no));
  closed.catch(() => {});
  let release!: () => void;
  void navigator.locks?.request(KEPT + id, () => new Promise<void>((r) => (release = r))).catch(() => {});
  const close = () => { gone(new Error("The private connection stopped.")); void nym.disconnectMixTunnel().catch(() => {}).then(() => { release?.(); return tidy(); }).catch(() => {}); };
  try { await nym.setupMixTunnel({ forceTls: true, clientId: id, dohEndpoints: LOOKUP }); } catch (e) { close(); throw e; }
  if (late()) { close(); throw new Error("too late"); }
  let over!: () => void;
  const made: Tunnel = { fetch: nym.mixFetch as unknown as typeof fetch, close: () => { clearInterval(watch); close(); }, over: new Promise((r) => (over = r)) };
  const watch = setInterval(() => void nym.getTunnelState().then((s) => { if (s.state === "failed" || s.state === "shutdown") over(); }, () => {}), 3_000);
  const first = new Map<string, Promise<unknown>>();
  contacts.set(made, first);
  ends.set(made, closed);
  for (const [i, [url, hello]] of servers.entries()) {
    const { host } = new URL(url), question = !i && wanted?.url === new URL(url).href ? wanted.init : hello, c = count(host, "nym", () => made.fetch(url, question), question, null);
    c.catch(() => {});
    first.set(host, c);
    if (question !== hello) brought.set(made, { body: question!.body, answer: c });
  }
  try { if (servers[0]) await first.get(new URL(servers[0][0]).host); } catch (e) { made.close(); throw e; }
  return made;
}
void tidy().catch(() => {});
const tunnels = new Tunnels(dig, (state, why) => say(state, why));
export const open = () => tunnels.get();
/** The account signs out: nothing leaves any more, until the page is loaded again and opens another tunnel. So a server cannot link two accounts by the address they come from. */
let closed = false;
export const close = () => { closed = true; };
/** What tells that the tunnel in use died without a word, for example while the computer slept. */
const beats = new WeakMap<Tunnel, ReturnType<typeof pulse>>();
function heard(tunnel: Tunnel, answered: boolean) {
  let beat = beats.get(tunnel);
  if (!beat) beats.set(tunnel, (beat = pulse(() => performance.now())));
  if (beat(answered) === "dead") tunnels.leave(tunnel, "stopped");
  if (answered) { clearTimeout(quiet); quiet = setTimeout(stillThere, QUIET); }
}
/** Nobody notices a dead tunnel while the page asks nothing. After ten seconds without an answer, a page that somebody looks at asks the smallest question there is. */
const QUIET = 10_000;
let quiet: ReturnType<typeof setTimeout>, flying = 0;
function stillThere() {
  if (net.state === "ready" && !document.hidden && servers[0] && !flying) void through(servers[0][0], servers[0][1]).then((r) => r.arrayBuffer()).catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (net.on) stillThere(); });

/** Zama's public key files are the same for everyone. The build copies them next to the page, to spare the mixnet 5 MB. */
const kept: Record<string, string> = await native("zama/files.json").then((r) => (r.ok ? r.json() : {}), () => ({}));

const sizeOf = (body: unknown) => (typeof body === "string" ? body.length : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength : 0);
async function count(host: string, route: Flow["route"], run: () => Promise<Response>, init?: RequestInit, tunnel: Tunnel | null = null) {
  const key = `${host} ${route}`, flow = net.flows.get(key) ?? { host, route, count: 0, failed: 0, ms: [] }, from = performance.now();
  net.flows.set(key, flow);
  flow.count++;
  const line = { at: Math.round(from), host, route, what: typeof init?.body === "string" ? [...new Set(init.body.match(/"eth_\w+"/g))].join(" ").replaceAll('"', "") : "", sent: sizeOf(init?.body), received: -1, ms: -1 };
  if (net.log.push(line) > 2_000) net.log.shift();
  if (tunnel) { flying++; heard(tunnel, false); } // the silence begins with the question
  const waits = tunnel ? setInterval(() => heard(tunnel, false), TICK) : undefined;
  try {
    const response = await run();
    if (tunnel) heard(tunnel, true);
    line.ms = Math.round(performance.now() - from);
    void response.clone().arrayBuffer().then((b) => { line.received = b.byteLength; }, () => {});
    flow.ms.push(performance.now() - from);
    if (flow.ms.length > 50) flow.ms.shift();
    return response;
  } catch (error) { flow.failed++; if (tunnel) heard(tunnel, false); throw error; } finally { clearInterval(waits); if (tunnel) flying--; }
}

/** The door, with patience for a node that is a block late. */
export const routed = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  (init?.method === "POST" && !(input instanceof Request) && rules.hosts.length && gathered(new URL(input, location.href), init.body)) || patient(() => through(input, init), init?.body);
/** Which questions travel together, and which answers are remembered: chain.ts says it, before the first one. */
export const rules: Rules = { hosts: [], steady: () => false };
const gathered = gather((url, body) => patient(() => through(url, { method: "POST", headers: { "content-type": "application/json" }, body }), body), rules);
async function through(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (!/^https?:$/.test(url.protocol)) return native(input, init);
  const ours = url.origin === location.origin;
  if (closed) throw new Error("This account signed out.");
  if (ours && !url.pathname.startsWith("/api/")) {
    if (net.on && ((init?.method ?? "GET") !== "GET" || url.search)) throw new Error("With the private connection, the host of this site only gives its files.");
    return native(input, init);
  }
  // The page and the node are on this very computer: there is no server to hide from, and the mixnet could not reach them.
  const local = [url, location].every((x) => /^(localhost|127\.0\.0\.1)$/.test(x.hostname)) && !ours;
  if (!net.on || local) return count(url.host, net.on ? "here" : "direct", () => native(input, init), init);
  const copy = kept[url.href];
  if (copy) return count("Zama key files, copied on this site", "here", () => native(copy));
  if (net.state !== "ready" && reads(init) && url.href === new URL(servers[0]?.[0] ?? location.href).href) wanted ??= { url: url.href, init: { ...init, signal: null } };
  const tunnel = await open().finally(() => (wanted = null));
  const ready = brought.get(tunnel);
  if (ready && ready.body === init?.body) { brought.delete(tunnel); return ready.answer; }
  await outlive(tunnel, contacts.get(tunnel)?.get(url.host) ?? Promise.resolve()).catch(() => {}); // a request that joins a contact in progress is faster than a second one
  const to = ours && /^(localhost|127\.)/.test(url.hostname) ? SITE + url.pathname : url.href; // a copy of the site on the visitor's computer has no server
  return count(ours ? "This site, to get test gas" : url.host, "nym", () => outlive(tunnel, tunnel.fetch(input instanceof Request ? input : to, init)), init, tunnel);
}
window.fetch = async (input, init) => {
  for (const list of taps) if (typeof init?.body === "string") list.push({ url: String(input instanceof Request ? input.url : input), init });
  return routed(input, init);
};
export interface Sent { url: string; init: RequestInit }
const taps = new Set<Sent[]>();
/** Runs `work` and returns the requests with a body that the page sent meanwhile, so that one of them can be sent again. */
export async function record<T>(work: () => Promise<T>): Promise<[T, Sent[]]> {
  const list: Sent[] = [];
  taps.add(list);
  try { return [await work(), list]; } finally { taps.delete(list); }
}

/** The worker that encrypts has its own fetch. This one replaces it with a call to the door above. */
export function encryptWorker(): Worker {
  // A worker made from a blob obeys the content security policy of this page. One loaded from a file would not.
  const code = `import ${JSON.stringify(new URL("encrypt.js", location.href).href)};`;
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), { type: "module", name: "filigrane-encrypt" });
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = async ({ data: { id, url, method, headers, body } }) => {
    try {
      const r = await routed(url, { method, headers, ...(body ? { body } : {}) }), bytes = await r.arrayBuffer();
      port1.postMessage({ id, status: r.status, statusText: r.statusText, headers: [...r.headers], body: bytes }, [bytes]);
    } catch (error) { port1.postMessage({ id, error: String((error as Error)?.message ?? error) }); }
  };
  worker.postMessage({ filigraneDoor: port2 }, [port2]);
  return worker;
}

/** With the private connection, the site is kept in this browser (public/sw.js), so opening it again does not contact its host. Without it, nothing is kept. */
async function keepSite() {
  if (!("serviceWorker" in navigator)) return;
  if (net.on) return void (await navigator.serviceWorker.register("sw.js", { updateViaCache: "all" }));
  if (stored("localStorage", PRIVATE_KEY) === "1") return; // another tab may still need it
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  for (const name of await caches.keys()) if (name.startsWith("filigrane-")) await caches.delete(name);
}
const soon = () => setTimeout(() => void keepSite().catch(() => { /* the site works without it */ }), 2_000);
if (document.readyState === "complete") soon(); else addEventListener("load", soon);

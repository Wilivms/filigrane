/**
 * One door for every request of the page. By default it is the browser's own fetch. With the private connection on, every
 * request to another server goes through the Nym mixnet, and nothing falls back to the open internet: if the mixnet is
 * down, the request fails. index.html also adds a content security policy, so the browser itself blocks what would go around
 * (test/leaks.mjs tries every way out, and names the two that no policy covers).
 * Import this file before anything that makes requests.
 */
import { pulse, TICK } from "./alive";
import { patient } from "./late";
export const PRIVATE_KEY = "filigrane.private";
const RETRY_KEY = "filigrane.private.tries";
const SITE = "https://filigrane-nu.vercel.app";
const native = window.fetch.bind(window);
const stored = (area: "localStorage" | "sessionStorage", key: string) => { try { return window[area].getItem(key); } catch { return null; } };
const store = (area: "localStorage" | "sessionStorage", key: string, value: string | null) => { try { if (value === null) window[area].removeItem(key); else window[area].setItem(key, value); } catch { /* private window: the choice lasts until the page is closed */ } };

export interface Flow { host: string; route: "nym" | "direct" | "here"; count: number; failed: number; ms: number[] }
type State = "off" | "connecting" | "ready" | "failed";
export const net = {
  on: stored("localStorage", PRIVATE_KEY) === "1",
  state: "off" as State,
  error: "",
  flows: new Map<string, Flow>(),
  /** Every request that left, for the report of docs/ROUTING-REPORT.md. It stays in the page. */
  log: [] as { at: number; host: string; route: Flow["route"]; what: string; sent: number; received: number; ms: number }[],
  onchange: null as (() => void) | null,
  /** The choice applies to the whole life of a page, so that no request can slip out in between. */
  toggle(on: boolean) { store("localStorage", PRIVATE_KEY, on ? "1" : null); store("sessionStorage", RETRY_KEY, null); location.reload(); },
};
const say = (state: State, error = "") => { net.state = state; net.error = error; net.onchange?.(); };

/** The servers of this page, the most needed first. chain.ts names them before the first request, with a question that says nothing about the visitor. */
export const servers: [url: string, question?: RequestInit][] = [];
const contacts = new Map<string, Promise<unknown>>(), PATIENCE = 20_000;
/** Contacts them all at once. Resolves with the first one's answer, which proves that the exit of the tunnel works: some do not. */
async function contact(through: typeof fetch) {
  for (const [url, question] of servers) { const { host } = new URL(url); contacts.set(host, count(host, "nym", () => through(url, question), question)); }
  for (const c of contacts.values()) c.catch(() => {});
  const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("the exit of the tunnel does not answer")), PATIENCE));
  if (servers[0]) await Promise.race([contacts.get(new URL(servers[0][0]).host), late]);
}

/** An open tunnel can die, for example while the computer sleeps. The page then says so: a new one needs a fresh page, and the visitor may be filling a form. */
const beat = pulse(() => Date.now());
const heard = (answered: boolean) => { const now = beat(answered); if (now === "dead" && net.state === "ready") say("failed", "stopped"); else if (now === "alive" && net.error === "stopped") say("ready"); };

let tunnel: Promise<typeof fetch> | null = null;
/** Opens the tunnel once per page. The library cannot open a second one, so another entry gateway needs a fresh page. */
export function open(): Promise<typeof fetch> {
  return (tunnel ??= (async () => {
    say("connecting");
    try {
      const nym = await import("@nymproject/mix-fetch");
      await nym.setupMixTunnel({ forceTls: true });
      // The first contact with a server takes about ten seconds, the next ones about one: all are contacted now, in parallel.
      await contact(nym.mixFetch as typeof fetch);
      store("sessionStorage", RETRY_KEY, null);
      say("ready");
      return nym.mixFetch as typeof fetch;
    } catch (error) {
      const tries = Number(stored("sessionStorage", RETRY_KEY) ?? 0);
      if (tries < 3 && stored("localStorage", PRIVATE_KEY) === "1") { store("sessionStorage", RETRY_KEY, String(tries + 1)); setTimeout(() => location.reload(), 400); }
      else say("failed", String((error as Error)?.message ?? error));
      throw new Error("The private connection is not available. Nothing was sent.");
    }
  })());
}

/** Zama's public key files are the same for everyone. The build copies them next to the page, to spare the mixnet 5 MB. */
const kept: Record<string, string> = await native("zama/files.json").then((r) => (r.ok ? r.json() : {}), () => ({}));

const sizeOf = (body: unknown) => (typeof body === "string" ? body.length : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength : 0);
async function count(host: string, route: Flow["route"], run: () => Promise<Response>, init?: RequestInit) {
  const key = `${host} ${route}`, flow = net.flows.get(key) ?? { host, route, count: 0, failed: 0, ms: [] }, from = performance.now();
  net.flows.set(key, flow);
  flow.count++;
  const line = { at: Math.round(from), host, route, what: typeof init?.body === "string" ? [...new Set(init.body.match(/"eth_\w+"/g))].join(" ").replaceAll('"', "") : "", sent: sizeOf(init?.body), received: -1, ms: -1 };
  if (net.log.push(line) > 2_000) net.log.shift();
  const waits = route === "nym" ? setInterval(() => heard(false), TICK) : undefined;
  try {
    const response = await run();
    if (route === "nym") heard(true);
    line.ms = Math.round(performance.now() - from);
    void response.clone().arrayBuffer().then((b) => { line.received = b.byteLength; }, () => {});
    flow.ms.push(performance.now() - from);
    if (flow.ms.length > 50) flow.ms.shift();
    return response;
  } catch (error) { flow.failed++; if (route === "nym") heard(false); throw error; } finally { clearInterval(waits); }
}

/** A browser asks for compressed answers by itself. Through the mixnet the page has to do it. */
const unzipped = (r: Response) => (r.headers.get("content-encoding") === "gzip" && r.body ? new Response(r.body.pipeThrough(new DecompressionStream("gzip")), { status: r.status, statusText: r.statusText, headers: [...r.headers].filter(([k]) => !/^content-(encoding|length)$/i.test(k)) }) : r);

/** The door, with patience for a node that is a block late. */
export const routed = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => patient(() => through(input, init), init?.body);
async function through(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (!/^https?:$/.test(url.protocol)) return native(input, init);
  const ours = url.origin === location.origin;
  if (ours && !url.pathname.startsWith("/api/")) return native(input, init);
  // The page and the node are on this very computer: there is no server to hide from, and the mixnet could not reach them.
  const local = [url, location].every((x) => /^(localhost|127\.0\.0\.1)$/.test(x.hostname)) && !ours;
  if (!net.on || local) return count(url.host, net.on ? "here" : "direct", () => native(input, init), init);
  const copy = kept[url.href];
  if (copy) return count("Zama key files, copied on this site", "here", () => native(copy));
  const tunnel = await open();
  await contacts.get(url.host)?.catch(() => {}); // a request that joins a contact in progress is faster than a second one
  const to = ours && /^(localhost|127\.)/.test(url.hostname) ? SITE + url.pathname : url.href; // a copy of the site on the visitor's computer has no server
  return count(ours ? "This site, to get test gas" : url.host, "nym", async () => unzipped(await tunnel(input instanceof Request ? input : to, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}))), "accept-encoding": "gzip" } })), init);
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
  for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  for (const name of await caches.keys()) if (name.startsWith("filigrane-")) await caches.delete(name);
}
const soon = () => setTimeout(() => void keepSite().catch(() => { /* the site works without it */ }), 2_000);
if (document.readyState === "complete") soon(); else addEventListener("load", soon);

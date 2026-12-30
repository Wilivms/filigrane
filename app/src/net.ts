/**
 * One door for every request of the page. By default it is the browser's own fetch. With the private connection on, every
 * request to another server goes through the Nym mixnet, and nothing falls back to the open internet: if the mixnet is
 * down, the request fails. index.html also adds a content security policy, so the browser itself blocks what would go around
 * (test/leaks.mjs tries every way out, and names the two that no policy covers).
 * Import this file before anything that makes requests.
 */
export const PRIVATE_KEY = "filigrane.private";
const RETRY_KEY = "filigrane.private.tries";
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
  onchange: null as (() => void) | null,
  /** The choice applies to the whole life of a page, so that no request can slip out in between. */
  toggle(on: boolean) { store("localStorage", PRIVATE_KEY, on ? "1" : null); store("sessionStorage", RETRY_KEY, null); location.reload(); },
};
const say = (state: State, error = "") => { net.state = state; net.error = error; net.onchange?.(); };

let tunnel: Promise<typeof fetch> | null = null;
/** Opens the tunnel once per page. The library cannot open a second one, so another entry gateway needs a fresh page. */
export function open(): Promise<typeof fetch> {
  return (tunnel ??= (async () => {
    say("connecting");
    try {
      const nym = await import("@nymproject/mix-fetch");
      await nym.setupMixTunnel({ forceTls: true });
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

async function count(host: string, route: Flow["route"], run: () => Promise<Response>) {
  const key = `${host} ${route}`, flow = net.flows.get(key) ?? { host, route, count: 0, failed: 0, ms: [] }, from = performance.now();
  net.flows.set(key, flow);
  flow.count++;
  try {
    const response = await run();
    flow.ms.push(performance.now() - from);
    if (flow.ms.length > 50) flow.ms.shift();
    return response;
  } catch (error) { flow.failed++; throw error; }
}

export async function routed(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (!/^https?:$/.test(url.protocol)) return native(input, init);
  const ours = url.origin === location.origin;
  if (ours && !url.pathname.startsWith("/api/")) return native(input, init);
  if (!net.on) return count(url.host, "direct", () => native(input, init));
  const copy = kept[url.href];
  if (copy) return count("Zama key files, copied on this site", "here", () => native(copy));
  const through = await open();
  return count(ours ? "This site, to get test gas" : url.host, "nym", () => through(input instanceof Request ? input : url.href, init));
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

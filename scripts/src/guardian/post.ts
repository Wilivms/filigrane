/**
 * The letters of the guardian to its owner, through the Nym mixnet from end to end. What they contain and who may write them is
 * in app/src/letter.ts. This program is apart from the one that watches: anybody who knows the address can send anything to it,
 * and if that ever stops it, the watch goes on.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deserialize, serialize } from "node:v8";
import { newSecret, pairingCode, SIZE, Writer, type News, type Pairing } from "../../../app/src/letter.js";
import { LEAK, watchSockets } from "./nym.js";

/** Exit code when Nym cannot be reached. */
const LOST = 4;
interface Kept { secret: string; address: string; databases: { name: string; version: number; stores: Record<string, { keys: IDBValidKey[]; values: unknown[] }> }[] }
const done = <T>(r: IDBRequest<T>) => new Promise<T>((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); });

/** The client keeps its keys in the database of a browser. Node has none: this one lives in memory, and goes to a file. */
async function dump(): Promise<Kept["databases"]> {
  return Promise.all((await indexedDB.databases()).map(async ({ name, version }) => {
    const db = await done(indexedDB.open(name!)), stores: Record<string, { keys: IDBValidKey[]; values: unknown[] }> = {};
    for (const s of db.objectStoreNames) { const store = db.transaction(s).objectStore(s); stores[s] = { keys: await done(store.getAllKeys()), values: await done(store.getAll()) }; }
    db.close();
    return { name: name!, version: version!, stores };
  }));
}
async function restore(databases: Kept["databases"]) {
  for (const { name, version, stores } of databases) {
    const ask = indexedDB.open(name, version);
    ask.onupgradeneeded = () => { for (const s of Object.keys(stores)) ask.result.createObjectStore(s); };
    const db = await done(ask);
    for (const [s, { keys, values }] of Object.entries(stores)) { const store = db.transaction(s, "readwrite").objectStore(s); for (const [i, k] of keys.entries()) await done(store.put(values[i], k)); }
    db.close();
  }
}

const DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex")}`), out = "";
  for (; n; n /= 58n) out = DIGITS[Number(n % 58n)] + out;
  return "1".repeat(Math.max(0, bytes.findIndex((b) => b !== 0))) + out;
}

export interface Post { pairing: Pairing; reply: (tag: string, letter: Uint8Array) => Promise<void> }
/** Opens the client, with the identity of `file` if there is one. */
export async function openPost(file: string, receive: (letter: Uint8Array, tag: string) => void): Promise<Post> {
  // @ts-ignore: this file of the library has no types
  await import("fake-indexeddb/auto");
  (globalThis as any).self ??= globalThis;
  const path = createRequire(import.meta.url).resolve("@nymproject/nym-client-wasm"), nym = await import("@nymproject/nym-client-wasm") as any;
  const wasm = await nym.default({ module_or_path: readFileSync(path.replace(/\.js$/, "_bg.wasm")) });
  nym.set_panic_hook();
  const kept: Kept | null = existsSync(file) ? deserialize(readFileSync(file)) : null;
  if (kept) await restore(kept.databases);
  /**
   * The library gives the tag as an object without any way to read it, and wants a text to answer (nym-client-wasm 1.4.1). The
   * object points to 16 bytes, after a counter of 4. The version is fixed in package.json, and test-letters.ts gets answers this way.
   */
  const textOf = (tag: { __wbg_ptr: number }) => base58(new Uint8Array(wasm.memory.buffer, tag.__wbg_ptr + 4, 16));
  const client = await new nym.NymClient((letter: Uint8Array, tag?: { __wbg_ptr: number }) => { if (tag && letter.length === SIZE) receive(letter, textOf(tag)); }, {
    clientId: "filigrane-guardian", forceTls: true,
    // Without this, a client that starts again keeps its keys and takes another gateway: its address changes, and what waited for it is lost.
    ...(kept ? { preferredGateway: kept.address.split("@")[1] } : {}),
    // Cover traffic and random delays stay as the library sets them. Its statistics do not leave.
    clientOverride: { statsReporting: { enabled: false } },
  });
  const pairing = { address: client.selfAddress() as string, secret: kept?.secret ?? newSecret() };
  if (kept && kept.address !== pairing.address) throw new Error("the address of the guardian has changed");
  if (!kept) writeFileSync(file, serialize({ ...pairing, databases: await dump() } satisfies Kept), { mode: 0o600, flag: "wx" });
  return { pairing, reply: async (tag, letter) => void (await client.send_reply(letter, tag)) };
}
export const pairingOf = (file: string): string | null => (existsSync(file) ? pairingCode(deserialize(readFileSync(file)) as Kept) : null);

/** The program: started by main.ts, which gives it the news at each beat. */
export async function deliver(file: string, every: number, news: News) {
  for (const event of ["uncaughtException", "unhandledRejection"] as const) process.on(event, () => process.exit(LOST));
  watchSockets((what) => { process.send?.({ leak: what }); process.exit(LEAK); });
  console.log = console.info = console.debug = () => {}; // the library writes there what it receives, and from which gateway
  process.on("disconnect", () => process.exit(0)); // the guardian has gone: nobody would give any news
  const dead = setTimeout(() => process.exit(LOST), 60_000), seconds = () => Date.now() / 1_000;
  let post: Post | null = null;
  const early: [Uint8Array, string][] = [], writer = () => (book ??= new Writer<string>(post!.pairing.secret, every, news));
  let book: Writer<string> | null = null;
  const send = ({ tag, letter }: { tag: string; letter: Uint8Array }) => post!.reply(tag, letter).catch(() => {});
  const receive = async (letter: Uint8Array, tag: string) => { if (!post) return void early.push([letter, tag]); const answer = await writer().receive(letter, tag, seconds()); if (answer) await send(answer); };
  process.on("message", (m: { news?: News }) => { if (m.news) { news = m.news; if (post) writer().news = news; } });
  post = await openPost(file, (letter, tag) => void receive(letter, tag));
  clearTimeout(dead);
  process.send?.({ open: true });
  for (const [letter, tag] of early.slice(-20)) await receive(letter, tag);
  // Its own beat: a letter leaves because it is time, never because of what it says.
  setInterval(() => void writer().round(seconds()).then((all) => all.forEach(send)), every * 1_000);
}

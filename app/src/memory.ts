/**
 * What this browser already knows about its accounts, so that opening the page again asks nobody about them: their address, and
 * the amounts they have read. A handle always means the same value, so a value once read stays true.
 *
 * The amounts are encrypted with a key that the browser keeps and gives to no script (WebCrypto, not extractable). That stops
 * someone who copies the files of the browser less than a password would: whoever can use this browser can open them. Signing
 * out deletes them. Only the private connection uses this: without it, the servers see the visitor anyway.
 */
import { keccak256, type Hex } from "viem";

const NAME = "filigrane.memory", KNOWN = "filigrane.known";

/** Public facts: the address of an account, by its key, and the public key of a passkey. */
export const known = {
  all: (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KNOWN) ?? "{}"); } catch { return {}; } },
  get: (key: string) => known.all()[key] ?? null,
  set(key: string, value: string) { try { localStorage.setItem(KNOWN, JSON.stringify({ ...known.all(), [key]: value })); } catch { /* private window: it is asked again */ } },
  /** Forgets the accounts with these addresses, and the public keys with these hashes. */
  drop(gone: string[]) { try { const kept = Object.entries(known.all()).filter(([, v]) => !gone.includes(v) && !(v.length === 130 && gone.includes(keccak256(v as Hex)))); localStorage.setItem(KNOWN, JSON.stringify(Object.fromEntries(kept))); } catch { /* nothing was kept */ } },
};

const done = <T>(r: IDBRequest<T>) => new Promise<T>((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); });
let base: Promise<IDBDatabase> | null = null;
const store = async (mode: IDBTransactionMode) => {
  base ??= new Promise((yes, no) => { const r = indexedDB.open(NAME, 1); r.onupgradeneeded = () => void r.result.createObjectStore("all"); r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); });
  return (await base).transaction("all", mode).objectStore("all");
};
async function key(): Promise<CryptoKey> {
  const kept = await done((await store("readonly")).get("key"));
  if (kept) return kept as CryptoKey;
  const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  // Two tabs may come here together: the first key written is the one that both use.
  await done((await store("readwrite")).add(made, "key")).catch(() => {});
  return (await done((await store("readonly")).get("key"))) as CryptoKey;
}
const at = (account: string) => `values ${account.toLowerCase()}`;

async function read(name: string): Promise<string | null> {
  try {
    const kept = (await done((await store("readonly")).get(name))) as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined;
    return kept ? new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: kept.iv, additionalData: new TextEncoder().encode(name) }, await key(), kept.data)) : null;
  } catch { return null; }
}
/** False if the browser keeps nothing, as in some private windows. */
async function write(name: string, text: string): Promise<boolean> {
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, await key(), new TextEncoder().encode(text));
    await done((await store("readwrite")).put({ iv, data }, name));
    return true;
  } catch { return false; }
}

/** The amounts that this account has read here. Empty if there are none, or if the browser keeps nothing. */
export async function recall(account: string): Promise<Map<string, bigint>> {
  return new Map((JSON.parse((await read(at(account))) ?? "[]") as [string, string][]).map(([h, v]) => [h, BigInt(v)]));
}
/** Keeps the last amounts read. The oldest ones belong to handles that the vaults no longer use. */
export const keep = (account: string, values: Map<string, bigint>, most = 2_000) => write(at(account), JSON.stringify([...values].slice(-most).map(([h, v]) => [h, String(v)])));
/** The pairing codes of the guardians of an account, by vault. They open its news, so they are kept like its amounts. */
export async function pairings(account: string): Promise<Record<string, string>> { const text = await read(`letters ${account.toLowerCase()}`); return text ? JSON.parse(text) : {}; }
export const keepPairings = (account: string, all: Record<string, string>) => write(`letters ${account.toLowerCase()}`, JSON.stringify(all));
export async function forget(accounts: string[]) {
  try { for (const a of accounts) for (const name of [at(a), `letters ${a.toLowerCase()}`]) await done((await store("readwrite")).delete(name)); } catch { /* nothing was kept */ }
}

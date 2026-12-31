/**
 * What this browser already knows about its accounts, so that opening the page again asks nobody about them: their address, and
 * the amounts they have read. A handle always means the same value, so a value once read stays true.
 *
 * The amounts are encrypted with a key that the browser keeps and gives to no script (WebCrypto, not extractable). That stops
 * someone who copies the files of the browser less than a password would: whoever can use this browser can open them. Signing
 * out deletes them. Only the private connection uses this: without it, the servers see the visitor anyway.
 */
const NAME = "filigrane.memory", KNOWN = "filigrane.known";

/** Public facts: the address of an account, by its key, and the public key of a passkey. */
export const known = {
  all: (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KNOWN) ?? "{}"); } catch { return {}; } },
  get: (key: string) => known.all()[key] ?? null,
  set(key: string, value: string) { try { localStorage.setItem(KNOWN, JSON.stringify({ ...known.all(), [key]: value })); } catch { /* private window: it is asked again */ } },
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

/** The amounts that this account has read here. Empty if there are none, or if the browser keeps nothing. */
export async function recall(account: string): Promise<Map<string, bigint>> {
  try {
    const kept = (await done((await store("readonly")).get(at(account)))) as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined;
    if (!kept) return new Map();
    const text = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: kept.iv, additionalData: new TextEncoder().encode(at(account)) }, await key(), kept.data));
    return new Map((JSON.parse(text) as [string, string][]).map(([h, v]) => [h, BigInt(v)]));
  } catch { return new Map(); }
}
/** Keeps the last amounts read. The oldest ones belong to handles that the vaults no longer use. */
export async function keep(account: string, values: Map<string, bigint>, most = 2_000) {
  try {
    const text = JSON.stringify([...values].slice(-most).map(([h, v]) => [h, String(v)])), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(at(account)) }, await key(), new TextEncoder().encode(text));
    await done((await store("readwrite")).put({ iv, data }, at(account)));
  } catch { /* the browser keeps nothing: the amounts are read again next time */ }
}
export async function forget(accounts: string[]) {
  try { for (const a of accounts) await done((await store("readwrite")).delete(at(a))); } catch { /* nothing was kept */ }
}

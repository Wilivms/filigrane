/**
 * Accounts that come out of a passkey. The passkey computes a secret that never leaves the device in another form (WebAuthn
 * PRF extension), and every test account is derived from it: the same passkey always gives the same fund, the same lender, and the same
 * test lenders that the page plays to make a vote possible. The keys
 * live in the memory of the page and are never stored.
 *
 * Someone who only wants to try the site gets the same set of accounts from a random secret instead. It stays in this tab, so
 * that a reload does not lose the vault, and disappears with it. Test money only.
 */
import { concat, hexToBytes, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const PROMPT = new TextEncoder().encode("filigrane accounts, version 1");
const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const secretOf = (c: PublicKeyCredential) => (c.getClientExtensionResults() as any).prf?.results?.first as ArrayBuffer | undefined;
const TOO_OLD = "This passkey cannot hold an account here. Try another device or browser, or connect a wallet.";

async function ask(id?: ArrayBuffer): Promise<ArrayBuffer> {
  const got = (await navigator.credentials.get({ publicKey: {
    challenge: bytes(32), userVerification: "required", allowCredentials: id ? [{ type: "public-key", id }] : [],
    extensions: { prf: { eval: { first: PROMPT } } } as AuthenticationExtensionsClientInputs,
  } })) as PublicKeyCredential;
  const secret = secretOf(got);
  if (!secret) throw new Error(TOO_OLD);
  return secret;
}
async function make(): Promise<ArrayBuffer> {
  const made = (await navigator.credentials.create({ publicKey: {
    challenge: bytes(32), rp: { name: "Filigrane" }, user: { id: bytes(16), name: "Filigrane test account", displayName: "Filigrane test account" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    extensions: { prf: { eval: { first: PROMPT } } } as AuthenticationExtensionsClientInputs,
  } })) as PublicKeyCredential;
  if (!(made.getClientExtensionResults() as any).prf?.enabled) throw new Error(TOO_OLD);
  return secretOf(made) ?? ask(made.rawId); // many devices only answer at the first sign-in
}
export async function passkeyAccounts(create: boolean) {
  if (!window.PublicKeyCredential) throw new Error("This browser has no passkeys. Connect a wallet instead.");
  let secret: ArrayBuffer;
  try { secret = await (create ? make() : ask()); }
  catch (error) { if ((error as Error).name === "NotAllowedError") throw new Error("The passkey request was closed. Nothing happened."); throw error; }
  return derive(new Uint8Array(secret));
}
const GUEST = "filigrane.guest";
export function guestAccounts() {
  let kept: string | null = null;
  try { kept = sessionStorage.getItem(GUEST); } catch { /* storage is off: the accounts then last until the page closes */ }
  const secret = /^0x[0-9a-f]{64}$/.test(kept ?? "") ? hexToBytes(kept as Hex) : bytes(32);
  try { sessionStorage.setItem(GUEST, toHex(secret)); } catch { /* same */ }
  return derive(secret);
}
export const hasGuest = () => { try { return !!sessionStorage.getItem(GUEST); } catch { return false; } };
/** Which accounts this tab was using, so that a reload comes back to the same ones. */
const KIND = "filigrane.guest.post-quantum";
export const keepKind = (pq: boolean) => { try { if (pq) sessionStorage.setItem(KIND, "1"); else sessionStorage.removeItem(KIND); } catch { /* a reload then opens the ordinary ones */ } };
export const guestIsPostQuantum = () => { try { return !!sessionStorage.getItem(KIND); } catch { return false; } };
export const forgetGuest = () => { try { sessionStorage.removeItem(GUEST); sessionStorage.removeItem(KIND); sessionStorage.removeItem("filigrane.story"); } catch { /* nothing was kept */ } };
function derive(secret: Uint8Array) {
  const key = (role: string): Hex => keccak256(concat([toHex(secret), toHex(`filigrane/${role}`)]));
  /** A seat held by a post-quantum account: the seed of its key, and the ordinary account that carries its orders. Nothing is shared between two seats. */
  const postQuantum = (seat: "lender" | "fund") => ({ seed: key(`ml-dsa-65 ${seat}`), carrier: privateKeyToAccount(key(`carrier ${seat}`)) });
  return { postQuantum, lender: privateKeyToAccount(key("lender")), fund: privateKeyToAccount(key("fund")), helpers: [1, 2, 3, 4].map((n) => privateKeyToAccount(key(`helper ${n}`))) };
}

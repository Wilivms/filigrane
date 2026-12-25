/**
 * Accounts that come out of a passkey. The passkey computes a secret that never leaves the device in another form (WebAuthn
 * PRF extension), and every test account is derived from it: the same passkey always gives the same fund, the same lender, and the same
 * test lenders that the page plays to make a vote possible. The keys
 * live in the memory of the page and are never stored.
 */
import { concat, keccak256, toHex, type Hex } from "viem";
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
  const key = (role: string): Hex => keccak256(concat([toHex(new Uint8Array(secret)), toHex(`filigrane/${role}`)]));
  return { lender: privateKeyToAccount(key("lender")), fund: privateKeyToAccount(key("fund")), helpers: [1, 2, 3, 4].map((n) => privateKeyToAccount(key(`helper ${n}`))) };
}

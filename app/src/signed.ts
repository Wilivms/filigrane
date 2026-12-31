/**
 * The keys of an account that signs without sending (contracts/src/account/SignedAccount.sol): a passkey, whose signature the
 * chain checks itself, or a browser wallet. The page carries what they sign, so it can go through the private connection.
 */
import { bytesToBigInt, bytesToHex, concat, encodeAbiParameters, getAddress, hashTypedData, hexToBytes, keccak256, numberToHex, padHex, toHex, type Abi, type Address, type Hex } from "viem";
import accountJson from "../../deployments/abi/SignedAccount.json" with { type: "json" };
import factoryJson from "../../deployments/abi/SignedAccountFactory.json" with { type: "json" };
import type { Key, Kind, Typed } from "./account.js";

/** One key can have several accounts: here a lender and a fund. */
export const kind = (number: bigint): Kind => ({ name: "Filigrane Account", abi: accountJson as Abi, factoryAbi: factoryJson as Abi, first: [number], around: 200_000n, creation: 3_300_000n });

// ---------------------------------------------------------------- wallet

/** A browser shows one request at a time, and refuses a second one. */
let turn: Promise<unknown> = Promise.resolve();
const alone = <T>(ask: () => Promise<T>): Promise<T> => { const mine = turn.then(ask, ask); turn = mine.catch(() => {}); return mine; };

type Provider = { request: (q: { method: string; params?: unknown }) => Promise<unknown> };
/** A wallet that only signs. It shows the content of each message, and sends nothing. */
export function walletKey(provider: Provider, address: Address): Key {
  const publicKey = padHex(getAddress(address), { size: 32 }).toLowerCase() as Hex;
  return {
    publicKey, keyHash: keccak256(publicKey), readable: true, asks: true,
    async sign(message) {
      const signature = await alone(() => provider.request({ method: "eth_signTypedData_v4", params: [address, forWallet(message)] }) as Promise<Hex>), v = Number(`0x${signature.slice(130)}`);
      return v < 27 ? concat([signature.slice(0, 130) as Hex, numberToHex(v + 27, { size: 1 })]) : signature; // some hardware wallets count from zero
    },
  };
}
/** Wallets read this message as text: large numbers become words, and the domain needs its own type. */
function forWallet(message: Typed) {
  const { domain, types, primaryType, message: content } = message as { domain: Record<string, unknown>; types: Record<string, unknown>; primaryType: string; message: unknown };
  const fields = [["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"]].filter(([n]) => domain[n!] !== undefined).map(([name, type]) => ({ name, type }));
  return JSON.stringify({ domain, types: { ...types, EIP712Domain: fields }, primaryType, message: content }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

// ---------------------------------------------------------------- passkey

const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn, B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
export interface Passkey { id: Uint8Array<ArrayBuffer>; publicKey: Hex }

/** r and s, out of the DER form that browsers give. The chain wants the low form of s. */
export function split(der: Uint8Array): { r: bigint; s: bigint } {
  let at = der[1]! & 0x80 ? 3 : 2;
  const next = () => { if (der[at] !== 2) throw new Error("this signature cannot be read"); const size = der[at + 1]!, from = at + 2; at = from + size; return bytesToBigInt(der.slice(from, at)); };
  const r = next(), s = next();
  return { r, s: s > ORDER / 2n ? ORDER - s : s };
}
/** The six fields one after the other, without the offset that a struct would have in front: the library of the contract reads them so. */
const authType = [{ name: "r", type: "bytes32" }, { name: "s", type: "bytes32" }, { name: "challengeIndex", type: "uint256" }, { name: "typeIndex", type: "uint256" }, { name: "authenticatorData", type: "bytes" }, { name: "clientDataJSON", type: "string" }] as const;
/** What the contract reads: the signature, and the data that the browser signed around the message. */
export function wrap(answer: { signature: ArrayBuffer; authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer }): Hex {
  const { r, s } = split(new Uint8Array(answer.signature)), text = new TextDecoder().decode(answer.clientDataJSON);
  return encodeAbiParameters(authType, [numberToHex(r, { size: 32 }), numberToHex(s, { size: 32 }), BigInt(text.indexOf('"challenge"')), BigInt(text.indexOf('"type"')), bytesToHex(new Uint8Array(answer.authenticatorData)), text]);
}
const CLOSED = "The passkey request was closed. Nothing happened.";
const closed = (error: unknown): never => { throw (error as Error).name === "NotAllowedError" ? new Error(CLOSED) : error; };

export function passkeyKey({ id, publicKey }: Passkey): Key {
  return {
    publicKey, keyHash: keccak256(publicKey), asks: true,
    async sign(message) {
      const got = await alone(async () => (await navigator.credentials.get({ publicKey: { challenge: hexToBytes(hashTypedData(message)) as Uint8Array<ArrayBuffer>, userVerification: "required", allowCredentials: [{ type: "public-key", id }] } }).catch(closed)) as PublicKeyCredential);
      return wrap(got.response as AuthenticatorAssertionResponse);
    },
  };
}

/** Inside the passkey, the page writes which account it opens: `1` alone for the first key, `2` and the hash of the first key for the next ones. */
const FIRST = 1, NEXT = 2;
export async function createPasskey(firstKeyHash?: Hex): Promise<Passkey> {
  if (!window.PublicKeyCredential) throw new Error("This browser has no passkeys. Connect a wallet instead.");
  const user = firstKeyHash ? new Uint8Array([NEXT, ...hexToBytes(firstKeyHash)]) : new Uint8Array([FIRST, ...crypto.getRandomValues(new Uint8Array(32))]);
  const name = firstKeyHash ? "Filigrane account, spare key" : "Filigrane account";
  const made = (await navigator.credentials.create({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: "Filigrane" }, user: { id: user, name, displayName: name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" },
  } }).catch(closed)) as PublicKeyCredential;
  const spki = (made.response as AuthenticatorAttestationResponse).getPublicKey();
  if (!spki) throw new Error("This passkey cannot sign for the chain. Try another device or browser.");
  return { id: new Uint8Array(made.rawId), publicKey: bytesToHex(new Uint8Array(spki).slice(-64)) };
}

const mod = (a: bigint, m: bigint) => ((a % m) + m) % m;
const pow = (a: bigint, e: bigint, m: bigint) => { let out = 1n, x = mod(a, m); for (; e; e >>= 1n) { if (e & 1n) out = (out * x) % m; x = (x * x) % m; } return out; };
type Point = [bigint, bigint] | null;
const G: Point = [0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n, 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n];
function add(a: Point, b: Point): Point {
  if (!a || !b) return a ?? b;
  if (a[0] === b[0] && mod(a[1] + b[1], P) === 0n) return null;
  const k = a[0] === b[0] ? (3n * a[0] * a[0] - 3n) * pow(2n * a[1], P - 2n, P) : (b[1] - a[1]) * pow(b[0] - a[0], P - 2n, P), x = mod(k * k - a[0] - b[0], P);
  return [x, mod(k * (a[0] - x) - a[1], P)];
}
const times = (k: bigint, p: Point): Point => { let out: Point = null; for (let x = p; k; k >>= 1n, x = add(x, x)) if (k & 1n) out = add(out, x); return out; };
/** A sign-in does not give the public key, but its signature leaves only two possible ones. No secret is involved. */
export function candidates(hash: Uint8Array, r: bigint, s: bigint): Hex[] {
  const y = pow(r * r * r - 3n * r + B, (P + 1n) / 4n, P), inverse = pow(r, ORDER - 2n, ORDER), minus = times(mod(-bytesToBigInt(hash) * inverse, ORDER), G);
  return [y, P - y].map((v) => add(times(mod(s * inverse, ORDER), [r, v]), minus)!).map(([x, z]) => concat([numberToHex(x, { size: 32 }), numberToHex(z, { size: 32 })]));
}
const digest = async (data: BufferSource) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));

export interface Found { id: Uint8Array<ArrayBuffer>; keys: Hex[]; firstKeyHash?: Hex }
/** Reads a sign-in: which passkey it is, its two possible public keys, and the account that it opens if it is a spare key. Null for a passkey of the first kind. */
export async function found(got: PublicKeyCredential): Promise<Found | null> {
  const { userHandle, signature, authenticatorData, clientDataJSON } = got.response as AuthenticatorAssertionResponse, user = new Uint8Array(userHandle ?? new ArrayBuffer(0));
  if (user.length !== 33) return null;
  const { r, s } = split(new Uint8Array(signature)), signed = new Uint8Array([...new Uint8Array(authenticatorData), ...(await digest(clientDataJSON))]);
  return { id: new Uint8Array(got.rawId), keys: candidates(await digest(signed), r, s), ...(user[0] === NEXT ? { firstKeyHash: toHex(user.slice(1)) } : {}) };
}
/** Two sign-ins leave one public key in common. Needed only if none of the two possible accounts exists yet. */
export async function askAgain(first: Found): Promise<Hex> {
  const got = (await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: "required", allowCredentials: [{ type: "public-key", id: first.id }] } }).catch(closed)) as PublicKeyCredential;
  const again = (await found(got))!.keys, common = first.keys.find((k) => again.includes(k));
  if (!common) throw new Error("This passkey could not be read. Try again.");
  return common;
}

/**
 * The recovery key of a post-quantum account: SLH-DSA-SHA2-128s (FIPS 205). It rests on a hash function alone, not on the
 * lattices of the key it can replace. It lives in a file that the page gives once and does not keep. Each account has a key of
 * its own, so that the two seats of one person do not show the same one onchain. Loaded only when someone uses it.
 */
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { concat, getAddress, hashTypedData, hexToBytes, isAddress, keccak256, padHex, toHex, type Address, type Hex } from "viem";
import { type Kind, type Typed } from "./account.js";

const TITLE = "Filigrane recovery key";
export interface Backup { title: string; note: string; chainId: number; secret: Hex; accounts: Address[] }

export const backupOf = (chainId: number, accounts: Address[]): Backup => ({
  title: TITLE, note: "Keep this file away from the device that holds your passkey. Whoever has it can ask to replace the key of these accounts, and you can cancel that.",
  chainId, secret: toHex(crypto.getRandomValues(new Uint8Array(32))), accounts,
});
export function readBackup(text: string, chainId: number): Backup {
  let b: Backup | null = null;
  try { b = JSON.parse(text); } catch { /* said below */ }
  if (b?.title !== TITLE || !/^0x[0-9a-f]{64}$/.test(b.secret) || !Array.isArray(b.accounts) || !b.accounts.length || !b.accounts.every((a) => isAddress(a))) throw new Error("This is not a recovery file of Filigrane.");
  if (b.chainId !== chainId) throw new Error("This recovery file is for another network.");
  return { ...b, accounts: b.accounts.map((a) => getAddress(a)) };
}

/** `standIn`: a local node has no such verifier. Its stand-in takes a hash for a signature, and proves nothing. */
export function recoveryKey(secret: Hex, account: Address, standIn = false) {
  const seed = hexToBytes(concat([keccak256(concat([secret, account, "0x01"])), keccak256(concat([secret, account, "0x02"]))])).slice(0, 48);
  const { publicKey, secretKey } = slh_dsa_sha2_128s.keygen(seed), key = toHex(publicKey);
  const sign = (message: Typed): Hex => { const hash = hashTypedData(message); return standIn ? padHex(keccak256(concat([key, hash])), { dir: "right", size: 7856 }) : toHex(slh_dsa_sha2_128s.sign(hexToBytes(hash), secretKey)); };
  return { publicKey: key, sign };
}

const domain = (kind: Kind, chainId: number, account: Address) => ({ name: kind.name, version: "1", chainId, verifyingContract: account });
/** What the recovery key signs when it is chosen: it works, and it is for this account. */
export const choiceOf = (kind: Kind, chainId: number, account: Address, recoveryKey: Hex) => ({ domain: domain(kind, chainId, account), types: { RecoveryKey: [{ name: "recoveryKey", type: "bytes32" }] }, primaryType: "RecoveryKey", message: { recoveryKey } }) as Typed;
/** What the recovery key and the new key both sign. */
export const replacementOf = (kind: Kind, chainId: number, account: Address, newKeyHash: Hex, number: bigint, deadline: bigint) =>
  ({ domain: domain(kind, chainId, account), types: { ReplaceKey: [{ name: "newKeyHash", type: "bytes32" }, { name: "number", type: "uint256" }, { name: "deadline", type: "uint256" }] }, primaryType: "ReplaceKey", message: { newKeyHash, number, deadline } }) as Typed;

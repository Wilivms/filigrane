/**
 * The key of a post-quantum account: ML-DSA-65 (FIPS 204). The account is contracts/src/account/PostQuantumAccount.sol, and
 * what it signs is in account.ts. This library is loaded only if someone chooses it.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { concat, hashTypedData, hexToBytes, keccak256, padHex, toHex, type Abi, type Hex } from "viem";
import accountJson from "../../deployments/abi/PostQuantumAccount.json" with { type: "json" };
import factoryJson from "../../deployments/abi/PostQuantumAccountFactory.json" with { type: "json" };
import type { Key, Kind } from "./account.js";

export const KIND: Kind = { name: "Filigrane Post-Quantum Account", abi: accountJson as Abi, factoryAbi: factoryJson as Abi, first: [], around: 120_000n, creation: 1_500_000n };

/** The same 32 secret bytes always give the same key. A local node has no ML-DSA verifier: its stand-in accepts a hash instead of a signature, and proves nothing. */
export function keyFrom(seed: Hex, standIn = false): Key {
  const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(seed)), key = toHex(publicKey);
  const sign = (hash: Hex) => (standIn ? padHex(keccak256(concat([key, hash])), { dir: "right", size: 3309 }) : toHex(ml_dsa65.sign(hexToBytes(hash), secretKey)));
  return { publicKey: key, keyHash: keccak256(publicKey), sign: async (message) => sign(hashTypedData(message)) };
}

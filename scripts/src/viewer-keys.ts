/**
 * Makes the three public viewer keys once, and refuses a key that is used for anything else.
 *
 *   npm run viewers
 *
 * They are public on purpose: see viewers.ts. This never prints a key.
 */
import { existsSync } from "node:fs";
import { mnemonicToAccount } from "viem/accounts";
import { client } from "./chain.js";
import { crankActor } from "./crank.js";
import { makeViewers, ROLES, viewer, VIEWERS_FILE } from "./viewers.js";

if (!existsSync(VIEWERS_FILE)) {
  const addresses = makeViewers();
  console.log("written:", JSON.stringify(addresses));
  process.exit(0);
}
const others = new Set([crankActor().address, ...Array.from({ length: 1_000 }, (_, i) => mnemonicToAccount(process.env.TESTNET_MNEMONIC!, { addressIndex: i }).address)]);
for (const role of ROLES) {
  const { address } = viewer(role);
  if (others.has(address)) throw new Error(`${role}: this key belongs to an account of the demo`);
  const [balance, sent] = await Promise.all([client.getBalance({ address }), client.getTransactionCount({ address })]);
  if (balance > 0n || sent > 0) throw new Error(`${role}: ${address} has money or has sent transactions`);
  console.log(role, address, "owns nothing and never acted");
}
process.exit(0);

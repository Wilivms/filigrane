/**
 * Read-only access, given through the ACL of the Zama Protocol. Lender A, Lender B and the fund of the demo each let one
 * viewer key decrypt what they can decrypt themselves, in one vault and in the cash token, until a date.
 *
 * The three viewer keys are public ON PURPOSE: they are in deployments/viewers-<chain>.json and in the page, so that a
 * visitor reads real amounts with no account. Such a key owns nothing, holds no position and has no gas. All it can do is
 * read what the site shows. Never put any other key in that file: `npm run viewers` refuses one that is used elsewhere.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Actor, chainId, deployment, local, now } from "./chain.js";
import { log } from "./crank.js";
import { path } from "./paths.js";

export const ROLES = ["lenderA", "lenderB", "fund"] as const;
export type Role = (typeof ROLES)[number];
export type Readers = Record<Role, Actor>;

export const VIEWERS_FILE = path(`deployments/viewers-${chainId}.json`);
const newKeys = () => Object.fromEntries(ROLES.map((role) => [role, generatePrivateKey()])) as Record<Role, Hex>;
/** Makes the three keys and writes them. Returns their addresses, never the keys. */
export function makeViewers() {
  const made = newKeys();
  const note = "Public on purpose: these keys can only read the demo vault. They own nothing. See scripts/src/viewers.ts.";
  const addresses = Object.fromEntries(ROLES.map((role) => [role, privateKeyToAccount(made[role]).address]));
  writeFileSync(VIEWERS_FILE, `${JSON.stringify({ note, addresses, keys: made }, null, 2)}\n`);
  return addresses;
}
// On a local node nobody else needs these keys: make them on the way.
if (local && !existsSync(VIEWERS_FILE)) makeViewers();
const keys: Record<Role, Hex> | null = existsSync(VIEWERS_FILE) ? JSON.parse(readFileSync(VIEWERS_FILE, "utf8")).keys : null;
export const viewer = (role: Role) => privateKeyToAccount(keys![role]);

const DAY = 86_400;
const LENGTH = 60 * DAY;
const RENEW = 10 * DAY;
const cash: Address = deployment.factories.demo.cash;

/** End of the access given by one account, in seconds. 0 if there is none. */
async function endOf(from: Actor, contractAddress: Address, role: Role) {
  return Number(await from.sdk.delegations.getExpiry({ contractAddress, delegatorAddress: from.address, delegateAddress: viewer(role).address }));
}

/** Gives or renews what ends in less than ten days. */
export async function renewViewers(vault: Address, readers: Readers) {
  if (!keys) return;
  const time = await now();
  for (const role of ROLES)
    for (const contractAddress of [vault, cash]) {
      if ((await endOf(readers[role], contractAddress, role)) - time > RENEW) continue;
      const hash = await readers[role].share(contractAddress, viewer(role).address, time + LENGTH);
      log(vault, `${readers[role].name} lets a viewer read until ${new Date((time + LENGTH) * 1000).toISOString().slice(0, 10)}`, hash);
    }
}

export async function viewersReady(vault: Address, readers: Readers) {
  if (!keys) return false;
  const time = await now();
  const ends = await Promise.all(ROLES.flatMap((role) => [vault, cash].map((contract) => endOf(readers[role], contract, role))));
  return ends.every((end) => end > time);
}

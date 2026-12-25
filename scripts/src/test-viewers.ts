/**
 * The three public viewer keys, tried for real against the demo vault:
 *   1. each one reads what its owner reads, with no transaction and no gas;
 *   2. none reads what a rival owns. The SDK checks the access list first and stops there, so the request that has just
 *      opened the reader's own loan is sent again with the loan of the rival: the answer is then the relayer's own;
 *   3. none can act on the vault or move a token.
 *
 *   npm run test:viewers     on BSC testnet, or with CHAIN_ID=31337 on a local node after `npm run seed`
 */
import type { Address } from "viem";
import { BaseError, ContractFunctionRevertedError } from "viem";
import { Actor, client, deployment, local, vaultAbi, view, type Handle } from "./chain.js";
import { Rank, type Position } from "./crank.js";
import { Demo } from "./demo.js";
import { assetAbi } from "./supply.js";
import { ROLES, viewer, type Role } from "./viewers.js";

const say = (text: string) => process.stdout.write(`${text}\n`);
const check = (ok: boolean, text: string) => {
  if (!ok) throw new Error(`failed: ${text}`);
  say(`ok: ${text}`);
};
console.log = () => {};
const demo = await Demo.load();
const vault = demo.open.address;
const owners = demo.readers();
const viewers = Object.fromEntries(ROLES.map((role) => [role, new Actor(`viewer ${role}`, viewer(role))])) as Record<Role, Actor>;
const cash: Address = deployment.factories.demo.cash;

/** What Zama's servers answered, so that a refusal made by the SDK alone is not counted as theirs. */
const answers: { url: string; status: number; body: string }[] = [];
const requests: { url: string; init: RequestInit }[] = [];
const plainFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await plainFetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  if (typeof init?.body === "string" && /delegated-user-decrypt$/.test(url)) requests.push({ url, init });
  if (url.includes("relayer")) answers.push({ url, status: response.status, body: (await response.clone().text()).slice(0, 300) });
  return response;
};

const claimOf = async (role: Role) => (await view<Position>(vault, vaultAbi, "position", [Rank.Senior, owners[role].address])).claim;
const claims = { lenderA: await claimOf("lenderA"), lenderB: await claimOf("lenderB") };
const books = await view<[Handle[], Handle[], Handle[], Handle]>(vault, vaultAbi, "books");

// 1. reading
for (const role of ["lenderA", "lenderB"] as const) {
  const balance = await view<Handle>(cash, assetAbi, "confidentialBalanceOf", [owners[role].address]);
  const [claim] = await viewers[role].readAs(owners[role].address, vault, claims[role]);
  await viewers[role].readAs(owners[role].address, cash, balance);
  check(claim === (await owners[role].read(vault, claims[role]))[0], `the viewer of ${role} reads its loan: ${claim! / 10n ** 6n} dollars`);
}
const all = [...books[0], ...books[2], claims.lenderA, claims.lenderB];
const seen = await viewers.fund.readAs(owners.fund.address, vault, ...all);
check(seen.at(-1)! > 0n && seen.at(-2)! > 0n, "the viewer of the fund reads the collateral and both loans");

// 2. refusals
async function refused(by: Role, owner: Role, handle: Handle, text: string) {
  answers.length = 0;
  const wanted = [{ encryptedValue: handle, contractAddress: vault }];
  const error = await viewers[by].sdk.decryption
    .delegatedDecryptValues(wanted, owners[owner].address, { waitForPropagation: false })
    .then(() => null, (e: Error) => e);
  // A service that is down also fails: only an answer of the access list counts.
  const causes: string[] = [];
  for (let e = error as Error | undefined; e; e = e.cause as Error | undefined) causes.push(e.name);
  check(causes.some((name) => /^(AclUserDecryptionError|NotEntitledError|DelegationNotFoundError|DelegationExpiredError)$/.test(name)), `${text} (${causes.join(" < ")})`);
  for (const { url, status, body } of answers) say(`    ${status} ${url}\n    ${body}`);
}
await refused("lenderA", "lenderA", claims.lenderB, "viewer A is refused the loan of Lender B");
await refused("lenderA", "lenderB", claims.lenderB, "viewer A cannot pretend that Lender B gave it access");
await refused("lenderB", "lenderB", claims.lenderA, "viewer B is refused the loan of Lender A");
await refused("lenderA", "lenderA", books[2][0]!, "viewer A is refused the total debt");
/** The signed request that opened `own`, sent again for `other`. Returns the label of the relayer, or null if it opened. */
async function relayerAnswer(own: Handle, other: Handle): Promise<string | null> {
  const sent = requests.find((r) => String(r.init.body).toLowerCase().includes(own.slice(2).toLowerCase()));
  if (!sent) throw new Error("the request of the reader for its own loan was not seen");
  const body = String(sent.init.body).replaceAll(new RegExp(own.slice(2), "gi"), other.slice(2));
  let answer = await plainFetch(sent.url, { ...sent.init, signal: undefined, body }), data = await answer.json();
  const job = data?.result?.jobId;
  for (let n = 0; job && answer.status === 202 && n < 30; n++) {
    await new Promise((r) => setTimeout(r, 1_000));
    answer = await plainFetch(`${sent.url}/${job}`);
    data = await answer.json();
  }
  return data.status === "succeeded" ? null : `${answer.status} ${data.error?.label ?? "no label"}`;
}
if (!local) {
  check((await relayerAnswer(claims.lenderA, claims.lenderA)) === null, "sent again as it is, the request of viewer A opens its own loan");
  for (const [text, own, other] of [["viewer A, loan of Lender B", claims.lenderA, claims.lenderB], ["viewer B, loan of Lender A", claims.lenderB, claims.lenderA], ["viewer A, total debt", claims.lenderA, books[2][0]!]] as const) {
    const label = await relayerAnswer(own, other);
    check(label === "400 not_allowed_on_host_acl", `the relayer refuses, ${text}: ${label}`);
  }
}
const alone = await viewers.lenderA.sdk.decryption.decryptValues([{ encryptedValue: claims.lenderA, contractAddress: vault }]).then(() => null, (e: Error) => e);
check(alone?.name === "NotEntitledError", `a viewer has no right of its own (${alone?.name})`);

// 3. acting
const zero = `0x${"0".repeat(64)}` as const;
const calls: [string, unknown[]][] = [
  ["withdraw", [0, zero, "0x"]],
  ["withdrawCash", [zero, "0x"]],
  ["proposeTerms", [0, vault, 0, 0, zero, "0x"]],
  ["repay", [0, owners.lenderA.address, zero, "0x"]],
  ["requestException", [5, 0, zero, "0x"]],
  ["lend", [0, zero, "0x"]],
  ["declareDebt", [zero, zero, "0x"]],
  ["removeDeclaration", [owners.lenderA.address]],
  ["confirmShortfall", []],
  ["confirmOverdue", [0]],
  ["requestClose", [0, owners.lenderA.address]],
  ["offerPosition", [vault, zero, "0x"]],
];
for (const role of ROLES) {
  const errors: string[] = [];
  for (const [functionName, args] of calls) {
    const error = await client
      .simulateContract({ address: vault, abi: vaultAbi, functionName, args, account: viewers[role].address } as never)
      .then(() => null, (e: unknown) => e);
    const revert = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    if (!(revert instanceof ContractFunctionRevertedError)) throw error ?? new Error(`${functionName} went through`);
    errors.push(revert.data?.errorName ?? "revert");
  }
  check(errors.length === calls.length, `the viewer of ${role} cannot act: ${[...new Set(errors)].join(", ")}`);
  const balance = await view<Handle>(cash, assetAbi, "confidentialBalanceOf", [viewers[role].address]);
  check((await client.getBalance({ address: viewers[role].address })) === 0n && BigInt(balance) === 0n, "and it owns nothing");
}
say(local ? "done, on a local node: only the test on chain 97 asks the real relayer" : "done, with the real relayer");
process.exit(0);

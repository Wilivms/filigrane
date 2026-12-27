/**
 * Reads every transaction of the recorded story and of the post-quantum accounts again, from the chain, and fails if a secret amount appears in clear in a
 * call, in an event of ours or in an event of the Zama contracts. It sends nothing and needs no key.
 *
 *   npm run scan
 *
 * Only on BSC testnet: a local node does not really encrypt, it writes every amount in clear in the proofs.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, fallback, http, type Abi, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import { path } from "./paths.js";
import { scan, type Secret, type Sent } from "./scan.js";

const nodes = ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.bnbchain.org", "https://bsc-testnet-rpc.publicnode.com"];
const client = createPublicClient({ chain: bscTestnet, transport: fallback(nodes.map((n) => http(n, { retryCount: 3, retryDelay: 700, timeout: 15_000 }))) });

type Recording = { secrets?: Secret[]; transactions: { step: string; hash: Hex; result?: string }[] };
const abis = ["FiligraneVault", "FiligraneFactory", "TestAsset", "ERC7984ERC20Wrapper", "ShockFeed", "PostQuantumAccount", "PostQuantumAccountFactory"].map((n) => JSON.parse(readFileSync(path(`deployments/abi/${n}.json`), "utf8")) as Abi);
const erc20 = [
  { type: "function", name: "mint", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] },
  { type: "event", name: "Transfer", inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "value", type: "uint256" }] },
  { type: "event", name: "Approval", inputs: [{ name: "owner", type: "address", indexed: true }, { name: "spender", type: "address", indexed: true }, { name: "value", type: "uint256" }] },
] as const satisfies Abi;

let failed = false;
for (const [name, file] of [["The story", "story-97.json"], ["Post-quantum accounts", "postquantum-97.json"]]) {
  const story = JSON.parse(readFileSync(path(`deployments/${file}`), "utf8")) as Recording;
  // The first recordings had no list: the amounts are then taken from the results.
  const secrets = story.secrets ?? story.transactions.flatMap((t) => /moved (\d+)/.exec(t.result ?? "")?.slice(1).map((amount) => ({ what: t.step, amount })) ?? []);
  const sent: Sent[] = [];
  for (let i = 0; i < story.transactions.length; i += 6)
    sent.push(...(await Promise.all(story.transactions.slice(i, i + 6).map(async ({ step, hash }) => {
      const [t, r] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
      return { hash, step, to: t.to, input: t.input, value: t.value, logs: r.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })) };
    }))));

  const { leaks, open, searched, small, fields } = scan(sent, secrets, [...abis, erc20 as Abi]);
  console.log(`\n== ${name}\n${sent.length} transactions, ${sent.reduce((n, t) => n + t.logs.length, 0)} events, ${fields} clear numbers read by name.`);
  console.log(`${searched} secret amounts searched in every byte. ${small} are too small for that (rates and fees, under 1,000): only the names are checked.\n`);
  console.log("Public by design:");
  for (const [name, { why, values }] of [...open].sort()) console.log(`  ${name}: ${why}. ${values.size > 4 ? `${values.size} values` : [...values].join("; ")}`);
  if (!secrets.length || !sent.length) leaks.push("nothing to check: the recording is empty");
  console.log(leaks.length ? `\n${leaks.length} LEAKS\n${leaks.map((l) => `  ${l}`).join("\n")}` : "\nNo secret amount appears in clear.");
  failed ||= leaks.length > 0;
}
process.exit(failed ? 1 : 0);

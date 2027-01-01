/**
 * Does the gas of a transaction tell its amount? On BSC testnet, with amounts really encrypted by Zama's network, this asks
 * the node what each operation would cost from the same block, for amounts from zero to the largest. Nothing is sent and no
 * key is needed: npm run test:gas
 *
 * What is compared is the gas without the price of the call data: a random ciphertext has a few zero bytes more or less,
 * 12 gas each, and the same amount encrypted twice changes them too.
 */
import { memoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaChain } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodeFunctionData, hexToBytes, http, numberToHex, type Abi, type Address, type Hex } from "viem";
import { bscTestnet } from "viem/chains";

const url = process.env.BSC_TESTNET_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";
const file = (path: string) => JSON.parse(readFileSync(new URL(`../../deployments/${path}`, import.meta.url), "utf8"));
const read = file("abi/FiligraneVault.json"), abi = (read.abi ?? read) as Abi, demo = file("demo-97.json") as { open: Address; sale: Address };
const transport = http(url, { retryCount: 5 }), client = createPublicClient({ chain: bscTestnet, transport });
const get = (address: Address, functionName: string, args: unknown[] = []) => client.readContract({ address, abi, functionName, args }) as Promise<any>;

async function encrypt(contractAddress: Address, userAddress: Address, value: bigint): Promise<Hex[]> {
  const chain = { ...zamaChain, network: url }, walletClient = createWalletClient({ account: userAddress, chain: bscTestnet, transport });
  const config = { chains: [chain], publicClient: client, walletClient, storage: memoryStorage, relayers: { [chain.id]: node() }, telemetry: "off", runtime: { singleThread: true } };
  const sdk = new ZamaSDK(createConfig(config as unknown as Parameters<typeof createConfig>[0]));
  const { encryptedValues, inputProof } = await sdk.encrypt({ values: [{ value, type: "euint64" as const }], contractAddress, userAddress });
  return [...encryptedValues, inputProof] as Hex[];
}

const AMOUNTS = [0n, 1n, 50_000_000n, 40_000_000_000n, 9_000_000_000_000n, 18_000_000_000_000_000_000n];
const block = numberToHex(await client.getBlockNumber());
/** The exact gas of a call, and the same without the price of its data. */
async function cost(from: Address, to: Address, functionName: string, args: unknown[]) {
  const data = encodeFunctionData({ abi, functionName, args }), bytes = hexToBytes(data), zeros = bytes.filter((b) => b === 0).length;
  const answer = (await client.request({ method: "eth_createAccessList", params: [{ from, to, data, gas: numberToHex(20_000_000) }, block] } as never)) as { gasUsed: Hex; error?: string };
  return answer.error ? null : { gas: Number(answer.gasUsed), plain: Number(answer.gasUsed) - zeros * 4 - (bytes.length - zeros) * 16 };
}

let failed = 0;
async function compare(name: string, from: Address, to: Address, args: unknown[]) {
  const all: { gas: number; plain: number }[] = [];
  for (const amount of AMOUNTS) {
    const one = await cost(from, to, name, [...args, ...(await encrypt(to, from, amount))]);
    if (!one) return console.log(`skip ${name}: the demo is not in a state that allows it now`);
    all.push(one);
  }
  const same = all.every((x) => x.plain === all[0]!.plain), gas = all.map((x) => x.gas);
  if (!same) failed++;
  console.log(`${same ? "ok  " : "FAIL"} ${name}: ${all[0]!.plain} gas for each of ${AMOUNTS.length} amounts, from ${AMOUNTS[0]} to ${AMOUNTS.at(-1)}. With the call data, ${Math.min(...gas)} to ${Math.max(...gas)}`);
}

const V = demo.open, fund: Address = await get(V, "borrower"), now = Date.now() / 1000;
await compare("deposit", fund, V, [0]);
await compare("withdraw", fund, V, [0]);
for (let n = Number(await get(V, "termsCount")) - 1; n >= 0; n--) {
  const t = await get(V, "terms", [n]);
  if (t.used || t.rank !== 0 || t.due <= now) continue;
  await compare("lend", t.lender, V, [BigInt(n)]);
  break;
}
/* A repayment needs a borrower that still lets its vault take its cash, and a bid an invited bidder: any vault will do. */
const { factories } = file("97.json"), factory = file("abi/FiligraneFactory.json"), done = new Set<string>();
const lists = await Promise.all([factories.demo, factories.standard].map((f) => client.readContract({ address: f.address, abi: (factory.abi ?? factory) as Abi, functionName: "vaults" }) as Promise<Address[]>));
const cash = factories.demo.cash as Address, isOperator = [{ type: "function", name: "isOperator", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "bool" }] }] as const;
const allows = (holder: Address, vault: Address) => client.readContract({ address: cash, abi: isOperator, functionName: "isOperator", args: [holder, vault] });
for (const vault of lists.flat().reverse()) {
  if (done.size === 2) break;
  const state = Number(await get(vault, "state")), borrower: Address = await get(vault, "borrower");
  if (state === 0 && !done.has("repay") && (await allows(borrower, vault)))
    for (const lender of ((await get(vault, "lenders", [0])) as Address[]).slice(0, 1))
      if (await cost(borrower, vault, "repay", [0, lender, ...(await encrypt(vault, borrower, 1n))])) {
        await compare("repay", borrower, vault, [0, lender]);
        done.add("repay");
      }
  const sale = await get(vault, "sale"), round = Number(sale[0]);
  if (!done.has("bid") && Number(sale[1]) > now)
    for (const bidder of ((await get(vault, "bidders", [round])) as Address[]).slice(0, 1))
      if ((await allows(bidder, vault)) && (await cost(bidder, vault, "bid", await encrypt(vault, bidder, 1n)))) {
        await compare("bid", bidder, vault, []);
        done.add("bid");
      }
}
for (const name of ["repay", "bid"]) if (!done.has(name)) console.log(`skip ${name}: no vault allows one now`);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);

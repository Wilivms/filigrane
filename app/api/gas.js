/**
 * Gives a little test gas to an account made by a passkey, so that a visitor can try the site with nothing.
 * It holds its own test key, used for nothing else: if someone empties it, the rest of the demo is not affected.
 * Each request needs a proof of work tied to the address and the day. An account that still has gas gets nothing.
 */
import { createPublicClient, createWalletClient, http, isAddress, keccak256, parseEther, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

// One gift pays the whole story of the Play page. Its transactions use 17M gas on BSC testnet, 0.0017 at 0.1 gwei, and its three lenders receive 0.001, and the last one needs 0.0004 in hand.
const GIFT = parseEther("0.0032"), LOW = parseEther("0.002");
const transport = http("https://bsc-testnet-rpc.publicnode.com", { retryCount: 3 });
const client = createPublicClient({ chain: bscTestnet, transport });
/** The first node sometimes refuses a transaction because it is full, so both get the same signed one. */
const nodes = [client, createPublicClient({ chain: bscTestnet, transport: http("https://bsc-testnet.bnbchain.org", { retryCount: 1 }) })];
/** At 0.1 gwei every validator of BSC testnet takes it. The public node advises less, which 8 of 10 refuse. */
async function send(account, to, nonce) {
  const wallet = createWalletClient({ account, chain: bscTestnet, transport });
  const serializedTransaction = await wallet.signTransaction(await wallet.prepareTransactionRequest({ to, value: GIFT, gas: 21_000n, nonce, gasPrice: 100_000_000n }));
  const answers = await Promise.allSettled(nodes.map((n) => n.sendRawTransaction({ serializedTransaction })));
  const taken = answers.find((a) => a.status === "fulfilled");
  if (!taken) throw answers[0].reason;
  return { hash: taken.value, signed: serializedTransaction };
}

export async function check({ address, day, nonce }, now = Date.now()) {
  if (typeof address !== "string" || !isAddress(address, { strict: false }) || !Number.isSafeInteger(day) || !Number.isSafeInteger(nonce) || nonce < 0) return "Wrong request.";
  if (Math.abs(day - Math.floor(now / 864e5)) > 1) return "The clock of this device is wrong.";
  if (BigInt(keccak256(toHex(`${address.toLowerCase()}:${day}:${nonce}`))) >> 240n) return "The proof of work is wrong.";
  return null;
}

export default async function handler(request, response) {
  response.setHeader("cache-control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ error: "POST only." });
  const wrong = await check(request.body ?? {});
  if (wrong) return response.status(400).json({ error: wrong });
  if (!process.env.GAS_KEY) return response.status(503).json({ error: "No test gas is available here. Connect a wallet instead." });
  try {
    const { address } = request.body, account = privateKeyToAccount(process.env.GAS_KEY);
    const [has, left] = await Promise.all([client.getBalance({ address }), client.getBalance({ address: account.address })]);
    if (has >= LOW) return response.status(200).json({ sent: false });
    if (left < GIFT + parseEther("0.0001")) return response.status(503).json({ error: "The test gas is used up for now. Connect a wallet instead, or come back tomorrow." });
    // Two requests at the same time can pick the same number: the second one asks for the next.
    for (let n = 0; ; n++)
      try {
        const nonce = (await client.getTransactionCount({ address: account.address, blockTag: "pending" })) + n;
        return response.status(200).json({ sent: true, ...(await send(account, address, nonce)) });
      } catch (error) { if (n === 3 || !/nonce|underpriced|already known/i.test(error.message)) throw error; }
  } catch (error) {
    console.error(error.shortMessage ?? error.message);
    return response.status(502).json({ error: "The test network did not answer. Try again in a minute." });
  }
}

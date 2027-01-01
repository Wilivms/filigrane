/**
 * Encrypts amounts in a process of its own, then stops. Encrypting keeps a processor busy for a second on a laptop and
 * for two minutes on the small server: in the main process, everything else would wait. It runs at the lowest priority.
 * Node runs this file without tsx, so it imports packages only.
 * It receives no key: an encrypted amount is tied to an address, not signed by it.
 */
import { fork } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import { memoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as zamaChain } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { bscTestnet } from "viem/chains";

interface Order {
  contract: Address;
  user: Address;
  values: string[];
}
type Answer = { sealed: Hex[] } | { error: string };

const LIMIT = 20 * 60_000;
/** Half the memory of the default settings: 180 MB instead of 400. */
const LIGHT = ["--max-old-space-size=64", "--max-semi-space-size=2"];
let last: Promise<unknown> = Promise.resolve();

/** One at a time: the server has little memory. */
export function seal(rpcUrl: string, contract: Address, user: Address, values: bigint[]): Promise<Hex[]> {
  const run = () =>
    new Promise<Hex[]>((resolve, reject) => {
      const env = { PATH: process.env.PATH, SEAL_RPC: rpcUrl };
      const child = fork(fileURLToPath(import.meta.url), [], { env, execArgv: LIGHT, timeout: LIMIT, killSignal: "SIGKILL" });
      child.once("message", (answer: Answer) => ("sealed" in answer ? resolve(answer.sealed) : reject(new Error(answer.error))));
      child.once("error", reject);
      child.once("exit", (code, signal) => reject(new Error(`the encryption stopped: ${signal ?? code}`))); // ignored after an answer
      child.send({ contract, user, values: values.map(String) } satisfies Order);
    });
  const result = last.then(run, run);
  last = result.catch(() => {});
  return result;
}

if (process.env.SEAL_RPC && process.send) {
  process.once("disconnect", () => process.exit(1));
  process.once("message", async ({ contract, user, values }: Order) => {
    let answer: Answer;
    try {
      setPriority(constants.priority.PRIORITY_LOW);
      const transport = http(process.env.SEAL_RPC, { retryCount: 5 });
      const publicClient = createPublicClient({ chain: bscTestnet, transport });
      const walletClient = createWalletClient({ account: user, chain: bscTestnet, transport });
      const chain = { ...zamaChain, network: process.env.SEAL_RPC };
      const config = { chains: [chain], publicClient, walletClient, storage: memoryStorage, relayers: { [chain.id]: node() }, telemetry: "off", runtime: { singleThread: true } };
      const sdk = new ZamaSDK(createConfig(config as unknown as Parameters<typeof createConfig>[0]));
      const { encryptedValues, inputProof } = await sdk.encrypt({
        values: values.map((value) => ({ value: BigInt(value), type: "euint64" as const })),
        contractAddress: contract,
        userAddress: user,
      });
      answer = { sealed: [...encryptedValues, inputProof] as Hex[] };
    } catch (error) {
      answer = { error: (error as Error).message };
    }
    process.send!(answer, () => process.exit(0));
  });
}

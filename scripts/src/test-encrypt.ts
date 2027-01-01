/**
 * Encrypting takes one second on a laptop and two minutes on the small server. The rest of the program must go on
 * meanwhile. And whoever carries the requests to Zama must not guess the amount from their size: one unit and the largest
 * amount leave alike. This test uses the real Zama network of BSC testnet and sends no transaction.
 *
 *   RPC and keys as for `npm run keep`, then: npm run test:encrypt
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { chainId, deployment, sleep } from "./chain.js";
import { operator } from "./demo.js";

if (chainId !== 97) throw new Error("run it on BSC testnet: a local node does not really encrypt");
await sleep(500);
const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();
const start = Date.now();
const [handle, proof] = await operator.encrypt(deployment.factories.demo.cash, 1n);
const longest = Math.round(delay.max / 1e6);
console.log(`encrypted in ${Date.now() - start} ms, longest pause of the program: ${longest} ms, ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
if (!/^0x[0-9a-f]{64}$/.test(handle!) || proof!.length < 100) throw new Error("wrong encrypted amount");
if (longest > 300) throw new Error("the program stopped while it was encrypting");

/** What Zama's relayer receives for an amount: method, path and length of each request that carries something. */
const real = globalThis.fetch;
async function carried(amount: bigint) {
  const said: string[] = [];
  globalThis.fetch = async (input, init) => {
    const r = new Request(input as RequestInfo, init), size = (await r.clone().arrayBuffer()).byteLength;
    if (size && /zama/.test(new URL(r.url).host)) said.push(`${r.method} ${new URL(r.url).pathname} ${size} bytes`);
    return real(input, init);
  };
  // In this process, where the requests can be seen: the program itself encrypts in another one.
  const { inputProof } = await operator.sdk.encrypt({ values: [{ value: amount, type: "euint64" }], contractAddress: deployment.factories.demo.cash, userAddress: operator.address });
  globalThis.fetch = real;
  return { said, proof: inputProof!.length / 2 - 1 };
}
const small = await carried(1n), large = await carried(2n ** 64n - 1n);
console.log(`one unit: ${small.said.join(", ")}, proof of ${small.proof} bytes`);
console.log(`largest amount: ${large.said.join(", ")}, proof of ${large.proof} bytes`);
if (!small.said.length) throw new Error("no request seen: the test looks at the wrong place");
if (JSON.stringify(small) !== JSON.stringify(large)) throw new Error("the size tells the amount");
process.exit(0);

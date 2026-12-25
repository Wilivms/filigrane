/**
 * Encrypting takes one second on a laptop and two minutes on the small server. The rest of the program must go on
 * meanwhile. This test uses the real Zama network of BSC testnet and sends no transaction.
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
process.exit(0);

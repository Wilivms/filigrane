/**
 * Fills the site once with everything a visitor should find, then exits. See demo.ts for the list.
 *
 *   npm run seed                    on BSC testnet, with the addresses of deployments/97.json
 *   CHAIN_ID=31337 npm run seed     on a local node
 *
 * It can run again at any time: it only adds what is missing. `npm run keep` does the same without end.
 */
import { writeFileSync } from "node:fs";
import { chainId, local, now, sleep, waitUntil } from "./chain.js";
import { crankActor, crankAll } from "./crank.js";
import { Demo, operator } from "./demo.js";
import { existsSync } from "node:fs";
import { path } from "./paths.js";
import { giveGas } from "./supply.js";
import { VIEWERS_FILE } from "./viewers.js";

if (!existsSync(VIEWERS_FILE)) throw new Error(`${VIEWERS_FILE} is missing: run "npm run viewers" once, then again "npm run seed"`);

const crank = crankActor();
await giveGas(operator, crank, local ? "1" : "0.002");
const demo = await Demo.load();
let missing: { name: string }[] = [];
for (let n = 0; ; n++) {
  if (n === 300) throw new Error(`still missing: ${missing.map((c) => c.name).join("; ")}`);
  await demo.upkeep();
  await crankAll(crank);
  await demo.keepVote();
  missing = (await demo.checks()).filter((c) => !c.ok);
  if (missing.length === 0) break;
  if (local) await waitUntil((await now()) + 30);
  else await sleep(5_000);
}
const text = JSON.stringify(demo.addresses(), null, 2);
writeFileSync(path(`deployments/demo-${chainId}.json`), `${text}\n`); // the site reads it
console.log(text);
process.exit(0);

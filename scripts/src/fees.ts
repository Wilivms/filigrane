/**
 * Encrypts once the fee that each vote of the demo offers. The contract accepts the same encrypted amount again, from
 * the same fund and for the same vault, so the server can ask for a vote at once. It only does what is missing.
 *
 *   npm run fees
 *
 * The file holds nothing secret: an encrypted amount is public onchain, and this one is always 1%.
 */
import { writeFileSync } from "node:fs";
import type { Hex } from "viem";
import { client, now, vaultAbi } from "./chain.js";
import { Demo, FEES_FILE, savedFees } from "./demo.js";

const fees: Record<string, Hex[]> = savedFees();
for (const { address, fund } of (await Demo.load()).votes) {
  fees[address] ??= await fund.encrypt(address, 100n);
  const args = [5, (await now()) + 86_400, ...fees[address]];
  const request = { address, abi: vaultAbi, functionName: "requestException", args, account: fund.address } as never;
  const answer = await client.estimateContractGas(request).then(() => "accepted", (e) => /(TooEarly|ExceptionInProgress)/.exec(e.message)?.[0] ?? "REFUSED");
  console.log(address, answer);
  if (answer === "REFUSED") process.exit(1);
}
writeFileSync(FEES_FILE, `${JSON.stringify(fees, null, 2)}\n`);
process.exit(0);

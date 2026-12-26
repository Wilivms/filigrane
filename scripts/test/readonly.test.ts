/** The mainnet preflight must have no way to send anything. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reader } from "../src/readonly.js";

test("every method that signs or sends is refused before it leaves", async () => {
  let calls = 0;
  const read = reader("http://nowhere.invalid", (async () => (calls++, new Response('{"result":"0x38"}'))) as typeof fetch);
  for (const method of ["eth_sendRawTransaction", "eth_sendTransaction", "eth_sign", "eth_signTransaction", "personal_sign", "eth_signTypedData_v4", "wallet_sendCalls", "eth_sendRawTransactionConditional"])
    await assert.rejects(read(method, "0x"), /only reads/);
  assert.equal(calls, 0);
  assert.equal(await read("eth_chainId"), "0x38");
});
test("the preflight has no wallet, no key and no other connection", () => {
  const source = readFileSync(new URL("../src/preflight.ts", import.meta.url), "utf8"), code = source.replace(/\/\*[\s\S]*?\*\/|\/\/ .*/g, "");
  assert.doesNotMatch(code, /createWalletClient|privateKey|mnemonic|loadEnvFile|chain\.js|child_process|eth_send|method:/i);
  assert.deepEqual([...code.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]), ["./readonly.js"]);
});

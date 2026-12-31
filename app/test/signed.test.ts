/** Run with `npm test`. What a passkey gives, read without a browser: the same data comes from Node's own P-256 keys. */
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { decodeAbiParameters, hexToBytes, toHex } from "viem";
import { candidates, split, wrap } from "../src/signed.ts";

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
function passkey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), { x, y } = publicKey.export({ format: "jwk" });
  return { privateKey, publicKey: toHex(Buffer.concat([Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")])) };
}

test("a sign-in leaves two possible keys, and the right one is always among them", () => {
  for (let n = 0; n < 40; n++) {
    const { privateKey, publicKey } = passkey(), data = Buffer.from(`sign-in ${n}`), { r, s } = split(sign("sha256", data, privateKey));
    const found = candidates(createHash("sha256").update(data).digest(), r, s);
    assert.equal(found.length, 2);
    assert.ok(found.includes(publicKey), `sign-in ${n}`);
  }
});
test("two sign-ins leave one key in common", () => {
  const { privateKey, publicKey } = passkey();
  const [a, b] = ["one", "two"].map((t) => { const { r, s } = split(sign("sha256", Buffer.from(t), privateKey)); return candidates(createHash("sha256").update(t).digest(), r, s); });
  assert.deepEqual(a!.filter((k) => b!.includes(k)), [publicKey]);
});
test("s is always given in its low form", () => {
  const { privateKey } = passkey();
  for (let n = 0; n < 40; n++) assert.ok(split(sign("sha256", Buffer.from([n]), privateKey)).s <= N / 2n);
});
test("the contract finds the challenge and the type where the page says", () => {
  const { privateKey } = passkey(), text = '{"type":"webauthn.get","challenge":"AAAA","origin":"https://example.org"}', bytes = (b: Uint8Array) => new Uint8Array(b).buffer;
  const data = wrap({ signature: bytes(sign("sha256", Buffer.from("x"), privateKey)), authenticatorData: bytes(hexToBytes("0x0102")), clientDataJSON: bytes(Buffer.from(text)) }), words = ["bytes32", "bytes32", "uint256", "uint256", "bytes", "string"].map((type) => ({ type }));
  // The contract reads the six fields from the first byte: the place of the first long one is in the fifth word, right after them.
  assert.equal(BigInt(`0x${data.slice(2 + 4 * 64, 2 + 5 * 64)}`), 6n * 32n);
  const [, , challengeIndex, typeIndex, , clientDataJSON] = decodeAbiParameters(words, data) as [string, string, bigint, bigint, string, string];
  assert.ok(text.slice(Number(challengeIndex)).startsWith('"challenge":"'));
  assert.ok(text.slice(Number(typeIndex)).startsWith('"type":"webauthn.get"'));
  assert.equal(clientDataJSON, text);
});

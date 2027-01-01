/**
 * Zama's library writes the first version of its decryption permits, which only an ordinary key can sign. The network
 * already takes the second version, which a contract account can sign through ERC-1271. These six small changes let the
 * second version through. They are made when the site is built or a script starts, never in node_modules, and they stop
 * everything if the library no longer has the expected text. Permits of ordinary accounts take the same path as before.
 */
const CAP = "if (SDK_PROTOCOL_API_MAJOR_VERSION === 0 && SDK_PROTOCOL_API_MINOR_VERSION <= 13) {";
const changes = {
  // The library refuses to read a permit of the second version.
  "kms/SignedDecryptionPermit-p.js": [
    `${CAP}\n        // (a) A V2-format permit.`,
    "if (version === 1) {\n        // (a) A V2-format permit.",
  ],
  // It refuses to send one.
  "kms/decryptValuesFromPairs.js": [CAP, "if (parameters.signedPermit.version === 1) {"],
  // It wants a signature of 65 bytes. This one has 5,293.
  "kms/SignedDecryptionPermitV2-p.js": [
    "assertRecordBytes65HexProperty(permit, 'signature', permitName, options);",
    "if (!/^0x([0-9a-f]{2})+$/i.test(permit.signature)) throw new Error('Invalid permit signature');",
  ],
  // It checks a signature by recovering an ordinary key. A longer one is checked by the account, see postquantum.ts.
  "utils-p/decrypt/verifyKmsUserDecryptEip712V2.js": [
    "    const domain = createKmsEip712Domain({",
    "    if (parameters.signature.length !== 132) return;\n    const domain = createKmsEip712Domain({",
  ],
  // It reads for the one who signs, or for one owner named when it signs itself. The network takes an owner with each value.
  "actions/decrypt/decryptValuesFromPairs.js": [
    "            ownerAddress,\n",
    "            ownerAddress: pair.ownerAddress ? addressToChecksummedAddress(pair.ownerAddress) : ownerAddress,\n",
  ],
  // Its decryption module wants 65 bytes too, and does not use them: Zama says so in this file. What it does check is the
  // signatures of the nodes on their answer, and that the answer is for this key, these values and this reader.
  "modules/decrypt/module/api-p.js": [
    "signature: remove0x(metadata.eip712Signature),",
    "signature: metadata.eip712Signature.length === 132 ? remove0x(metadata.eip712Signature) : '11'.repeat(64) + '1b',",
  ],
};
export const CHANGES = Object.keys(changes).length;

/** The new text of one file of the library, or null if this file does not change. */
export function throughV2(path, code) {
  const change = path.includes("@fhevm/sdk/_esm/") && Object.entries(changes).find(([file]) => path.endsWith(`/${file}`));
  if (!change) return null;
  const [from, to] = change[1];
  if (code.split(from).length !== 2) throw new Error(`Zama's library has changed: check zama-v2.mjs against ${path}`);
  return code.replace(from, () => to);
}

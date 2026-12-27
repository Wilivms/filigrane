import { keccak256, stringToHex, type Hex } from "viem";

/**
 * The secret of a post-quantum test account. It comes from the test phrase itself, never from an ordinary key made with
 * it: whoever breaks the ordinary key of a carrier must learn nothing about the account whose orders it carries.
 */
export const seedOf = (phrase: string, index: number): Hex => keccak256(stringToHex(`${phrase} / filigrane / ml-dsa-65 / ${index}`));

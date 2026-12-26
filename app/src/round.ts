/**
 * The public sums that stand for secret needs. A mint and a wrap are written in clear onchain, so the sum always has to be
 * larger than what the visitor needs, and one of a few round values shared by everybody.
 */
export const CASH_UNIT = 10n ** 6n; // the cash token has 6 decimals
/** Zama's mock dollar refuses to mint more in one call. */
export const MINT_MAX = 1_000_000n * CASH_UNIT;
const CASH_SUMS = [200_000n, 1_000_000n, 10_000_000n, 100_000_000n].map((n) => n * CASH_UNIT);
/** 1,000 BTC, or 100,000 ETH or BNB: more than any test deposit. */
const ASSET_SUM = 10n ** 11n;

export function roundCash(need: bigint): bigint {
  const sum = CASH_SUMS.find((n) => n > need);
  if (!sum) throw new Error("Test dollars stop at $100M. Enter a smaller amount.");
  return sum;
}
export const roundAsset = (need: bigint) => (need < ASSET_SUM ? ASSET_SUM : 10n ** BigInt(String(need).length));

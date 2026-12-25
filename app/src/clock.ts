/**
 * The time of the chain. The clock of a visitor may be wrong, and Zama refuses a permit that starts in the future, even by
 * a second: every amount would then stay private. So the whole page follows the last block, and the permits of the SDK
 * start a little earlier (build.mjs replaces `Date.now()` in the SDK by `chainNow()`).
 */
const own = Date.now.bind(Date);
const MARGIN = 30_000;
const TOLERATED = 5_000; // a block is a few seconds old when it is read: do not make the page jump for that
let ahead = 0;

Date.now = () => own() - ahead;
(globalThis as { chainNow?: () => number }).chainNow = () => Date.now() - MARGIN;

/** Follows the last block. `timestamp` is in seconds. */
export function follow(timestamp: bigint | number) {
  const gap = own() - Number(timestamp) * 1000;
  if (Math.abs(gap - ahead) > TOLERATED) ahead = gap;
}

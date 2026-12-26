/**
 * Votes and rounds of the sale are almost the whole cost of the demo, and nobody sees most of them. So the demo sleeps, and
 * a visit of the site wakes it (app/api/wake.js). Anyone can call that address, a robot too: what the demo spends in a day
 * has a limit, and at the limit it rests until midnight UTC, whoever calls.
 */
export type Mood = "asleep" | "awake" | "resting";

export class Sleep {
  private last = -Infinity;

  constructor(
    /** What the demo spent since midnight UTC, in wei. */
    private readonly spentToday: () => bigint,
    readonly limit: bigint,
    /** The page calls again every three minutes while somebody uses it, so this is how long the demo outlives its visitor. */
    private readonly stays = 6 * 60_000,
  ) {}

  visit() {
    this.last = Date.now();
  }

  get mood(): Mood {
    if (this.spentToday() >= this.limit) return "resting";
    return Date.now() - this.last < this.stays ? "awake" : "asleep";
  }

  get lastVisit() {
    return Number.isFinite(this.last) ? new Date(this.last).toISOString() : null;
  }
}

/** What was paid since midnight UTC. */
export function sinceMidnight(payments: { at: number; wei: bigint }[], now = Date.now()) {
  const midnight = now - (now % 86_400_000);
  return payments.reduce((sum, { at, wei }) => (at >= midnight ? sum + wei : sum), 0n);
}

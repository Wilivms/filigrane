import { parseEther, type Address } from "viem";

/**
 * What may be spent on visitors today. A day of the demo (`reserve`) is never touched. Of the rest, a quarter goes to the
 * vaults of visitors and a quarter to their test gas: what remains is still there tomorrow, and a refill raises both at once.
 */
export function visitorLimits(balance: bigint, reserve: bigint, spentOnVaults: bigint, givenAsGas: bigint) {
  // What was already spent today is added back, or each payment would lower the limit it is compared with.
  const spare = balance + spentOnVaults + givenAsGas - reserve;
  const quarter = spare > 0n ? spare / 4n : 0n;
  const vault = quarter / 10n;
  const least = parseEther("0.001"); // about two full stories
  return { vaults: quarter, gas: quarter, perVault: quarter === 0n ? 0n : vault > least ? vault : least };
}

/**
 * What the server may spend on vaults made by visitors. Without it, one abandoned vault, or many, would use the money that
 * keeps the demo alive. Counters are kept in memory and start again each day (UTC), or when the program restarts.
 */

export class OverBudget extends Error {
  constructor(vault: Address) {
    super(`no budget left today for ${vault}`);
  }
}

export class Budget {
  private day = 0;
  private total = 0n;
  private readonly perVault = new Map<Address, bigint>();

  constructor(
    /** Read at each step, because it follows the balance. */
    private readonly limits: () => { perVault: bigint; vaults: bigint },
    /** Rounds without any bid opened for one sale. Counted onchain, so a restart changes nothing. */
    readonly freeRounds: number,
    /** False when the money left is needed by the demo itself. */
    private readonly enough: () => boolean = () => true,
  ) {}

  private today() {
    const day = Math.floor(Date.now() / 86_400_000);
    if (day === this.day) return;
    this.day = day;
    this.total = 0n;
    this.perVault.clear();
  }

  get spent() {
    this.today();
    return this.total;
  }

  allows(vault: Address) {
    this.today();
    const { perVault, vaults } = this.limits();
    return this.enough() && this.total < vaults && (this.perVault.get(vault) ?? 0n) < perVault;
  }

  charge(vault: Address, wei: bigint) {
    this.today();
    this.total += wei;
    this.perVault.set(vault, (this.perVault.get(vault) ?? 0n) + wei);
  }
}

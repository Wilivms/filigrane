/**
 * What the server may spend on vaults made by visitors. Without it, one abandoned vault, or many, would use the money that
 * keeps the demo alive. Counters are kept in memory and start again each day (UTC), or when the program restarts.
 */
import type { Address } from "viem";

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
    readonly vaultLimit: bigint,
    readonly dayLimit: bigint,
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
    return this.enough() && this.total < this.dayLimit && (this.perVault.get(vault) ?? 0n) < this.vaultLimit;
  }

  charge(vault: Address, wei: bigint) {
    this.today();
    this.total += wei;
    this.perVault.set(vault, (this.perVault.get(vault) ?? 0n) + wei);
  }
}

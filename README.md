# Filigrane

*French for "watermark": hidden in the banknote, yet it proves the note is real.*

**One encrypted collateral vault that rival lenders can share without seeing each other.** Built on BNB Chain with the Zama Protocol.

> **Status: prototype.** The contract runs in local tests only. It is not deployed and not audited.

## The problem

A fund borrows from several lenders. Each holds its own slice of collateral, and none sees the full picture.

- **Lenders get hurt.** Three Arrows Capital owed [$3.5B to 27 companies](https://www.theblock.co/post/158169/three-arrows-capital-3ac-creditors-list-3-5-billion-crypto-affidavits). Archegos cost its banks [about $10B](https://fortune.com/2021/07/29/credit-suisse-report-archegos-loss-bank-massive-culture-problem/).
- **Borrowers get hurt too.** One lender can seize its slice while the fund as a whole is still solvent. In our backtest, a fund with three separate lenders faces a seizure in **21.5%** of 30-day periods. With one shared vault: **9.3%**.

Sharing the data would fix this, but no lender wants to show its book to competitors.

## The solution

All the collateral sits in one vault. The contract does the math on encrypted amounts.

1. **Borrow.** A loan goes through only if first-rank lenders stay covered. Otherwise, no money moves.
2. **Declare outside debt.** An outside lender who registers a new loan gets second rank on the collateral. 20% of that loan stays in the vault as a safety reserve.
3. **Ask for an exception.** The fund offers an encrypted fee to borrow up to about 11% more. Each lender secretly sets its minimum. Only yes or no comes out.
4. **Survive a crash.** The reserve delays a forced sale. If it isn't enough, sealed bids open and the contract pays everyone in a fixed order.

**Example** ([tested](contracts/test/Filigrane.t.sol), `test_exemple_du_readme`): five lenders share a vault and an outside lender adds 50. Prices drop 35%: the reserve holds and nothing is sold. Prices drop 50%: the vault sells, all five first-rank lenders are repaid in full, and the outside lender loses 45 of its 50. No lender ever saw another's loan.

## Would it break if the data were public?

Yes. Lenders would see each other's book, and traders could target the fund's liquidation price.

| | Can see |
|---|---|
| **Lender** | its own loan, and whether the vault is covered |
| **Fund** | its collateral and its own debts |
| **Invited bidder** | the collateral, only at default |
| **Public** | addresses, votes cast (not their content), yes/no results, and totals per rank at default |

## Why FHE, and why onchain

- **FHE:** the contract must add up secrets from rivals who don't trust each other. A ZK proof alone doesn't do that.
- **Onchain:** a loan and its claim are created in the same transaction, and nobody can renegotiate the payout order in a crisis. No agent sees everything.

**Built with Zama:** ERC-7984 confidential tokens, `FHE.select` for all-or-nothing loans, `FHE.mulDiv` for encrypted fees, per-user decryption, and KMS-verified public results.

## What it does not solve

- We can't see debt that a fund hides. We make declaring it worthwhile and assume a hidden minimum.
- A fund can add friendly lenders to help guess who refused an exception. They can never force a yes.
- Asset prices come from an oracle, which must be trusted.

## Run it

```bash
cd contracts
forge soldeer install
forge test --isolate
python3 -I ../research/backtest.py   # reproduces the figures above
```

*Backtest: 7 assets, Chainlink prices on BNB Chain, June 2021 to December 2026, 60% loan-to-value.*

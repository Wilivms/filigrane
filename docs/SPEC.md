# Backend spec

How the vault works, and what must never change. The prototype is in the git history (commit `ac01235`).

## Glossary

| Term | Meaning |
|---|---|
| borrower | the fund. One vault each |
| senior claim | what is owed to a vault lender |
| junior claim | what is owed to an outside lender who registered its loan |
| reserve | 20% of each junior loan, kept in the vault |
| cure cash | cash the borrower adds to cover a shortfall |
| outside position | assets bought with junior loans, held elsewhere. Assumed at least equal to a floor, a setting that is zero in both factories today |
| coverage | haircut value of the collateral, plus cure cash, against senior claims |
| exception | a coverage threshold below 100%, for a time |

## Rules that must stay true

1. A loan or a withdrawal moves money only if senior claims stay covered. Otherwise the encrypted amount moved is zero and nothing reveals it publicly.
2. A claim and its money are created in the same transaction, or neither is.
3. Collateral counts above the declared outside position, with a marginal haircut per asset. Larger positions count for less, with no jumps.
4. Payout order: senior, reserve, junior, borrower. Nobody can change it.
5. No lender can decrypt another lender's data or a total. Check this through the ACL, not by reading the code.
6. Cash is conserved: vault cash equals reserve + cure cash + bids not settled yet.
7. No state can block forever.

`Model.t.sol` compares random sequences of operations with a plaintext model of these rules. `Privacy.t.sol` checks rule 5 on the ACL.

## Contracts

| Contract | Role |
|---|---|
| `FiligraneFactory` | creates one vault per borrower, all with the same public settings. No owner |
| `FiligraneVault` | one address and one ABI: storage, access rules, views |
| `lib/Setup` | first values of a vault |
| `lib/Treasury` | collateral and cure cash |
| `lib/Loans` | lenders, terms, loans, repayments, closing |
| `lib/Consent` | exceptions |
| `lib/Defaults` | shortfalls, missed due dates, verdicts |
| `lib/Sale` | bids, payout |
| `lib/Resale` | sale of a junior position between lenders |
| `lib/Risk`, `lib/Book` | internal: prices and coverage, reading rights and outcomes |
| `testnet/TestAsset`, `testnet/ShockFeed` | testnet only |

The libraries are linked, not upgradeable. They exist because one contract would be over the size limit.

## Decisions

- **Outcome.** An encrypted refusal never reverts. It records an outcome that only the two sides can decrypt: done, refused by coverage, or amount not available.
- **Terms.** The borrower proposes public dates and an encrypted interest. They cannot be edited, and allow one attempt.
- **Interest.** Encrypted, for the whole term, at most 20%. It is owed and counted in coverage from the first day, so coverage does not get worse with time. No refund for an early repayment. An outside lender earns interest on the 80% that the borrower receives.
- **Due date.** Public, at most one year. One per position.
- **Repayment.** Passes if the *remaining* senior claims are covered, reserve not counted. A borrower in a shortfall can therefore repay a loan that brings the vault back to coverage.
- **Exception.** 1 to 10 points, with a public end date. All senior lenders with a live loan must agree, and there must be 4 of them. The fee is at most 1% of each claim per point.
- **Default.** Two public proofs, separated by a grace period. The first one starts the clock, the second one opens the sale. The cause is a shortfall (reserve included) or a missed due date. The borrower can also ask for the second proof, to clear an alarm it has cured.
- **Missed due date.** Once it is proven, nobody can withdraw, lend, ask for an exception, or trade the late position until it is cleared.
- **Sale.** Sealed bids for all the collateral. 16 seats, shared equally between all lenders and renewed each round. Minimum of 80, 60, 40, then 20% of market value.
- **Stopped feed.** For new risk, that asset counts for zero. No shortfall is declared on an old price. Repayments and the sale use the last valid price, and the minimum bid can go below 20%.
- **Haircuts.** The first tier of each asset is what it was still worth at its worst within 48 hours, 99.9% of the time, since June 2021 (`research/backtest.py`), rounded down to 5 points. The next tiers are a judgement on market depth.

## Limits

| | Limit | Measured |
|---|---|---|
| HCU per transaction | 20,000,000 | 14,697,448 (`register`) |
| HCU depth | 5,000,000 | 4,355,032 (`register`) |
| Contract size | 24,576 bytes | 20,502 (`FiligraneFactory`) |

HCU are measured on every call of every test, and once with 8 lenders per rank and 16 bids (`test_limits_with_full_ranks_and_sixteen_bids`).

Amounts are `euint64`, values `euint128`. One loan is at most 1e14 cash units, one asset at most 2^62 units, one vault at most 4,096 loans.

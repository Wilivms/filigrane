# Security

Unaudited prototype. Do not use with real money.

## Attacks already found and closed

Each one has a test in `contracts/test/`. Do not reopen them while refactoring.

| Attack | Defence |
|---|---|
| Fund creates fake lenders and wins a majority vote | Unanimous secret consent of every lender with a live loan |
| Fund empties lenders, then probes the last one's minimum | At least 4 non-zero loans, 30 days between requests |
| Seller raises the price, or the claim is repaid, just before a resale | Buyer passes an encrypted maximum price and minimum claim |
| Fund repays one friendly lender during a shortfall | Repayments move nothing while the vault is short; the fund adds cash for everyone instead |
| Default clock started in advance by anyone | Clock starts only on a KMS-proven shortfall, and expires after 3 days |
| Single bidder takes everything for 1 | Minimum bid of 80, 60, 40, then 20% of market value |
| Fake bidders fill every seat | Two invitations per lender |
| Sale without buyers blocks the vault | The round restarts |
| Money of a pending registration stuck after a default | `reprendre` returns it |
| Lender measures the fund's headroom by repeated attempts | One loan attempt per fund authorisation |
| Repaid outside loans still reduce capacity | `effacer` removes the position |

## Known limits

- Fake lenders holding 1 unit still weaken the anonymity of a refusal.
- Rank totals and the best bid become public at default. With one lender in a rank, its total is its loan.
- Every first-rank lender can invite itself as a bidder and then read the collateral, at default only.
- Prices are set by the deployer in this prototype.
- An approved exception never expires.

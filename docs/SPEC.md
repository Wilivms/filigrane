# Backend spec

The prototype in `contracts/src/Filigrane.sol` proves the mechanism. The goal is to turn it into a product that works end to end on BNB Smart Chain testnet (chain 97).

## Glossary (the prototype is in French, the product must be in English)

| Prototype | Product | Meaning |
|---|---|---|
| fonds | borrower | the fund |
| droit[1] | senior claim | vault lenders |
| droit[2] | junior claim | registered outside lenders |
| droit[3], K | reserve | 20% of each junior loan, kept in the vault |
| Kf, renflouer | cure cash | cash the borrower adds to cover a shortfall |
| ext, plancher | outside position, floor | assets held elsewhere; assumed at least equal to the floor |
| inscrire, preparer, activer | register, prepare, activate | outside loan, split to respect the HCU depth limit |
| demander, voter, clore, appliquer, crediter | exception flow | secret consent, then encrypted fee credited to each lender |
| controler, signaler, alerter, constater, trancher | default flow | private check, proven shortfall, 1-day grace, second proof, sale |
| inviter, offrir, depouiller, partager, toucher | sale flow | sealed bids, tally, payout by rank |

## Rules that must stay true

1. A loan or a withdrawal moves money only if senior claims stay covered. Otherwise the encrypted amount moved is zero and nothing reveals it publicly.
2. A claim and its money are created in the same transaction, or neither is.
3. Collateral counts above the declared outside position, with a marginal haircut (80 / 50 / 20% in the prototype). Larger positions count for less, with no jumps.
4. Payout order: senior, reserve, junior, borrower. Nobody can change it.
5. No lender can decrypt another lender's data or a total. Check this through the ACL, not by reading the code.
6. Cash is conserved: vault cash equals reserve + cure cash + pending registrations + bids.
7. No state can block forever.

## Missing from the prototype

- **Interest and maturity.** Each loan needs a rate and a due date. Accrued interest must count in the coverage test, and a missed maturity must lead to the default flow. `FHE.mulDiv` accepts two encrypted values, so the rate can be encrypted.
- **Real prices.** Chainlink feeds on BSC testnet, with staleness and decimals checks, and a defined behaviour when a feed stops.
- **One vault per borrower**, through a factory.
- **Test assets.** Prefer Zama's official confidential test tokens on chain 97. Take addresses from Zama's documentation and check them onchain.
- **Cranks.** A script that performs the permissionless steps and the public decryptions, so that a user never has to understand them.
- **Demo timing.** Delays must be constructor parameters: short on testnet, realistic by default, and always shown in the interface.
- **Haircuts per asset.** One haircut for all assets hurts Bitcoin lenders in our simulations (seizures go from 5.1% to 7.5%).

## Limits to respect

- 20M HCU per transaction and 5M depth. The prototype peaks at 12.5M and 4.2M, up to 8 lenders per rank and 16 bids.
- 24,576 bytes per contract. The prototype is at 23,537 with `optimizer_runs = 1`, so new features require splitting it.
- Amounts are `euint64`. The prototype caps each asset at 1e12 units and prices at 1e4.

## What the front needs

The front is built separately. It needs from this repo, kept up to date:

- `deployments/97.json`: addresses, deployment block, delays, transaction hashes.
- exported ABIs.
- `docs/FRONT.md`: for each role and each state, the possible actions, the call order, which handles can be decrypted by whom, the events, and the errors. State clearly how a user learns that a loan was refused, since the transaction succeeds but moves zero.

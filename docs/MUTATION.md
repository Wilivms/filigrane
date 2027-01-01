# Do the tests see a mistake?

A test that passes says little if it would also pass on a broken contract. So we break the contracts on purpose: one small change at a time, then all the tests. `>=` becomes `>`, a `require` disappears, an encrypted minimum becomes a maximum, a right to read is not given.

[`research/mutation.py`](../research/mutation.py) does it, in a copy of the contracts:

```bash
python3 -I research/mutation.py run 4
```

Result on 1 January 2027: 1,372 changes. 4 do not compile. Of the other 1,368, the tests see **1,345**. The 23 others change nothing that anyone could observe, and are explained below.

| Contract | Seen |
|---|---|
| [FiligraneFactory](../contracts/src/FiligraneFactory.sol) | 10 of 10 |
| [FiligraneVault](../contracts/src/FiligraneVault.sol) | 47 of 47 |
| [Book](../contracts/src/lib/Book.sol) | 37 of 37 |
| [Consent](../contracts/src/lib/Consent.sol) | 109 of 109 |
| [Declarations](../contracts/src/lib/Declarations.sol) | 39 of 39 |
| [Defaults](../contracts/src/lib/Defaults.sol) | 93 of 94 |
| [Loans](../contracts/src/lib/Loans.sol) | 174 of 175 |
| [Lots](../contracts/src/lib/Lots.sol) | 30 of 32 |
| [Masks](../contracts/src/lib/Masks.sol) | 32 of 33 |
| [Resale](../contracts/src/lib/Resale.sol) | 56 of 56 |
| [Risk](../contracts/src/lib/Risk.sol) | 108 of 113 |
| [Sale](../contracts/src/lib/Sale.sol) | 193 of 197 |
| [Setup](../contracts/src/lib/Setup.sol) | 35 of 36 |
| [Tenders](../contracts/src/lib/Tenders.sol) | 168 of 170 |
| [Treasury](../contracts/src/lib/Treasury.sol) | 24 of 24 |
| [MLDSA65](../contracts/src/account/MLDSA65.sol) | 9 of 10 |
| [SLHDSA128s](../contracts/src/account/SLHDSA128s.sol) | 8 of 8 |
| [Verifier](../contracts/src/account/Verifier.sol) | 5 of 5 |
| [PostQuantumAccount](../contracts/src/account/PostQuantumAccount.sol) | 53 of 55 |
| [PostQuantumAccountFactory](../contracts/src/account/PostQuantumAccountFactory.sol) | 17 of 17 |
| [SignedAccount](../contracts/src/account/SignedAccount.sol) | 95 of 98 |
| [SignedAccountFactory](../contracts/src/account/SignedAccountFactory.sol) | 3 of 3 |

## What it found

No broken rule in the contracts. But rules that no test checked, so that a later mistake would have gone unseen. Each one has its test now. The most serious:

| Without this line of the contract | Test |
|---|---|
| a true "yes" to an exception could be brought again: fees paid twice, or an exception without end | `test_the_answer_of_a_vote_is_used_once` |
| anyone could bring their own answer to a partial sale | `test_nobody_changes_the_result_of_a_partial_sale` |
| the refund of a cancelled bid would be paid twice, with the money of another bidder | `test_a_cancelled_bid_is_refunded_once_and_says_so` |
| the limit on collateral, which keeps sums under 64 bits, would grow with each deposit | `test_the_most_collateral_to_the_unit` |
| a seat that was closed could still be traded | `test_nobody_trades_a_seat_that_was_closed` |

The second run, on the contracts changed on 1 January 2027, started with 14 changes unseen in them. Eleven of these touched old rules that only a random life could see, when it was lucky: the last second of an old answer, a loan of a year exactly, the largest loan, the asset of an outside loan, a seat closed during a vote, the proof of a closed seat brought again. Each has a fixed test now, which fails on the broken contract.

It also found a right to read that the vault gave itself and never used, on the result of a vote. It is gone.

## The 23 that nobody can observe

| Where | Change | Why it is the same |
|---|---|---|
| Defaults 69 | looks at one more old answer | the list turns in a circle: the fifth is the first again |
| Loans 327 | looks one place after the end of the list of lenders | the lender is always found before |
| Masks 30 | the masks of a lender who left are not erased | its place is freed, nobody can read them through the vault any more, and a return draws new ones |
| Lots 65, 66 and Setup 31 | an encrypted zero is not written | the library of Zama reads a missing value as zero |
| Risk 82 | a price of zero passes the first check | the next line refuses it |
| Risk 115 | shifts by zero | same number |
| Risk 161 | adds an asset whose price is zero | adds zero |
| Risk 171, twice | adds the points of an exception when there is none, or for late claims when there is none | adds zero |
| Sale 35 | one more halving after the sixteenth | the minimum is already zero |
| Sale 44 | uses the next line for the fourth round | both give 20% |
| Sale 142 | a best bid of zero passes the first check | it must also cover the late claim, proven above zero |
| Sale 228 | `<=` in a minimum | same number |
| Tenders 122 | `<=` between two dates | the equal case is accepted just before |
| Tenders 159 | serves the places after the fourth when there are four offers | there is none |
| MLDSA65 16 | only refuses if both lengths are wrong | the verifier of BSC testnet refuses a true signature or key that is one byte longer or shorter: asked on 1 January 2027 |
| PostQuantumAccount 62, SignedAccount 85 | a margin of 40,001 gas instead of 40,000 | a margin |
| PostQuantumAccount 108, SignedAccount 123 | one more unit of gas is asked | one unit of a margin |
| SignedAccount 232 | an empty signature goes one step further | the verifier refuses it |

## Limits

- It only makes simple changes, one at a time. A mistake in the idea itself, or two that hide each other, needs a reader.
- To be fast, the copy is compiled with almost no optimisation. The normal tests run on the code that is deployed.
- One change makes a partial sale start again without end: there, the tests see it because they never finish.
- This is a check of our tests. It is not an audit.

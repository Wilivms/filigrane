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
| late claim | a claim past its due date and not paid |
| partial sale | the sale of 1/8, 1/4 or 1/2 of every asset, to pay one late claim |
| declaration | what a lender says it lent to the fund outside the vault, encrypted |
| tender | the fund asks for a sum and a highest rate in secret, lenders answer in secret, the lowest rates are served first |

## Rules that must stay true

1. A loan or a withdrawal moves money only if senior claims stay covered. Otherwise the encrypted amount moved is zero and nothing reveals it publicly.
2. A claim and its money are created in the same transaction, or neither is.
3. Collateral counts above the declared outside position, with a marginal haircut per asset. Larger positions count for less, with no jumps.
4. Payout order: senior, reserve, junior, borrower. Nobody can change it.
5. No lender can decrypt another lender's data or a total. Check this through the ACL, not by reading the code.
6. Cash is conserved: vault cash equals reserve + cure cash + bids not settled yet + tender money not lent and not given back.
7. No state can block forever.
8. A late junior claim counts in coverage at 100%, whatever the exception, until it is paid.

`Model.t.sol` compares random sequences of operations, partial sales, declarations and tenders included, with a plaintext model of these rules. `Privacy.t.sol` checks rule 5 on the ACL.

## Contracts

| Contract | Role |
|---|---|
| `FiligraneFactory` | creates one vault per borrower, all with the same public settings, at an address that follows from the borrower. No owner |
| `FiligraneVault` | one address and one ABI: storage, access rules, views |
| `lib/Setup` | first values of a vault |
| `lib/Treasury` | collateral and cure cash |
| `lib/Loans` | lenders, terms, loans, repayments, closing |
| `lib/Consent` | exceptions |
| `lib/Defaults` | coverage checks, missed due dates, verdicts |
| `lib/Sale` | bids, payout of a full and of a partial sale |
| `lib/Lots` | size of a partial sale |
| `lib/Declarations` | declared outside debt |
| `lib/Tenders` | blind tender: offers, count, refunds |
| `lib/Resale` | sale of a junior position between lenders |
| `lib/Risk`, `lib/Book` | internal: prices and coverage, reading rights and outcomes |
| `account/PostQuantumAccount`, `account/SignedAccount` | optional accounts, each with its factory. The vaults do not know about them |
| `testnet/TestAsset`, `testnet/ShockFeed` | testnet only |

The libraries are linked, not upgradeable. They exist because one contract would be over the size limit.

## Decisions

- **Outcome.** An encrypted refusal never reverts. It records an outcome that only the two sides can decrypt: done, refused by coverage, or amount not available.
- **Terms.** The borrower proposes public dates and an encrypted interest. They cannot be edited, and allow one attempt.
- **Interest.** Encrypted, for the whole term, at most 20%. It is owed and counted in coverage from the first day, so coverage does not get worse with time. No refund for an early repayment. An outside lender earns interest on the 80% that the borrower receives.
- **Due date.** Public, at most one year. One per position.
- **Repayment.** Passes if the *remaining* senior claims are covered, reserve not counted. A borrower in a shortfall can therefore repay a loan that brings the vault back to coverage.
- **Exception.** 1 to 10 points, with a public end date. All senior lenders with a live loan must agree, and there must be 4 of them. The fee is at most 1% of each claim per point.
- **Shortfall.** Nothing is public before the grace period ends. Anyone can call `checkCoverage`, and the demo server does it every hour for the vault that everyone reads. Only the borrower and the senior lenders can read the answer. The contract keeps up to four answers, taken at least a third of a grace period apart, and a later check that finds the vault covered voids the older ones. After the grace period, a senior lender asks for one public bit: short at the kept check, at every check since, and now. An answer dies after `grace + alarmWindow`.
- **Published answer.** Each half hour at most, or a third of the grace period if that is shorter, a check also publishes its answer under the masks of its readers, in one public number (`publishedAnswer`). A reader decrypts its two masks of 256 bits once, then reads each answer without asking for anything in its name. A new lender gets new masks and reads no earlier answer. Who leaves reads no later one. Nobody else has anything to change.
- **Missed due date.** No report: the grace period starts at the due date. Then the lender asks for the public answer with `confirmOverdue`. `overdueFrom` gives the exact date. After a partial sale, the fund gets back the time the vault was frozen (one grace period at most), and each lender with an older due date goes first, for a quarter of a grace period.
- **Verdict.** Two public bits: default or not, partial or not. Each lender can ask again only after one grace period when the answer was no.
- **Partial sale.** For a missed payment only. The contract takes the smallest lot whose value, at 80% of the market, pays the claim. If the other claims would not stay covered without that lot, everything is sold. When the bids are counted, one public bit says whether the lot is sold: the best bid must pay the whole claim, and the others must still be covered. Then the late lender is paid, what remains becomes cash of the fund inside the vault, and the vault goes on. After two rounds without a result, everything is sold.
- **Full sale.** Sealed bids for all the collateral. 16 seats, shared equally between all lenders and renewed each round. Minimum of 80, 60, 40, then 20% of market value.
- **Seats in a partial sale.** The fund can invite too, so a late lender cannot starve the partial sale to get the full one.
- **Declared outside debt.** Chosen by the fund when it creates the vault. A lender declares an amount and a maximum total debt. Its next loan passes only if senior claims stay covered and the total (claims of the vault, declarations, new loan with its interest) is at most that maximum. A maximum counts only with a live declaration, and until the end of a tender that started with it. Declarations expire, and leave with the lender. The fund reads the amount, nobody reads the maximum. No path leads from a declaration to an alarm or a sale.
- **Late junior claims.** They count in coverage for every loan, withdrawal and exception. A vote in progress becomes a no if a junior claim gets late before its result.
- **Tender.** One at a time, first rank only, one offer per lender, with an encrypted least amount. Lowest rate first, then first come; an offer that would get less than its least amount is passed over. Each lender earns the rate it asked. The whole sum at the highest rate must be covered, or nobody lends, and nobody is told why, the fund included. The claims, the debt and the money move in the last transaction of the count. Anyone can count, from the closing time or the last possible offer until one proof window after the closing time; after that, only refunds. Choices and attacks: [DESIGN.md](DESIGN.md#5-blind-tender).
- **Reserve.** `releaseReserve` gives the reserve of a repaid outside loan back. Its outcome only says if something moved. The lender and the fund can ask at any time, a stranger once per proof window.
- **Closing.** `requestClose` can be sent again two proof windows later. A position cannot be sold while it is being closed.
- **Stopped feed.** For new risk, that asset counts for zero. No shortfall is declared on an old price, and no missed payment while a feed stopped less than one alarm window ago. After that, or if a full sale is already open, the last valid price is used, and the minimum bid can go below 20%.
- **Haircuts.** The first tier of each asset is what it was still worth at its worst within 48 hours, 99.9% of the time, since June 2021 (`research/backtest.py`), rounded down to 5 points. The next tiers are a judgement on market depth.

## Post-quantum accounts

Optional. The vaults do not know about them: such an account is an address like another, for the fund, a lender or a bidder.

- **One key.** The account stores the hash of one ML-DSA-65 public key. The key and the signature come with each order and are checked at `0x71`. The caller chooses neither the key nor the verifier.
- **An order** is signed for one chain, one account, a number, a deadline, a target, a value, an amount of gas and the data. A call that fails undoes everything, so the number is not used.
- **Creation.** The address follows from the key. The account is created by its first order, so a chain that cannot check a real signature cannot create one.
- **Reading.** The account answers `isValidSignature` (ERC-1271), only for Zama's decryption requests, signed as a type of their own. The site signs one permission per contract, valid for a day, kept in memory.
- **No ERC-4337.** It would add a shared contract, a bundler and its own fees. Here any address can already bring an order and pay for it, and the test gas of the site pays that address. There is nothing left for it to do.
- **Recovery, if the owner chose it.** An SLH-DSA key, checked at `0x72`, can ask that a new key take the account after seven days. Any order of the present key cancels the request. Choices: [DESIGN.md](DESIGN.md#8-recovery-of-a-post-quantum-account).
- **No delegation to a temporary key.** Zama's `delegateUserDecryption` was the other way to read. It would put an ordinary key between the account and its amounts, and it was not needed: the network accepts the signature of the account.

What it protects and what it does not: [SECURITY.md](../SECURITY.md#post-quantum-accounts).

## Accounts that sign without sending

Optional too. `SignedAccount` obeys up to eight keys, each a wallet address or a passkey. The wallet signs an EIP-712 order and any address brings it, so the page can carry it through Nym. The passkey is checked at `0x100`.

- **Keys** are added and removed by an order of the account, never the last one. A new key signs that it joins.
- **Guard.** An ordinary key with an end date, one vault and up to three functions: `confirmShortfall`, `confirmOverdue`, `collect`. It cannot lend, transfer, give a right or change the account, and it goes with one order.
- **Reading.** `isValidSignature` answers for Zama's decryption requests only.

Choices and attacks: [DESIGN.md](DESIGN.md#6-accounts-that-sign-without-sending).

## Limits

| | Limit | Measured |
|---|---|---|
| HCU per transaction | 20,000,000 | 17,453,418 (`tallyBids`, partial sale) |
| HCU depth | 5,000,000 | 4,195,032 (`register`) |
| Gas per transaction ([BEP-652](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-652.md)) | 16,777,216 | 6,588,643 (`countTender`, 8 offers) |
| Contract size | 24,576 bytes | 23,631 (`Creation`, which creates the vaults) |

HCU and gas are measured on every call of every test, and three times with every seat taken. The worst case has 8 lenders per rank, an exception in force, 7 late junior claims, 16 declarations and every bid of a partial sale (`test_limits_with_late_claims_declarations_and_a_partial_sale`). The tender has its own, with 8 offers and with 4 (`test_limits_of_a_tender_with_every_seat_taken`, `test_limits_of_a_tender_counted_in_two_calls`).

| Call, in the worst case | HCU | Depth | Gas |
|---|---|---|---|
| `tallyBids`, partial sale | 17,453,418 | 2,442,032 | 4,328,979 |
| `register` | 16,243,448 | 4,195,032 | 3,337,081 |
| `countTender`, 4 offers: interest and decision | 15,808,152 | 2,172,032 | 4,657,370 |
| `creditFees` | 12,940,000 | 3,559,000 | 780,175 |
| `confirmOverdue` | 12,612,352 | 3,317,032 | 1,477,492 |
| `countTender`, 8 offers: decision | 12,259,664 | 2,172,032 | 6,588,643 |
| `countTender`, 8 offers: interest | 12,085,256 | 1,612,032 | 1,345,668 |
| `countTender`, 8 offers: order | 10,319,408 | 720,032 | 4,134,997 |
| `releaseReserve` | 9,987,384 | 2,197,032 | 1,942,454 |
| `lend` | 9,629,384 | 3,785,032 | 2,085,207 |
| `countTender`, 8 offers: four places | 9,392,160 | 2,847,000 | 3,733,547 |
| `countTender`, 8 offers: the other four | 9,392,160 | 2,847,000 | 3,621,785 |
| `withdraw` | 9,334,384 | 3,001,032 | 1,905,947 |
| `countTender`, 4 offers: order and places | 9,178,608 | 3,287,000 | 3,531,775 |
| `settlePartialSale` | 8,191,032 | 1,140,000 | 2,042,652 |
| `withdrawCash` | 7,122,352 | 2,541,032 | 1,635,097 |
| `tallyBids`, full sale | 6,470,096 | 1,776,030 | 3,265,732 |
| `repay` | 6,043,320 | 2,175,032 | 1,606,132 |
| `bid` | 5,079,288 | 2,612,032 | 1,368,715 |
| `confirmShortfall` | 4,754,194 | 1,870,034 | 840,064 |
| `checkCoverage`, when the nine masks change | 5,800,226 | 1,992,032 | 2,310,624 |
| `checkCoverage` | 5,530,226 | 1,992,032 | 1,570,967 |
| `refundTender` | 4,688,256 | 1,888,000 | 3,007,788 |
| `deposit` | 3,501,256 | 1,713,032 | 1,377,939 |
| `settleBid` | 2,564,256 | 424,032 | 1,700,489 |
| `buyPosition` | 2,521,192 | 963,000 | 1,844,058 |
| `collect` | 2,507,032 | 2,290,000 | 479,101 |
| `openTender` | 1,773,032 | 1,623,000 | 730,319 |
| `offerLoan` | 1,140,224 | 611,000 | 1,392,310 |
| `addCash` | 978,160 | 437,000 | 1,040,451 |
| `tallyVote` | 832,172 | 250,934 | 717,715 |
| `resolveVerdict` | 636,000 | 144,000 | 886,714 |
| `declareDebt` | 474,000 | 324,000 | 656,377 |
| `requestClose` | 407,000 | 407,000 | 200,155 |

Amounts are `euint64`, values `euint128`. One loan is at most 1e14 cash units, one asset at most 2^62 units, one vault at most 4,096 loans.

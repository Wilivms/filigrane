# Front guide

Everything a front needs, without reading Solidity.

| File | Content |
|---|---|
| `deployments/97.json` | addresses, deployment block, delays, collateral settings, transaction hashes |
| `deployments/abi/*.json` | `FiligraneFactory`, `FiligraneVault`, `TestAsset`, `ShockFeed`, `ERC7984ERC20Wrapper` (cUSDC) |
| `deployments/story-97.json` | a full life of a vault: every step with its transaction |
| `scripts/src/chain.ts` | working code to encrypt, send, read events and decrypt, with `viem` and `@zama-fhe/sdk` |

There are two factories on the same tokens. **`demo`** has delays of a few minutes, and prices that are the real Chainlink prices times a public shock (`ShockFeed.shockBps`, 10000 = no shock). **`standard`** has realistic delays and raw Chainlink prices. Always show the delays, read from `delays()`, and the shock when it is not 10000.

## 1. The three roles

| | Sees | Does |
|---|---|---|
| **Public** | addresses, dates, ciphertexts, yes/no results, rank totals and proceeds once a sale is tallied | nothing, or the public steps of section 7 |
| **Lender** | its own claim, reserve and terms, the outcome of its own operations, whether senior claims are covered, the fee of an exception (senior) | lends, votes (senior), resells (junior), reports a problem, invites bidders, collects |
| **Fund** (the borrower) | its collateral, all its debts, the totals, every term and every loan outcome | deposits, withdraws, proposes terms, repays, adds cash, asks for an exception |

A fourth role exists only during a sale: an **invited bidder** sees the collateral and its own bid.

How to know the role of a connected address:

- fund: `factory.vaultOf(address)` is not zero (one vault per address), or `vault.borrower()` equals it;
- lender: it is in `vault.lenders(0)` (senior) or `vault.lenders(2)` (junior). It can be in both;
- bidder: `vault.isInvited(address)` is true. This is for the current round only.

List the vaults with `factory.vaults()`.

## 2. Values

**Enums**

| | |
|---|---|
| `Rank` | 0 Senior, 1 Reserve, 2 Junior. This is also the payout order |
| `State` | 0 Open, 1 Confirming, 2 ForSale, 3 Tallied, 4 Settled |
| `Kind` | 0 Deposit, 1 Withdraw, 2 Lend, 3 Register, 4 Repay, 5 Release, 6 AddCash, 7 WithdrawCash, 8 Buy, 9 Bid |
| `VotePhase` | 0 None, 1 Voting, 2 Tallying, 3 Crediting |

**Units.** Cash is in cUSDC units (6 decimals). Collateral is in the units of each token (`decimals()`). `priceOf(i)` returns cash units per collateral unit times 1e9, so `value = amount * price / 1e9`. Interest and fees are in basis points. All dates are Unix seconds. Compare them with the block time, not with the clock of the browser.

**Encrypt an input.** Amounts are `euint64`. An encrypted input only works for the address that made it and for the contract it was made for.

```ts
const { encryptedValues, inputProof } = await sdk.encrypt({
  values: [{ value: amount, type: "euint64" }],
  contractAddress: vault,
  userAddress: account,
});
await wallet.writeContract({ address: vault, abi, functionName: "lend", args: [termsId, encryptedValues[0], inputProof] });
```

**Decrypt a private value.** The wallet signs a permit once per contract, then the reads are free. The request fails if the address has no right on the handle. Use the vault as `contractAddress` for vault values, and the token for `confidentialBalanceOf`.

```ts
const clear = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: vault }]);
```

**Decrypt a public result**, with the proof the contract asks for:

```ts
const { clearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle]);
```

A new handle can take a few seconds before it can be decrypted: try again, do not show an error at once. A handle equal to zero means that there is no value.

## 3. Show the ciphertext of every amount

Every amount is a `bytes32` handle that anyone can read, and nobody can decrypt without the right. Show the handle itself, for example `0x7a1f…0500`, next to a lock. After a decryption, show the amount in the same place.

| Amount | Where | Who can decrypt it |
|---|---|---|
| Collateral, by asset | `books().collateral[i]` | fund, and bidders invited to the sale |
| Declared outside position, by asset | `books().outside[i]` | fund |
| Total owed, by rank | `books().debt[rank]` | fund. Everyone once the sale is tallied |
| Cash added by the fund | `books().cure` | fund |
| Claim of a lender | `position(rank, lender).claim` | that lender, fund, and the buyer it was offered to |
| Its share of the reserve | `position(2, lender).reserve` | same |
| Its outside position | `position(2, lender).outside` | nobody |
| Interest of an offer of loan | `terms(id).interestBps` | that lender, fund |
| Amount moved by an operation | `operation(id).amount` | actor and counterparty |
| Outcome of an operation | `operation(id).outcome` | actor and counterparty |
| Coverage yes/no | `coverage()` | fund and the lenders at the time of the check |
| Fee of an exception | `exception().feeBps` | fund and senior lenders |
| Secret minimum of a voter | not stored | nobody, ever |
| Resale price | `offerOf(seller).price` | seller, buyer |
| Bid | `bidOf(round, bidder).amount` | that bidder |
| Has this bid won? | `bidOf(round, bidder).won` | that bidder |
| Proceeds of a sale | `sale().proceeds` | everyone once tallied |
| Balance of a token | `token.confidentialBalanceOf(owner)` | owner |

An event that carries an amount carries the same handle. A value that is still zero since the creation of the vault can share its handle with other zeros: it is public anyway that nothing happened there.

## 4. Was it refused? The transaction does not say

**A refused loan or withdrawal succeeds onchain and moves zero.** If it reverted, everyone would learn something about the vault. The receipt is therefore never enough. After each encrypted operation:

1. Read the event `OperationRecorded(id, kind, actor, counterparty, asset, amount, outcome)` in the receipt.
2. Decrypt `outcome` and `amount` with the connected wallet, on the vault address.
3. Show the result:

| `outcome` | Meaning | Text to show |
|---|---|---|
| 1 | Done. `amount` is what moved | "Done" |
| 2 | Refused by the coverage rule. Nothing moved | "Refused: senior lenders would not stay covered" |
| 3 | Refused: the amount was not available. Nothing moved | "Refused: the amount is not available" |

`asset` gives the unit of `amount`. For `Deposit` and `Withdraw`, it is the collateral asset (0, 1 or 2) and `amount` is in units of that token. For every other kind it is 255 and `amount` is in cUSDC. `asset` is public, and it was already: the call and the transfer of the token both show it.

Until step 2 is over, show "Checking the private result", never "Success".

The same codes read differently for four kinds:

- `Buy`, 2: the price or the claim did not respect the limits set by the buyer.
- `Bid`, 2: below the minimum bid.
- `Repay`: an amount above the claim is cut to the claim, and the outcome is still 1. `amount` is what was paid.
- `Release`, 3: the outside loan is not repaid yet.

For `Lend` and `Register`, 3 means: not enough cUSDC, or more than the limit of one loan (100 million).

**Who can learn that an operation was refused**

| Operation | Actor | Counterparty | Anyone else |
|---|---|---|---|
| Deposit, Withdraw, AddCash, WithdrawCash | fund | nobody | no |
| Lend, Register | lender | fund | no |
| Repay | fund | lender | no |
| Release | outside lender | fund | no |
| Buy | buyer | seller | no |
| Bid | bidder | nobody | no |

The public sees that an operation was tried, by whom, when, and two ciphertexts. The events are the same in both cases. The rights are set in the Zama access control contract (ACL), so a front cannot get around them. Two public facts can still tell something:

- `requestClose` publishes whether a position is empty. Closing a position just after its first loan tells everyone that the loan was refused. Warn the user.
- A refused loan uses up its terms, and fixes the due date of the position until it is closed. To try again, the fund proposes new terms with the same due date (and the same asset for a junior loan).

To load past results, read `operationsCount()` and `operation(id)`, keep the operations where the user is `actor` or `counterparty`, and decrypt them together.

## 5. Actions by state

Before moving a token, each user allows the vault once: `token.setOperator(vault, until)`, on cUSDC to lend, repay, buy or bid, and on each collateral token to deposit. Without it the transaction reverts. Check it with `token.isOperator(user, vault)`.

### Open

**Fund**

| Action | Call | Notes |
|---|---|---|
| Create the vault | `factory.createVault()` | once |
| Deposit | `deposit(assetId, amount, proof)` | |
| Withdraw | `withdraw(assetId, amount, proof)` | all or nothing. Reverts with `AlarmActive` while a missed due date is proven |
| Propose a loan | `proposeTerms(rank, lender, assetId, due, interestBps, proof)` | adds the lender if needed. `assetId` is the asset the outside loan finances, 0 for a senior loan. One attempt per proposal |
| Cancel it | `cancelTerms(termsId)` | |
| Repay | `repay(rank, lender, amount, proof)` | to repay everything, send a very large amount. Refused if the other senior claims would not be covered |
| Add or take back cash | `addCash`, `withdrawCash` | counts as coverage for everyone |
| Ask for an exception | `requestException(points, until, feeBps, proof)` | 1 to 10 points. The fee is cut to 1% per point. 4 senior lenders or more |
| Let someone buy a position | `admitLender(2, buyer)` | |
| Clear an alarm it has cured | `confirmShortfall()` or `confirmOverdue(rank, lender)` | after the grace period |

**Lender**

| Action | Call | Notes |
|---|---|---|
| Read an offer | event `TermsProposed`, or `terms(0)` to `terms(termsCount() - 1)`, then decrypt `terms(id).interestBps` | the due date is public |
| Lend, senior | `lend(termsId, amount, proof)` | the money goes straight to the fund |
| Lend, junior | `register(termsId, amount, proof)` | 80% goes to the fund, 20% stays as the reserve |
| Vote | `voteOnException(minimumBps, proof)` | once per round, see `hasVoted(exception().round, lender)`. The vote is a minimum fee. Nobody ever sees it. To refuse, send a very large number |
| Private check | `checkCoverage()`, then decrypt `coverage()` | |
| Report a shortfall, senior | `reportShortfall()` | the answer becomes public |
| Report a missed due date | `reportOverdue(rank)` | after `due` |
| Open the sale | `confirmShortfall()` or `confirmOverdue(rank, itself)` | after the grace period |
| Resell, junior | `offerPosition(buyer, price, proof)`, `cancelOffer()` | the buyer can then read the claim and the reserve. Lending again deletes the offer |
| Buy, junior | `buyPosition(seller, maxPrice, minClaim, proof)` | encrypt both values in the same input, in this order |
| Take back the reserve | `releaseReserve(lender)` | once the loan is repaid. Anyone can send it |
| Leave | `requestClose(rank, lender)` | then a public step |

Interest is for the whole term and owed from the first day: `claim = received + received * interestBps / 10000`.

**Dates to show.** Vote: `exception().voteEnds`. Exception in force: `coverageThreshold()` is below 100, until `exception().grantedUntil`. Shortfall alarm: `alarm().alarmAt`; the second proof can be asked from `alarmAt + delays.grace` to `+ delays.alarmWindow` after that. Missed due date: `position().overdueSince + delays.grace`.

### Confirming

Everything waits for a public answer, normally for a few seconds. Then the vault goes back to Open or moves to ForSale. No action for users.

### ForSale

`sale()` gives the round, its end (`endsAt`) and the minimum bid in basis points of the market value (`minimumBidBps`: 8000, then 6000, 4000, 2000).

- Lender of either rank: `inviteBidder(address)`, up to `invitesPerLender()` per round. It can invite itself.
- Bidder: decrypt `books().collateral`, then `bid(amount, proof)`, once per round, for all the collateral. The cash is taken now and comes back if it loses.
- An invitation is for one round. The collateral stays readable by those who were invited.

### Tallied

Public answer awaited: best bid and totals by rank. No action for users.

### Settled

`sale()` now returns `owed`, `paid` (senior, reserve, junior) and `surplus`, in clear.

- Senior lender: `collect(0)`. Junior lender: `collect(1)` for its reserve and `collect(2)` for its claim. It reverts with `NothingToCollect` if that rank received nothing. Check with `hasCollected(rank, lender)`.
- Fund: `collectSurplus()` if `surplus` is above zero.
- Bidders: nothing to do. `settleBid` sends the refund or the collateral.

A vault that is settled stays settled. The fund needs another address to open a new one on the same factory.

## 6. Test tokens

- **cUSDC**: `mint(address, amount)` on the test dollar (`cUSDC.underlying()`), then `approve(cUSDC, amount)`, then `cUSDC.wrap(address, amount)`.
- **Collateral** (`ftcBTC` 8 decimals, `ftcETH` 6, `ftcBNB` 6): `mint(address, amount)`, free, at most 1e13 units per call. They have no value.

The minted or wrapped amount is public. What is deposited or lent afterwards is not.

## 7. Public steps

Someone has to send the steps that follow a public answer. `npm run crank` in `scripts/` does all of them for every vault, with no special right. A front only has to wait and listen. If the script is down, anyone can send them:

| When | Call | Values to decrypt first |
|---|---|---|
| Everyone has voted, or `voteEnds` is past | `tallyVote()` | |
| `phase` is Tallying | `resolveVote(approved, proof)` | `exception().consent` |
| `phase` is Crediting | `creditFees()`, 4 lenders per call | |
| A shortfall is reported | `proveShortfall(reporter, short, proof)` | `shortfallReport(reporter).short` |
| A missed due date is reported | `proveOverdue(rank, lender, unpaid, proof)` | `position().overdueCheck` |
| `Confirming` | `resolveVerdict(inDefault, proof)` | `alarm().verdict` |
| `requestClose` was sent | `closePosition(rank, lender, empty, proof)` | `position().closeCheck` |
| `ForSale` and `endsAt` is past | `tallyBids()` | |
| `Tallied` | `settleSale(proceeds, owed, proof)` | `sale().proceeds`, then `books().debt[0..2]`, together and in this order |
| `Settled`, or an older round | `settleBid(round, bidder)` | |
| No proof after `delays.proofWindow` | `abandonVote()`, `unfreeze()` or `restartSale()` | |

## 8. Events

| Event | Meaning |
|---|---|
| `VaultCreated(borrower, vault)` | from the factory |
| `OperationRecorded(id, kind, actor, counterparty, asset, amount, outcome)` | an encrypted operation, done or refused |
| `StateChanged(state)` | |
| `LenderAdmitted`, `TermsProposed`, `TermsCancelled`, `CloseRequested`, `PositionClosed` | lenders and loans |
| `PositionOffered`, `OfferCancelled` | resale. An offer deleted by a new loan emits nothing: read `offerOf` |
| `ExceptionRequested`, `VoteCast`, `VoteTallied`, `ExceptionResolved`, `ExceptionActivated` | exception |
| `CoverageChecked`, `ShortfallReported`, `ShortfallAlarm`, `ShortfallCleared` | coverage |
| `OverdueReported`, `OverdueAlarm`, `OverdueCleared` | due dates. Closing a position clears its alarm without an event: read `position` |
| `VerdictRequested` | the vault is frozen until the answer |
| `SaleRoundStarted`, `BidderInvited`, `BidsTallied`, `SaleSettled`, `BidSettled`, `PayoutCollected`, `SurplusCollected` | sale |

## 9. Errors

A revert never depends on an encrypted value, so it can be shown as it is.

| Error | Text to show |
|---|---|
| `NotBorrower`, `NotLender`, `NotAllowed`, `NotInvited` | This address cannot do that |
| `WrongState(current)` | Not possible in the current state of the vault |
| `TermsUnavailable` | These terms are used, cancelled, or for someone else |
| `DifferentTerms(openDue, openAsset)` | This position already has another due date or asset. Close it first |
| `InvalidDate` | The date must be in the future and less than a year away |
| `InvalidPoints`, `NotEnoughLenders` | 1 to 10 points, and at least 4 senior lenders |
| `ExceptionInProgress` | A vote is in progress |
| `NoVoteInProgress`, `AlreadyVoted` | |
| `TooEarly(availableAt)` | Possible from this date |
| `TooLate` | The time is over |
| `AlarmActive` | A problem is already proven. Withdrawals, new loans, exceptions and trades of the late position wait until it is cleared |
| `NoAlarm`, `NotDue` | no alarm, not due yet |
| `StalePrice(asset)`, `PriceTooLow(asset)` | The price of this asset is not usable now |
| `NothingToProve` | Already done, or nothing was asked |
| `NotEmpty` | The position still holds something |
| `AlreadyAdmitted`, `TooManyLenders`, `TooManyLoans` | 8 lenders per rank, 4,096 loans per vault |
| `AlreadyInvited`, `NoInviteLeft`, `AlreadyBid` | for the current round |
| `NothingToCollect`, `NoOffer` | |
| `VaultExists(vault)` | from the factory: this address already has a vault |
| `InvalidAsset`, `InvalidAddress`, `InvalidRank` | wrong value |
| `InvalidConfig` | wrong settings of a factory |

Errors from the tokens (`ERC7984UnauthorizedSpender`: `setOperator` is missing) and from the Zama contracts are not in the vault ABI.

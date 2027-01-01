# Design changes, and the attacks listed before writing them

Sections 1 to 4 were written on 25 December 2026, before their code, and are built. Sections 5 to 7 were written on 30 December 2026, before their code. All three are now built and run on BSC testnet: the contracts of sections 5 and 6 in [CONTRACTS.md](CONTRACTS.md), the guardian in [GUARDIAN.md](GUARDIAN.md).

## The first four

All four are built. The tests that prove each answer are listed in [SECURITY.md](../SECURITY.md), the measured limits in [SPEC.md](SPEC.md).

What changed between this plan and the code, after two rounds of independent review:

- **The bid is not compared with the claim when it is placed.** That told a bidder whether the claim was above its bid, for free. Now a bid is only tested against the public minimum. Whether it pays the claim is part of the public answer when the bids are counted.
- **Turns.** Friends of the fund could stay in front of an honest late lender for ever. A lender paid by a partial sale now leaves the queue, and each older due date only takes a quarter of a grace period.
- **Exceptions.** An exception voted before a junior claim got late lowered its cover. Late junior claims now count at 100% whatever the exception.
- **Stopped feeds.** A late lender could wait for a price feed to stop and get the full sale. The verdict now waits up to one alarm window.
- **Closing requests** could stop a resale for ever. They are now limited in time.

The tables below are the first plan, unchanged.

## 1. Partial sale after a missed payment

**Rule.** After the grace period, one lender proves that its claim is unpaid. The contract looks for the smallest lot among 1/8, 1/4 and 1/2 of every asset whose value, at the minimum bid of 80%, pays that claim. If the other claims stay covered after that sale, only the lot is sold. Otherwise everything is, as before. A bid must pay the whole claim, so the lender gets all of it or nothing changes.

| Attack or case | Answer |
|---|---|
| The whole collateral of a solvent fund is sold for one late loan | the partial sale itself |
| A friend of the fund is paid while the others are short | full sale if the others would not be covered, tested at the verdict and again when the bids are counted |
| The price falls during the partial sale | same second test, at the price of that moment. If it fails, everybody gets its bid back |
| A friend of the fund at second rank is paid before an honest lender of that rank who is late too | claims past their due date count as claims to cover, at any rank |
| Two late lenders at once | one after the other. The second one stays covered, or everything is sold |
| Nobody bids, or every bid is too low | two rounds, then the full sale. The fund may invite bidders to a partial sale, so that a late lender cannot starve it on purpose |
| Partial sales used to delay a real shortfall | no delay: a vault that is short goes to the full sale |
| The surplus takes value out of the vault | it stays in the vault as cash of the fund, and leaves only through a withdrawal, so if the others are covered |
| Sizes, claim or proceeds become public | only two public bits: default or not, partial or not, then sold or not |
| The winner is mixed up with the winner of a later sale | the lot is kept by round |

## 2. Silent alarm

**Rule.** Nobody reports anything. `checkCoverage`, open to everyone and called routinely by the server, keeps the encrypted answer. After the grace period, a first-rank lender asks for one public bit: short at a check at least one grace period old, short at every check since, and short now. A missed payment needs no report either: its grace period starts at the due date.

| Attack or case | Answer |
|---|---|
| Traders learn of a shortfall before the end of the grace period | nothing public before the verdict. The event of a check is the same whatever the answer, and anyone can be the caller |
| An old answer kept to skip the grace period | an answer dies after grace + alarm window, and every later check that finds the vault covered voids it |
| Checks sent again and again to push out the old answers | a new answer is kept only every third of a grace period, in four places, so one is always old enough |
| A lender freezes the vault again and again | one confirmation per lender and per grace period |
| A paid lender claims a missed payment | the verdict says no, and the fund can close an empty position |
| The fund empties the vault between the due date and the verdict | claims past their due date count as claims to cover for loans and withdrawals |

### Reading the answer without a name

**Problem.** To decrypt, an account names itself to Zama's relayer. A lender that did it after each fall was told from the others 83.3% of the time.

**Rule.** The vault gives each reader two masks of 256 random bits, and publishes each answer in one public number, turned over by one bit of each mask. 9 readers, 28 bits apart: two readers never meet.

| Considered | Why not, or what it costs |
|---|---|
| One reading key shared by the vault, made by the fund | a prototype worked. But the fund must make it, a wrong one must be noticed, every departure asks for a new one, and then each lender must name itself to read it. A newcomer could read the earlier answers |
| The vault publishes the answer under one mask for all | the same problem at each departure |
| One bit drawn at each check | each reader would have to ask for that bit, with its name |
| A mask stretched by a formula | not proven secret. Real random bits are, as long as each serves once |
| **A mask for each reader (kept)** | 0.7M HCU and 0.4M gas more for a check with eight lenders, and 0.3M HCU more once every 256 answers. An arrival costs two draws and touches nobody else |

What it does not hide: [SECURITY.md](../SECURITY.md#who-worries).

## 3. Secret declarations of outside debt

**Rule.** If the fund accepted it at creation, a lender may declare what it lent to this fund elsewhere, and a maximum total debt. Its next loan passes only if first-rank lenders stay covered and if the total (claims of the vault, declarations, new loan) is at most this maximum.

| Attack or case | Answer |
|---|---|
| Inflating a declaration to block rivals | the fund reads each one, and can close an empty position. A declaration expires |
| Probing the total by changing the maximum | one attempt per proposal of the fund, and one answer for both reasons: one bit |
| Asking for the test without declaring | a maximum counts only with a live declaration |
| Declaring low, or zero | not solved |
| A lender and a fund that lie together | not solved |
| A declaration starts a sale | no path from a declaration to an alarm |

## 4. Read-only access

**Rule.** A lender or a fund gives a viewer the right to decrypt what it can decrypt in one vault, until a date, through the ACL of the Zama Protocol. No contract of ours changes.

| Attack or case | Answer |
|---|---|
| A public viewer key acts on the vault | it has no position, no money and no role |
| The viewer of lender A reads the loan of lender B | the relayer refuses |
| A lender key ends up in the page | only viewer keys are published. A check compares them with the demo accounts |
| Access that never ends | it always has an end date, and the server renews the ones of the demo |

# Plan of 30 December 2026

An independent review read this plan before any code. What it changed: the fund no longer reads why nothing was lent, each offer has a minimum, all refunds leave together, a new key must agree to join an account, the guard key cannot ask for a check, and each beat of the guardian carries a dummy when it has nothing to send.

Encryption hides how much. The servers still see which lender looks at its position when prices fall, and that question alone says it is worried. So: Zama hides how much, Nym hides where the question comes from, and the page asks the same questions whoever looks.

## 5. Blind tender

**Rule.** The fund asks for a sum and a highest rate, both encrypted, with a public due date and a public closing time. Each admitted first-rank lender can make one offer: an encrypted amount, an encrypted rate and an encrypted least amount, the money locked. After the closing time, the contract serves the lowest rates first, checks the coverage of the whole, lends, and gives the rest back.

### Steps

| Call | Who | What |
|---|---|---|
| `openTender(due, closesAt, amount, rate)` | fund | one tender at a time, open for 7 days at most. `due` is later than the last moment of the count. No vote in progress |
| `offerLoan(round, moveDate, amount, rate, least)` | first-rank lender | locks the money. `round` names the tender that the lender has read. Refused if its position has a later due date than the tender, or an earlier one without `moveDate` |
| `cancelTender()` | fund, before the closing time and before the decision | everything is given back |
| `countTender()` | anyone, from the closing time, or once every first-rank lender has made an offer, until one proof window after the closing time | the next step of the count: who can take part and in what order, the places served one by one, the interest, the decision |
| `refundTender(round)` | anyone | what was not lent goes back to every lender at once, zeros included: after the decision, a cancellation, a default of the vault, or that proof window without a decision |

With 4 offers or fewer, two calls of `countTender` are enough. From 5 to 8, it takes five.

### Choices

- **Each lender earns the rate it asked.** One rate for all would tell every lender the rate of the last one served. The price of this choice: a lender has a reason to ask more than its true minimum, since it is paid what it writes.
- **All or nothing on coverage.** If the total is not covered, nobody lends. What must be covered is the whole sum asked at the highest rate of the fund, even if less is served or for less. A fund with little room must therefore ask for what it can carry. Tested on what was really served, the answer said who was served: a fund that chose its headroom, with a friend offering around a lender, found the rate of that lender in 11 tenders and never borrowed from it. Everyone, the fund included, reads one of two answers: lent, or not lent. "Too expensive", "not covered", "under your least amount", "above your own maximum" and "rate above the limit of the fund" are the same answer. A fund told "not covered" could keep no headroom, open tenders with a limit rate a little higher each time, and find the lowest rate without ever borrowing.
- **A least amount.** An offer that would be served for less than its own minimum is passed over, and the next one takes its place. Without a minimum, a fund could ask for a tiny sum and read a rate almost for nothing. The first version left that part of the sum unlent: one lender could then void every tender for free, with the whole sum at rate zero and a minimum out of reach.
- **The claims, the total debt and the money all move in the decision itself**, in one transaction for all lenders. The prototype decided first and lent later, lender by lender: a withdrawal, a vote or a sale could then come between the two, with a debt counted that no claim carried. The money goes to the fund as one transfer of the total. Refunds are a second transaction, the same for all: if each lender claimed its own, those who lost would come first. A transfer that the token refuses is skipped and can be tried again, so it blocks nobody.
- **Early count.** When every admitted first-rank lender has made its offer, the count can start at once: nobody else could answer. Only an offer starts it: if the last lender without an offer loses its seat instead, the count waits for the announced time. The fund can still cancel until the closing time, also in the middle of the count, since nothing can be read before the decision: without this, a stopped price feed would hold the vault for up to 7 days. The last moment of the count stays the one that was announced. A fund admits its lenders before it opens the tender. A lender declares its maximum before it makes its offer, since the offer of another one can start the count.
- **Ties.** The first offer wins.
- **Declared maximum.** A lender with a declaration, even one that expired during the tender, takes part only if the debt would stay under its maximum with the tender filled at its limit rate. Testing the exact total at the end would let one lender with a low maximum cancel the tender of everyone.
- **Direct loans wait during the count.** `lend`, `register` and `declareDebt` are refused from the start of the count to the decision: one proof window at most after the closing time, or since the last possible offer when it comes earlier. The fund can end an early one. Otherwise the debt could rise after the maximums were tested. Exceptions cannot be requested, and no first-rank seat with an offer can be closed, while a tender is live.
- **Dates.** After a decision, every position that took part has the due date of the tender, also those that got nothing: a date that moves only for the winners would name them. An offer can therefore move the date of an older loan, only to a later one, and only if the lender says so in the call. Otherwise a fund could postpone what it owes tomorrow with a tender for nothing.
- **Stopped feed.** The decision waits for live prices. If they do not come back in time, the tender ends and the money goes back.
- **Money.** Rule 6 becomes: vault cash equals reserve + cure cash + bids not settled + tender money not lent and not given back.

### Attacks

| Attack or case | Answer |
|---|---|
| The fund opens tender after tender to learn the rates | the answer is "lent" or "not lent", and coverage does not depend on the offers. It reads the rate of a lender served by borrowing at least its least amount, for the whole interest. An offer with a least amount of zero has no such protection |
| A lender who is a friend of the fund makes offers to place the others | **Not solved:** a friend that is served entirely shows that the others ask more, and the fund borrowed from its friend only. Tender after tender, with a friend that asks a little more each time, the fund learns that the rate is above each of these. To learn it exactly, it has to be served by that lender. A friend served in part also reads what the cheaper offers took: the sum asked, that the fund can tell it, minus its own part. Its money is locked each time, and the public sees every tender |
| A lender asks for the whole sum at zero with a minimum out of reach, to void the tender | it is passed over and the next offers are served |
| The fund replaces the tender by one with a far due date while an offer is on its way | the offer names its tender and is refused by any other |
| The fund opens an empty tender with a far date to postpone an old loan | the offer is refused unless its lender accepts the new date |
| A lender offers at rate zero to test the coverage | "not lent" also means a sum of zero, an own maximum, or an earlier offer at zero. One uncertain bit per tender, less than `lend` gives today |
| An offer of zero, or without the money | it moves nothing, counts for nothing, and its lender reads that nothing was locked |
| An offer above the largest loan | same as without the money: the limit is public |
| A rate above the limit of the fund | the money is locked all the same. The lender cannot learn the limit before the end |
| Low maximum declared to cancel the tender of others | only the offer of that lender is left out |
| The fund waits, or withdraws collateral, to make the decision fail | it can, as it can refuse a loan. The answer depends on what it asked, not on the offers, and every lender gets its money back |
| Nobody finishes | anyone can. After one proof window the count stops for good and the refunds open: never both at the same second |
| The fund cancels at the last second, again and again | **Not solved:** the money of the lenders waits for 7 days at most each time. They can stop answering |
| The vault defaults during a tender | the opening of a sale ends the tender, refunds start at once |
| A verdict is asked during the count to make it expire | the tender dies, the money comes back. Costs nothing to the others but time |
| A vote and a tender together | impossible, in both directions |
| A lender closes its seat with an offer in progress, the seat goes to someone else | closing is refused while the tender is live |
| A lender has a loan with a later due date | its offer is refused at once: the date is public |
| Junior claims fall late during the count | the decision counts them at that moment |
| The result shows in the gas, the events or the status | same operations and same events whatever the values. Each lender gets one operation, and one transaction gives back every offer, even zero |
| The result shows later | **Not solved:** a repayment names the lender it pays, and a request to close publishes if a position is empty. The fund repays in its own time |

The public sees who took part and when, the due date, and that a decision was made. Never a sum, a rate or a result.

## 6. Accounts that sign without sending

**Rule.** A browser wallet sends its transactions through its own server, so outside Nym. Here the wallet only signs an order; the page carries it through Nym and any address pays the gas. The same contract, `SignedAccount`, obeys a passkey: its P-256 signature is checked by the verifier of BNB Chain at `0x100`, with the WebAuthn library of OpenZeppelin.

- **Keys.** A key is a wallet address or a P-256 point. The address of the account follows from its first key and a number, so one key can hold several accounts. Every order shows its key: the public can tell that they belong together. An order of the account can add a key or remove one, never the last one. Every key has full power, so a second passkey replaces a lost device. Eight keys at most.
- **Orders** as in the post-quantum account: chain, account, number, deadline, target, value, imposed gas, data, no order inside another.
- **Reading.** `isValidSignature` answers for Zama's decryption requests only. The request names the account that reads, so a wallet signs Zama's own readable message. A passkey signs a read permission, a type of its own.
- **Guard key.** An ordinary key kept by the program of section 7. The owner writes in the account: the key, an end date, one vault, and which of three functions it may call: `confirmShortfall`, `confirmOverdue`, `collect`. Anyone can call `checkCoverage`, and through the account it would say who asked. Its orders have their own type and their own numbers, no value, and name no target: the target is the vault that the owner chose. The owner removes it with one order. Each time a guard is chosen or changed, its number moves, so the order it had signed and not sent does not come back with it. A guard that signs orders far in advance could still have a valid one: a key that was not honest must not be chosen again.
- **Joining.** A new key signs that it joins this account before it is added. A new device reads the address of the account in the passkey itself, where the page wrote it when it made that second passkey, and checks that the account knows the key.
- `PostQuantumAccount` keeps its own code. The two contracts share their ideas only.

| Attack or case | Answer |
|---|---|
| A guard key is stolen | it can ask for a verdict and collect what is due, to the account itself. No loan, no transfer, no right on a token, no key, no other target. The worst it can do is start a sale that a shortfall or a missed payment already allows, or ask too early and make the lender wait a grace period, if the owner gave it that function |
| A guard uses the number of an owner's order to void it | separate numbers |
| A guard order is taken for an owner order, or the reverse | two types, and a guard is not a key |
| A guard after its date, or removed | refused by the contract, orders already signed included |
| The guard makes the account sign for Zama | refused: only keys can |
| A removed key uses an old order or read permission | orders: refused. **Limit:** what Zama already decrypted is out |
| A thief of one key removes the others | **Limit:** every key has full power. Each one more is a backup and one more door |
| Someone puts the key of a victim in its own account, for the victim to find and fund it | the new key must sign that it joins |
| A key added by a carrier | keys change only through an order that the account sends to itself |
| A second key that is not a key: a point outside the curve, a dirty address, the same key twice | refused |
| The last key is removed | refused |
| A signature of a passkey for another site | the browser signs only for the site that made the key. The contract does not check the name of the site |
| A passkey used without a finger or a code | the flag of the user check is required |
| A second valid form of the same signature | the number is used, nothing to replay |
| A chain without the verifier | the library then checks in Solidity: same answer for an order, perhaps too slow for the gas that Zama gives to a reading |
| The wallet company sees the order | **Limit:** a wallet can contact its own servers when it opens or shows a signature. What MetaMask sends: [ROUTING-REPORT.md](ROUTING-REPORT.md#wallets) |

## 7. Guardian

**Rule.** A Node program that the lender runs at home. It watches one vault day and night, entirely through Nym, and acts with the guard key only.

- **Fixed rhythm.** Each beat sends the same requests, in the same order, at the same times, whatever the answers: public state, own handles, then a decryption, even of a value already known. A failed request is not sent again before the next beat. What an answer means is decided locally, and an action waits for the next beat. Each beat also sends one message of the size of a transaction: the action, or a question without effect of the same size.
- **Reading** through the read-only access of section 4, with a key of its own.
- **Actions.** Ask for a check, for the proof of a shortfall, for the proof of a missed payment, collect after a sale. Each has a threshold in the settings, a trial mode that signs and sends nothing, and a line in a local log.
- **It finishes what it starts.** After a request, it also brings the proofs and counts the bids: anyone can, so the address that pays the gas does it.
- **It asks at the right time.** It reads every check since the kept answer, and asks for the verdict only if all of them were short: one covered answer would mean a refusal and a grace period lost.
- **A check is asked on age, never on price.** A guardian that asked for a check when prices fall would say on the chain what Nym hides. It asks when the last public check is older than the setting.
- **No AI model in the decision.** Sending the amounts to a model would reveal them, and a rule that a person can read is enough.
- **If Nym fails**, it stops, tries again and says so on the computer. It has no direct path.
- **No public identity.** It would say whom it protects.

| Attack or case | Answer |
|---|---|
| An observer of the network compares a calm day and a bad day | same requests, sizes and times until an action. A test compares both |
| An observer of the chain sees that this lender has a guardian | yes: the right to read is a public transaction, and so is the guard key. The rhythm hides the worry, not the existence |
| An observer of the chain sees the action | yes: a request for a verdict is public, with or without a guardian |
| A server lies about the state | an action needs the same answer from several beats, the contract tests everything again, and a wrong request costs its gas and one wait |
| The guard acts twice | it reads the state of the chain before each action, and the numbers of the account do not repeat |
| The computer is stolen | a guard key and a reading key, both with an end date. Never a key of the account |
| A connection goes around Nym in Node | `Socket.connect` refuses it before its first packet, and the program stops. A second control listens to `net.client.socket`: that one detects, it does not prevent |

# Plan of 31 December 2026

## 8. Recovery of a post-quantum account

**Rule.** The owner may choose a second key, whose security rests on other mathematics: SLH-DSA-SHA2-128s, checked by BNB Chain at `0x72` since [BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md). It has one power: to ask that a new ML-DSA-65 key replace the present one. The change waits for a delay fixed by the factory. Any order of the present key cancels it.

- **Why another family.** ML-DSA rests on lattices, SLH-DSA on hashes only. Its signature is twice as long (7,856 bytes) and slower to make: fine for a key used once in a life.
- **Why a power so small.** A second key with full power is a second door. This one opens only if nobody is home for a week.
- **Why any order cancels.** An owner who still has the key does not need to learn a special gesture: using the account is enough.
- **The new key keeps the address**, so the loans, the seats and the rights to read stay where they are. Amounts already readable by the account are read with the new key.
- **The factory remembers** which account a key took over, so that the page finds it from the key alone, for as long as the key still holds that account. The address that this key would have had by itself can still be opened (`createOwnAndExecute`), and naming it changes nothing: the account that was taken over comes first. A key that took over two accounts finds the first one that was named to the factory, by anyone, and both obey it.

Measured with the verifiers of BSC testnet, by calls that change nothing: 168,581 gas to choose the key, 91,754 to ask, 28,419 to finish, without the price of the bytes.

What it does not do is in [SECURITY.md](../SECURITY.md#post-quantum-accounts).

## 9. Looked at and left out

| | Why |
|---|---|
| Waiting 95 blocks before a decryption, as Zama advises | That figure is for Ethereum. BSC is final in one to three blocks |
| The confidential bridge of the Zama Protocol | The access contract on BSC testnet names one (`0x0956…2FcD`). It answers, but has no peer among the five networks we asked, and a vault lives on one chain |
| Writing a lent amount again when a token is withdrawn from the registry | The registry says that a pair is no longer valid, and does not stop the token. The page warns, and refuses new loans |
| A second delay in the contract before every public answer | The proof has to be in a block of the chain that remains. It would only add time |

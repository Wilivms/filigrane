# Four design changes, and the attacks listed before writing them

Written on 25 December 2026, before the code. All four are built. The tests that prove each answer are listed in [SECURITY.md](../SECURITY.md), the measured limits in [SPEC.md](SPEC.md).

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

# Security

Not audited by a professional firm. Do not use with real money. Two reviews were made by AI agents that had not written the code. What each one found is fixed and tested, or listed below. The fixes of the second review were not reviewed again.

## Attacks already found and closed

Each one has a test in `contracts/test/`, almost all in `Attacks.t.sol`. Do not reopen them while refactoring.

| Attack | Defence | Test |
|---|---|---|
| Fund creates fake lenders and wins a majority vote | Unanimous secret consent of every senior lender with a live loan | `test_attack_friendly_lenders_cannot_force_an_exception` |
| Fund empties lenders, then probes the last one's minimum | At least 4 live loans, and a delay between requests | `test_attack_emptied_lenders_do_not_isolate_the_last_one` |
| Seller raises the price, or the claim is repaid, just before a resale | Encrypted maximum price and minimum claim | `test_attack_price_raised_before_a_resale`, `test_attack_claim_repaid_before_a_resale` |
| An old offer sells a position that has grown since | Lending or buying again deletes the offer | `test_attack_an_old_offer_does_not_sell_a_larger_position` |
| Fund repays a friendly lender at the expense of the others | A repayment moves nothing if the remaining senior claims are not covered | `test_attack_friendly_lender_repaid_at_the_expense_of_another` |
| Default clock started in advance | It starts only on a KMS-proven shortfall, and expires | `test_attack_clock_started_in_advance` |
| Old proof of a shortfall kept to start the clock at will | Proofs are only valid for a short time | `test_attack_old_proof_kept_for_later` |
| Friendly lender overwrites the report of another | One report per lender | `test_attack_friendly_lender_overwrites_the_report` |
| Tiny repayments delay a missed due date | The alarm follows the position until the claim is zero | `test_attack_tiny_repayments_delay_a_due_date` |
| Junior lender buys an unpaid claim to skip the grace period | A position with a proven alarm cannot be bought, sold, or used to buy | `test_attack_resale_does_not_skip_the_grace_period` |
| Fund empties the vault once a junior default is proven | No withdrawal while a missed due date is proven | `test_attack_borrower_cannot_empty_the_vault_after_a_missed_due_date` |
| Fund takes the value out through a friendly senior loan or an exception fee, once a junior default is proven | No new loan and no new exception while a missed due date is proven | `test_attack_no_new_senior_debt_after_a_missed_due_date` |
| A resale, even one that moves nothing, clears a proven alarm and unlocks withdrawals | Same as for the grace period | `test_attack_a_failed_purchase_does_not_clear_the_alarm`, `test_attack_reselling_an_overdue_position_does_not_lose_the_lock` |
| Outsider stops a position from closing, again and again | Releasing a reserve does not void the check | `test_attack_an_outsider_cannot_stop_a_position_from_closing` |
| A price feed that disappears blocks repayments and the sale | Any unusable answer counts as a stopped feed | `test_a_feed_that_disappears_does_not_lock_the_vault` |
| Default between two fee credits, so lenders of one rank are not treated equally | No default until every fee is credited. Anyone can finish | `test_attack_no_default_while_fees_are_credited` |
| Single bidder takes everything for 1 | Minimum bid of 80, 60, 40, then 20% of market value | `test_attack_single_bidder_offers_almost_nothing` |
| A late price feed brings that minimum to zero | It only falls below 20% after rounds that end with a stopped feed | `test_attack_a_late_feed_does_not_bring_the_minimum_to_zero` |
| Fake bidders fill every seat, or invitations are wasted | 16 seats shared equally between lenders, renewed each round | `test_attack_fake_bidders_fill_every_seat`, `test_attack_wasted_invitations_do_not_lock_the_sale` |
| Fund buys back at 20% through the only lender who can invite | Junior lenders invite too | `test_attack_borrower_cannot_buy_back_cheaply_through_a_friend` |
| No senior lender, so nobody can invite and the vault is locked | Same | `test_attack_a_vault_without_senior_lender_can_still_be_sold` |
| Sale without buyers blocks the vault | The round restarts | `test_attack_sale_without_buyers_does_not_block` |
| Registration caught by a default | A registration is a single transaction, there is no waiting money | `test_attack_registration_caught_by_a_default` |
| Lender measures the headroom by repeated attempts | One loan attempt per proposal of the fund | `test_attack_lender_probes_the_headroom` |
| Junior lender compares two coverage tests and deduces the senior total | The release of a reserve says nothing about coverage before repayment | `test_attack_junior_cannot_compare_two_coverage_tests` |
| Repaid outside loans still reduce capacity | Releasing the reserve removes the outside position | `test_attack_repaid_outside_loans_still_reduce_capacity` |
| A refusal is guessed from the events or the gas of the transaction | No branch depends on a secret: same events, same gas | `test_a_refusal_looks_like_a_success`, `test_a_refused_loan_costs_the_same_gas_as_an_accepted_one` |
| Someone else's encrypted input is sent again | The input proof is tied to its sender and its contract | `test_attack_stolen_input` |

## Known limits

**Money**

- **The junior rank is not protected from self-lending.** The fund can lend to itself through friends at that rank, which dilutes honest junior claims. A junior lender should assume that its claim can recover little at default.
- Interest is owed in full from the first day, and an exception fee is added to senior claims. Both rank before what remains for the next rank.
- Until a missed due date is proven, the fund can withdraw whatever senior coverage allows. Nothing is kept for junior claims.
- While a missed due date is proven, the vault takes no new loan, even to refinance the late one.
- A sale needs one real buyer. With none, it goes on round after round, and nobody is paid.
- If a price feed stops, no shortfall can be declared until it comes back. Missed due dates still work.
- 1 USDC is counted as 1 USD.
- The price feeds are trusted. On testnet, the demo factory multiplies them by a public shock set by the deployer.

**Privacy**

- Addresses, dates, the kind of each operation and the collateral asset it moves are public. So is the number of lenders.
- Rank totals and the best bid plus the cash of the vault become public at default. With one lender in a rank, its total is its claim.
- Every loan attempt tells its lender one bit about the headroom, and every private check tells all lenders one bit about coverage. With many prices and time, that narrows the total down.
- Friends of the fund among the lenders still weaken the anonymity of a refusal to an exception.
- Any lender can invite itself as a bidder and then read the collateral, at default only.
- Closing a position just after its first loan tells everyone that the loan was refused.

**Private connection**

- It hides the internet address of a visitor from the nodes, from Zama's relayer and from the route that gives test gas. Accounts, dates and kinds of operation stay public onchain.
- The host of the site still sees who downloads the page. A copy run on your own computer avoids that.
- A browser wallet uses its own connection for its transactions. Only passkey accounts are covered from end to end.
- The exit of the mixnet sees which server is called, not the content (HTTPS), and not who calls. Two accounts used in the same session leave by the same exit, so a node can link them.
- The mixnet protects better when many people use it. It does not resist someone who watches the whole network for a long time.
- It is slower and can be down. The page then stops instead of going around it.

**Passkey accounts**

- They are made for the test network. Both keys are derived from a secret of the passkey (WebAuthn PRF), kept in the memory of the page while it is open, and never stored or sent. A malicious script in the page could read them.
- A passkey belongs to one site address. On another domain, the same passkey gives nothing, and losing it loses the accounts.
- The route that gives test gas holds its own test key. The proof of work slows down someone who wants to empty it, and does not stop them. The server refills it, with a daily limit. Beyond it, passkey accounts wait for the next day, and the rest of the demo goes on.
- The three test lenders of a practice vote are played by the page, with keys from the same passkey. They only show how a vote works: a real vote needs independent lenders.
- The fund and lender accounts of one passkey receive gas from the same address, close in time.

**Trust.** The confidentiality and the public results depend on the Zama Protocol (coprocessors and KMS). A silent KMS cannot lock a vault for good: every step that waits for a proof has a way out after `proofWindow`. The vault has no owner, no upgrade and no pause.

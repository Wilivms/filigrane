# Security

Not audited by a professional firm. Do not use with real money. Reviews were made by AI agents that had not written the code: two on the first version, two on the next one, one on the post-quantum account, one in two rounds on the tender and the accounts that only sign, and two at once on 1 January 2027, one on the contracts and one on the private connection, who did not see each other's work. What each found is fixed and tested, or listed below. The fixes of the last round were not reviewed again.

## Attacks already found and closed

Each one has a test in `contracts/test/`. Do not reopen them while refactoring.

| Attack | Defence | Test |
|---|---|---|
| Fund creates fake lenders and wins a majority vote | Unanimous secret consent of every senior lender with a live loan | `test_attack_friendly_lenders_cannot_force_an_exception` |
| Fund empties lenders, then probes the last one's minimum | At least 4 live loans, and a delay between requests | `test_attack_emptied_lenders_do_not_isolate_the_last_one` |
| Seller raises the price, or the claim is repaid, just before a resale | Encrypted maximum price and minimum claim | `test_attack_price_raised_before_a_resale`, `test_attack_claim_repaid_before_a_resale` |
| An old offer sells a position that has grown since | Lending or buying again deletes the offer | `test_attack_an_old_offer_does_not_sell_a_larger_position` |
| Fund repays a friendly lender at the expense of the others | A repayment moves nothing if the remaining senior claims are not covered | `test_attack_friendly_lender_repaid_at_the_expense_of_another` |
| One late loan sells the whole collateral of a solvent fund | Only 1/8, 1/4 or 1/2 is sold when that pays the late claim and leaves the others covered | `test_one_late_loan_sells_only_a_quarter` |
| Friend of the fund stops paying itself to be paid before lenders who are short | Coverage of the others is tested at the verdict and again when the bids are counted. If it fails, nothing is sold in part | `test_attack_a_late_junior_is_paid_before_uncovered_seniors`, `test_the_price_falls_during_the_sale` |
| Friend is paid before another late lender | A late claim counts at 100% in the cover of the others | `test_attack_a_friend_is_paid_before_another_late_lender` |
| Friends of the fund with older loans keep an honest late lender out | After a partial sale, a paid lender leaves the queue and a new loan goes to its end | `test_attack_friends_keep_an_honest_late_lender_out`, `test_a_new_loan_goes_to_the_end_of_the_queue` |
| Late lender invites nobody, to turn the partial sale into a full one | The fund can invite in a partial sale | `test_attack_a_late_lender_starves_the_partial_sale` |
| A rival measures the late claim with free bids | The bidder learns only that its bid was above the public minimum | `test_attack_a_rival_measures_a_late_claim_with_free_bids` |
| A partial sale is used to delay a shortfall | The kept checks go on, and a vault that is short goes to the full sale | `test_attack_a_partial_sale_delays_a_shortfall` |
| The surplus of a partial sale is taken out while the vault is short | It stays inside as cash of the fund, and leaves only if the others are covered | `test_attack_the_surplus_leaves_the_vault_short` |
| Traders learn of a shortfall before the grace period ends | The answer is readable by the fund and the senior lenders only, and the event is the same whatever it is | `test_a_check_looks_the_same_whatever_the_answer` |
| Default clock started in advance | It needs a kept check that found the vault short, and every check since | `test_attack_clock_started_in_advance` |
| Old answer kept to skip the grace period | Answers expire, and a later check that finds the vault covered voids them | `test_attack_an_old_answer_kept_to_skip_the_grace_period`, `test_attack_an_old_answer_after_a_recovery` |
| Checks sent again and again so that no answer gets old enough | Four answers are kept, at least a third of a grace period apart | `test_attack_checks_sent_again_and_again` |
| Lender freezes the vault again and again | One refused request per lender and per grace period | `test_attack_a_lender_freezes_the_vault_again_and_again`, `test_attack_a_paid_lender_freezes_the_vault` |
| Late lender waits for a stopped price feed, to get the full sale | No verdict while a feed stopped less than one alarm window ago | `test_attack_a_late_lender_waits_for_a_stopped_feed`, `test_attack_a_feed_stops_during_a_partial_sale` |
| Tiny repayments delay a missed due date | The claim stays late until it is zero | `test_attack_tiny_repayments_delay_a_due_date` |
| Junior lender buys an unpaid claim to skip the grace period | The grace period starts at the due date of the position | `test_attack_resale_does_not_change_the_grace_period` |
| Fund empties the vault after a missed junior payment | A late junior claim counts in coverage, at 100% whatever the exception | `test_attack_borrower_cannot_empty_the_vault_after_a_missed_due_date`, `test_attack_an_old_exception_lowers_the_cover_of_a_late_junior` |
| Fund takes the value out through a friendly senior loan or an exception, ahead of a late junior | Same, and a vote becomes a no if a junior claim gets late before its result | `test_attack_no_new_senior_debt_ahead_of_a_late_junior`, `test_attack_exception_requested_just_before_a_junior_is_late` |
| Inflated declaration of outside debt, to block rivals | The fund reads it and can close an empty position, which removes it. It counts only for lenders who set a maximum, and it expires | `test_attack_an_inflated_declaration_blocks_a_rival` |
| Lender probes the total debt by changing its maximum | One attempt per proposal of the fund, and one answer for both reasons | `test_attack_probing_the_total` |
| Lender uses the test without declaring anything | A maximum counts only with a live declaration | `test_attack_a_maximum_without_a_live_declaration` |
| Declaration used to start a sale | No path from a declaration to an alarm | `test_attack_a_declaration_starts_a_sale` |
| Fund stops a resale for ever with closing requests | A position can be checked for closing only every two proof windows | `test_attack_the_fund_stops_a_resale_for_ever` |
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
| Junior lender compares two coverage tests and deduces the senior total | The outcome of a release only says if something came back | `test_attack_junior_cannot_compare_two_coverage_tests`, `test_attack_an_empty_junior_seat_reads_no_coverage` |
| A stranger releases a reserve again and again, to fill the history of a vault in the name of a lender | A stranger asks once per proof window | `test_attack_a_stranger_fills_the_history` |
| The creation of a vault is dropped with its block, and another fund gets its address, with the loan that a lender has already signed | The address of a vault follows from its fund | `test_attack_a_dropped_creation_gives_its_address_to_nobody` |
| A lender that the token refuses to pay calls itself late, and sells everything | A claim that cannot be paid is not late | `contracts/test/Blocked.t.sol` |
| Repaid outside loans still reduce capacity | Releasing the reserve removes the outside position | `test_attack_repaid_outside_loans_still_reduce_capacity` |
| An amount is estimated from the gas of the transaction | The contract computes on ciphertexts of a fixed size, so the work is the same for any amount. Measured with amounts really encrypted by Zama's network, from zero to 18 × 10¹⁸ units: the same gas to the unit for a deposit, a withdrawal, a loan and a repayment, once the price of the call data is removed. A random ciphertext moves that price by a few tens of gas, even for the same amount | `npm run test:gas` in `scripts`, no key needed, nothing sent |
| A refusal is guessed from the events or the gas of the transaction | No branch depends on a secret: same events, same gas | `test_a_refusal_looks_like_a_success`, `test_a_refused_loan_costs_the_same_gas_as_an_accepted_one` |
| A bit of a mask serves twice, so two answers can be compared | Each answer uses the next bit, and a new mask comes after 256 | `test_no_bit_serves_twice` |
| Checks asked again and again use the masks up | One published answer each half hour at most | `test_attack_checks_that_use_the_masks_up` |
| A lender who left reads the next answers, or the one who takes its place reads the earlier ones | Each has masks of its own, from its arrival to its departure | `test_attack_a_lender_who_left_and_one_who_arrives` |
| Someone else's encrypted input is sent again | The input proof is tied to its sender and its contract | `test_attack_stolen_input` |

Attacks on a tender, in [Tender.t.sol](contracts/test/Tender.t.sol). All the cases considered: [DESIGN.md](docs/DESIGN.md#5-blind-tender).

| Attack | Defence | Test |
|---|---|---|
| A fund without headroom raises its limit rate tender after tender to find the lowest rate | The fund is told "not lent" and never why | `test_a_fund_without_headroom_cannot_find_the_lowest_rate` |
| The fund asks for a tiny sum to read a rate almost for nothing | Encrypted least amount per offer | `test_an_offer_is_not_served_under_its_least_amount` |
| One lender voids every tender with the whole sum at rate zero and a least amount out of reach | An offer that is not served takes the place of nobody | `test_an_offer_that_is_not_served_blocks_nobody` |
| The same trick, by friends of the fund, to measure the rate of a lender whose least amount is out of reach | Same | `test_friends_cannot_measure_a_rate_without_borrowing` |
| The fund chooses its headroom, and a friend offers around a lender: "covered" or not says who was served, so the rate is found without borrowing | What must be covered is the whole sum at the limit rate, whoever is served | `test_the_answer_does_not_depend_on_who_is_served` |
| The fund replaces the tender by one with a far due date while an offer is on its way | The offer names its tender | `test_an_offer_does_not_land_in_another_tender` |
| The fund postpones an old loan with a tender for nothing | The lender must accept the new date in the call | `test_an_old_loan_is_not_postponed_without_a_clear_yes` |
| A lender with a low maximum cancels the tender of the others | Only its own offer is left out | `test_a_low_maximum_only_leaves_out_its_own_offer` |
| The fund closes the tender after the declaration of a lender has expired, so that its maximum no longer counts | In a tender, a maximum counts until it is removed, and only its lender can remove it before the end | `test_attack_a_tender_outlives_a_maximum` |
| A loan or a vote slips in during the count | Both refused | `test_no_other_debt_during_the_count`, `test_no_vote_during_a_tender_and_no_tender_during_a_vote` |
| Nobody finishes, or the token refuses one refund | Refunds open after one proof window, and one refusal blocks nobody | `test_if_nobody_finishes_everyone_gets_its_money_back`, `test_a_refused_refund_blocks_nobody` |
| The result is guessed from the gas, the events or the dates | Same operations for everyone, whatever the result | `test_a_tender_looks_the_same_whatever_its_result`, `test_the_date_moves_for_everyone_and_only_later` |

Attacks on an account that signs without sending, in [SignedAccount.t.sol](contracts/test/SignedAccount.t.sol).

| Attack | Defence | Test |
|---|---|---|
| A stolen guard key lends, transfers, or changes the account | Three functions of one vault, nothing else | `test_a_guard_only_has_the_powers_it_was_given` |
| An order of a guard is kept, and used when the same guard is chosen again | Choosing a guard again moves its number | `test_an_unused_order_dies_with_its_guard` |
| Someone puts the key of a victim in its own account, for the victim to fund it | A new key signs that it joins | `test_a_key_must_agree_to_join` |
| A false vault calls the account back | One order at a time | `test_a_false_vault_gains_nothing` |
| A read permission is used elsewhere | Good for Zama's decryption requests only | `test_a_permission_is_good_for_zama_only` |
| The carrier changes an order or gives too little gas | Every field is signed, the call gets the signed gas or nothing happens | `test_an_altered_order_is_refused`, `test_the_carrier_cannot_starve_an_order` |

Attacks on a post-quantum account, in [PostQuantumAccount.t.sol](contracts/test/PostQuantumAccount.t.sol). A local node has no ML-DSA verifier, so these tests use a stand-in, which proves nothing about signatures. The lines marked 97 were also asked to the real verifier of BSC testnet by `npm run postquantum`.

| Attack | Defence | Test |
|---|---|---|
| The carrier changes the target, the value, the gas, the deadline or the data (97: target, gas) | The signature covers every field | `test_an_altered_order_is_refused` |
| One bit of the signature is changed (97), or its length (97) | Exact lengths, then the verifier | `testFuzz_an_altered_signature_is_refused`, `test_a_shorter_or_longer_signature_or_key_is_refused` |
| Another key signs (97) | The account keeps the hash of its key | `test_another_key_is_refused` |
| An order is sent twice, late, on another chain, or to another account | Nonce, deadline, chain and account are signed | `test_a_replay_is_refused`, `test_an_expired_order_is_refused`, `test_an_order_for_another_chain_is_refused`, `test_an_order_for_another_account_is_refused` |
| A read permission is used as an order (97), or an order as a read permission | Two types of message | `test_an_order_and_a_read_permission_never_replace_each_other` |
| A read permission is used as a token approval | The account answers only for requests in Zama's decryption domain | `test_a_read_permission_is_good_for_zama_only` |
| The verifier is missing, fails, or answers something odd | Anything but the exact word 1 is a refusal, and no account can be created | `test_an_odd_answer_of_the_verifier_is_a_refusal`, `test_no_account_without_a_verifier` |
| The target calls the account back | One order at a time | `test_an_order_cannot_be_given_during_another` |
| The carrier pays for too little gas, so that the call fails or does less | The call gets the signed gas or nothing happens | `test_the_carrier_cannot_starve_an_order`, `test_the_carrier_cannot_shave_a_large_order` |
| Someone brings the order first, the carrier's transaction fails, and the owner signs it again (97) | The event names the order. The client looks for it before it reports a failure | `test_the_event_names_the_order_that_was_carried_out`, `npm run postquantum` |
| Whoever breaks the ordinary key of a carrier computes the key of the account | The two keys are made apart from one secret. A reviewer found this fault in the test script, not in the site | [pq-seed.test.ts](scripts/test/pq-seed.test.ts) |

Attacks on the recovery of a post-quantum account, in [Recovery.t.sol](contracts/test/Recovery.t.sol), with the same stand-in.

| Attack | Defence | Test |
|---|---|---|
| A stolen recovery key takes the account | It waits, and any order of the owner cancels it | `test_a_stolen_recovery_key_is_stopped_by_any_order` |
| It acts for the account | It can sign one thing: the name of a new key | `test_a_recovery_key_can_only_ask` |
| A request is sent again, kept for later, or used on another account or chain | Number, deadline, chain and account are signed | `test_a_replay_is_refused`, `test_a_request_kept_for_later_dies_with_the_choice`, `test_an_expired_request_is_refused`, `test_a_request_for_another_account_or_chain_is_refused` |
| Someone puts the key of a victim in charge of an account | The new key signs too | `test_the_new_key_must_agree` |
| A stranger names the other account of a key, so that the page no longer finds the one it took over | That account comes first for as long as the key holds it, whoever asks | `test_attack_a_stranger_cannot_hide_a_recovered_account` |
| A key that took over two accounts, or was itself replaced, finds the wrong one | The first one named to the factory that it still holds, else its own address. All of them obey it | `test_a_key_that_took_over_two_accounts_always_finds_the_same`, `test_a_key_that_was_replaced_finds_its_own_address_again` |
| A recovery key that does not work is found out on the day it is needed | It signs its own name when it is chosen | `test_a_recovery_key_that_does_not_work_is_not_taken` |
| A carrier makes an order of the owner fail to keep the request alive | A failed order cancels nothing, and the owner sends another | `test_an_order_that_fails_cancels_nothing` |
| The new key had an address of its own, with money in it | That address can still be opened | `test_the_own_account_of_a_new_key_can_still_be_opened` |

### A block that is dropped

A result computed in a block that the chain then drops has still been seen. On BSC, a block is final after one to three more blocks, 1.4 seconds at worst in our measures, as long as two thirds of the validators answer. So we looked at every right to read and asked what a dropped block would give, in [Reorg.t.sol](contracts/test/Reorg.t.sol).

- **The decision of a tender was the serious one.** A fund could read who was served, see its block dropped, and cancel with the answer in hand. Now the fund cannot cancel nor take anything out once a count has started, and the count starts three seconds after the last offer.
- **Accepted:** the outcome of a loan or of a withdrawal gives its author one bit per dropped block, the same bit as by asking normally. The last voter of an exception can also learn one bit that way.
- **Accepted:** if the block of a check is dropped and the check is done again, the same bit of each mask hides both answers. Whoever decrypted the two numbers knows if the vault changed side between them, seconds apart, not which side.
- **Safe by themselves:** public answers ask for a proof that a block must contain, and the same request gives the same answer again.
- **Limit:** if the validators stop agreeing for longer, three seconds are not enough.
- The page calls an operation done three blocks later, when BSC makes it final. Before that, it asks again and sends the same transaction if a node lost it.

## Known limits

**Money**

- **The junior rank is not protected from self-lending.** The fund can lend to itself through friends at that rank, which dilutes honest junior claims. A junior lender should assume that its claim can recover little at default.
- Interest is owed in full from the first day, and an exception fee is added to senior claims. Both rank before what remains for the next rank.
- Until a junior claim is late, the fund can withdraw whatever senior coverage allows. Nothing is kept for junior claims before that.
- The fund cannot repay a junior claim while senior claims are not covered. It must add cash or collateral first.
- Friends of the fund with older due dates go before an honest late lender. Each one can hold it back for about one grace period, so 15 friends can cost about 15 days with the standard delays (`test_older_friends_delay_an_honest_lender_by_a_day_each`).
- After two days without a price feed, a missed payment leads to the full sale, even if a part would have been enough.
- If the cash token refuses to pay the late lender, for example a blocked address, the partial sale becomes a full one.
- A vault that is short at two checks, and was covered in between when nobody checked, counts as short all along. The demo server checks the vault that everyone reads every hour. The vaults that only hold votes wait while the demo sleeps.
- Declarations are not verified. A lender with a live loan can inflate its own until it expires, which blocks the next loans of those who set a maximum. The fund sees who does it. A lender can declare too little, and a lender and a fund that lie together are not stopped.
- A sale needs one real buyer. With none, it goes on round after round, and nobody is paid.
- If a price feed stops, no shortfall can be declared until it comes back. Missed due dates work again after one alarm window.
- 1 USDC is counted as 1 USD.
- The price feeds are trusted. On testnet, the demo factory multiplies them by a public shock set by the deployer.

**Privacy**

- Addresses, dates, the kind of each operation and the collateral asset it moves are public. So is the number of lenders.
- Rank totals and the best bid plus the cash of the vault become public at default. With one lender in a rank, its total is its claim.
- Every loan attempt tells its lender one bit about the headroom, and every private check tells all lenders one bit about coverage. With many prices and time, that narrows the total down.
- With declarations, the answer to a loan attempt also depends on the total debt declared. It is still one bit per proposal of the fund, and the lender does not learn which of the two tests failed. Over many proposals, with a maximum chosen each time, a lender can narrow down the total.
- That a lender declared something, when, and until when, is public. Amounts are not.
- A missed payment becomes public when its lender asks for the answer, after the grace period. A partial sale then tells that one lender was late, that the others are covered, and whether the lot was sold. It does not tell the claim, the price or what was sold.
- The lot of a partial sale is 1/8, 1/4 or 1/2 of every asset. Its invited bidders read the quantities, so they can guess what a vault that goes on holds. Each lender can invite itself.
- Who calls `checkCoverage`, and when, is public. The routine checks of the server make one more check mean little, but a lender that checks outside that rhythm is seen. On the vault of a visitor, the server stops two hours after the last operation: a later check stands out, since only somebody who cares about that vault sends it. The answer itself stays private. A default for lack of coverage also needs an answer that is one grace period old: on such a vault, a first-rank lender has to send that check itself, then wait. A missed payment needs no check.
- **Tender.** Who made an offer, when, and that a decision was made are public. A friend of the fund that is served entirely shows that the other lenders ask more: tender after tender, the fund learns that the lowest rate is above what its friend asked. To learn it exactly, it has to borrow from that lender. A lender served in part, that the fund tells the sum asked, knows what the cheaper offers took. Each lender is paid the rate it asked, so it has a reason to ask more than its true minimum. The fund can cancel again and again, and hold the money of the lenders for 7 days at most each time.
- Friends of the fund among the lenders still weaken the anonymity of a refusal to an exception.
- An outside lender whose loan is repaid, and whose reserve does not come back, learns that first rank is not covered without that reserve. One bit, at a price that everyone knows. If the collateral did not change and prices cross two thresholds, a lender who also holds a first-rank seat can estimate the total of first rank from it.
- **A confidential dollar can block an address.** The operator of the confidential dollar can block an address or withdraw the token. A blocked lender is not paid until it is unblocked, and the others are. If its loan was due in the meantime, it can then call it late at once, so the fund has to be ready to pay ([Blocked.t.sol](contracts/test/Blocked.t.sol)). The page reads Zama's registry and refuses new loans with a withdrawn token; the contracts do not.
- Any lender can invite itself as a bidder and then read the collateral, at default only.
- Minting or wrapping tokens is public. Someone who wraps $50K and lends at once has told everyone. The demo and the story always wrap or mint the same round sums. The site wraps $200K, $1M, $10M or $100M, always more than the visitor needs, and stops there ([test](app/test/round.test.ts)). `npm run scan` looks for the amounts of the recorded story in every byte of its transactions and events.
- The size of what leaves the page does not tell the amount. Four visitors do the same things at the same moment, two with small amounts and two with large ones: same transactions of the same sizes, and in two rounds no question that only one side asks ([amounts.mjs](app/test/amounts.mjs)). The real request to Zama has 37,792 bytes for one unit and for the largest amount ([test-encrypt.ts](scripts/src/test-encrypt.ts)). The exception is the line above: whoever needs more test dollars than the page holds asks for another public mint.
- Closing a position just after its first loan tells everyone that the loan was refused.

**Private connection**

- The browser enforces it with a content security policy, checked by 25 real attempts ([leaks.mjs](app/test/leaks.mjs)). Until 30 December 2026 that policy only covered requests: a picture, a script, a font, a frame, WebRTC or a socket to any server could have gone around it. The site used none of these.
- Two things stay possible, because no page can forbid them: a connection opened in advance (`preconnect`) and WebRTC taken from an empty frame. A socket to port 9001 of any server also passes, since the gateways change all the time. It takes a script inside the page to use them, and only the files of the site can run there.
- It hides the internet address of a visitor from the nodes, from Zama's relayer and from the route that gives test gas. Accounts, dates and kinds of operation stay public onchain.
- By default, Zama's library labels each request to the relayer with the name of the operation (`encrypt`, `delegated-decrypt-values`). The page, the guardian and the scripts turn this off ([labels.mjs](app/test/labels.mjs)). The name and the version of the library remain, the same for every visitor.
- The host of the site sees who opens the page the first time. The browser then keeps the site, and asks its host for a new version at most once a day ([kept.mjs](app/test/kept.mjs)). `npm run local` in `app` serves it from your own computer instead.
- A passkey or a wallet only opens with it. The site no longer offers a wallet that sends by itself, which would use its own connection. If Nym cannot be reached, the visitor can choose to go on without it in that tab, and is told that the servers then see its address. A visitor of the demo starts without it.
- The exit of the mixnet sees which server is called, not the content (HTTPS), and not who calls. Signing out loads the page again and opens another exit, so no question of the account before can leave with the next one ([apart.mjs](app/test/apart.mjs)). The two accounts of one passkey share an exit, so a node can link them.
- **The first gas of an account.** The server that gives test gas is also the host of the site. The first time a browser opens the site, the host sees its address, and about half a minute later a request for gas arrives through the mixnet and names an account. With few visitors, the time is enough to link the two. Later visits do not contact the host. `npm run local` avoids it, and a real deployment would not give gas.
- A link to another site asks first, whatever the button used. The policy of the page cannot stop a visitor who copies the address of a link.
- A node that answers "ask this other address" (ERC-3668) is not obeyed: the page would have contacted an address that the node chose ([apart.mjs](app/test/apart.mjs)).
- A wallet that does not know BSC testnet is given another node than the one of the page. It asks that node from the address of the visitor.
- Giving up the private connection is a choice of one tab. The other tabs keep theirs.
- While it is open and looked at, the page asks the node a question that names nobody after ten quiet seconds, to notice a dead tunnel. The node sees that a page is open, not whose.
- Just after an operation, the page reads the group of the vault it changed and the groups of this account, not all of them. The node has just received that transaction, so it already knows which account and which vault are behind this exit. The next readings take everything again.
- The mixnet protects better when many people use it. It does not resist someone who watches the whole network for a long time.
- It is slower and can be down. The page then stops instead of going around it.

### Who worries

Nym hides an internet address. It does not hide that an account has a question. A lender who opens the page when prices fall used to name itself: the page asked the node about its own loans, and asked Zama's relayer to decrypt the new answer on coverage with its account.

Now **the vault sends the answer, and nobody asks for it by name**. Each reader (the fund and the first-rank lenders) holds a mask: 256 secret bits that the vault draws, which only this reader can decrypt, once. Each half hour at most, a check publishes one number in which every reader has a place, where the answer is turned over or not by one bit of its mask ([Masks.sol](contracts/src/lib/Masks.sol)). Anyone can have this number decrypted, without an account, a signature or a permit, and it says nothing to who has no mask. The page of anyone who takes part in a group of eight vaults asks for the numbers of the whole group, in the same words, whatever its vault and its rank.

The attack: four real browsers, each with a lender of the same vault, on a local node behind a journal that writes every request down ([worry.mjs](app/test/worry.mjs)). Prices fall, a stranger checks the vault, and each lender reads "not covered". From these journals, 400 sessions of four lenders are drawn, half of them worried, and a program that knows how all this works learns to tell which ones ([worry-attack.mjs](app/test/worry-attack.mjs)). Guessing gives 50%.

| Who attacks, and what it sees | First version | Before the masks | Now |
|---|---|---|---|
| The servers, a lender reads the new answer in the page | 100.0% | **83.3%** (80.8 to 85.7) | **50.0%** (47.1 to 52.9) |
| The same, by another lender of the vault | | | 50.5% (47.6 to 53.4) |
| The servers, the guardian alone | | 51.1% (48.4 to 53.9) | 50.2% (47.3 to 53.2) |
| The servers, the page and the guardian | 100.0% | | 51.5% (48.8 to 54.2) |
| Does anybody worry in this vault? | | | **99.0%** (98.3 to 99.7) |

95% intervals, on 1,600 lenders for the servers, 2,400 for another lender, 800 vaults for the last line. Drawn again twenty times, the interval held 50% each time.

Why it is 50%: in the same situation the four browsers ask the same things, word for word, and no request carries an account. The test checks both on the real requests, and fails otherwise: that is the proof. Nothing then sets the lenders apart, so 50% follows, and the program only confirms it. The number of polls of an open page varies a little, with the time it stays open.

The same was seen on the real network, on 1 January 2027: two lenders with passkey accounts, on the public site, through Nym. Each time they came back after a new answer, Zama's relayer received one question from each, the same word for word, without an account, a key or a signature ([every request](docs/routing/relayer.json), [relayer.mjs](app/test/relayer.mjs)). In the recorded story, a lender reads the published answer with its mask after [this check](https://testnet.bscscan.com/tx/0xdb787402c04fe87e318d4b67fee7ed8cbef212c78090d414dac4af849bcca635) and [this one](https://testnet.bscscan.com/tx/0xec3736713059c804ea5145a062654c03f6edb88d493a3c8585d612b2ea7525fc).

What stays visible:

- **That somebody looks at this vault, or at one of the seven others of its group.** The last line: more visits after a fall show that somebody here worries, if nothing else happens in the group. The masks hide who, not that. A node that answers the page knows the group of eight vaults, and so does the relayer.
- **A vault with one first-rank lender hides nothing**: whoever looks is this lender or the fund. The page says so.
- **The first visit of an account in a browser** names it: it decrypts its amounts, and its two masks with them.
- **Two masks last 512 answers**, ten days if one comes each half hour, three weeks if the server asks alone. Anyone can make them come, for the gas. After any operation, the page also takes the mask that comes next. A lender who does none for so long has to press "Read it" once, and the page says what that shows.
- **Other new amounts**, such as the rate of an offer, wait for that button too. Only the account may read them, so Zama's relayer needs its name. The guardian's letters can bring the amounts of a loan ([how](docs/GUARDIAN.md#its-letters-to-your-page)).
- **If the published number does not come**, the page says that an answer is not read, and the button with its warning is back. The test makes it happen.
- **A check that comes less than half an hour after the last published answer is not published** (or a third of the grace period, if that is shorter). Else anyone could use the masks up by asking again and again. The page then keeps the date of the older answer, says that a newer one is not read, and offers no proof from the old one. The next check brings the present answer: the server makes one each hour. "Read it" gives it at once, and names the account.
- Any operation, for three minutes: the chain has just shown it to everyone.
- The requests are real, the behaviour of the lenders is a model: how often a calm or a worried person opens the page is our guess. The guardian is modelled by its fixed beat, which its own test checks.

**Passkey accounts**

- They are made for the test network. Both keys are derived from a secret of the passkey (WebAuthn PRF), kept in the memory of the page while it is open, and never stored or sent. A malicious script in the page could read them.
- **Accounts without a passkey** (Play the story, Start now) come from a random secret that the browser keeps for that tab only, so that a reload does not lose the vault. Signing out deletes it, and so does closing the tab ([story.mjs](app/test/story.mjs)). Whoever can read the storage of the tab can use these accounts.
- A passkey belongs to one site address. On another domain, the same passkey gives nothing. Losing it loses its accounts, except a post-quantum account whose recovery key was saved.
- Anyone, a robot too, can wake the demo. It holds no right, and the server opens no new vote or sale once the demo has spent its limit of the day ([test](scripts/src/test-sleep.ts)). A robot can therefore make the demo rest until midnight UTC, no more.
- The route that gives test gas holds its own test key. The proof of work slows down someone who wants to empty it, and does not stop them. The server refills it, with a daily limit. Beyond it, passkey accounts wait for the next day, and the rest of the demo goes on.
- The three test lenders of a practice vote are played by the page, with keys from the same passkey. They only show how a vote works: a real vote needs independent lenders.
- The fund and lender accounts of one passkey receive gas from the same address, close in time.

**Accounts that sign without sending**

- Every key has full power: each one more is a backup and one more door. A thief of one key can remove the others.
- A key removed from one account can still open another account of the same first key, if that one does not exist yet. Do not send money to an account that is not open if its key was lost.
- A guard that signed orders far in advance could use one if it is chosen again.
- A guard key can ask for a verdict too early, or start a sale that a shortfall or a missed payment already allows, if its owner gave it that function.
- The contract does not check for which site a passkey signed. The browser does.
- Everyone sees which ordinary account carried an order and paid its gas. Each account has its own, made from a random secret of the browser, so two accounts opened in one browser do not show that they belong together ([test](app/test/device.test.ts)). Until 1 January 2027 they shared one: accounts used before that date in the same browser are linked for good.
- After signing out, the browser forgets the addresses and the amounts of the account. It keeps the secret of these carriers, because they still play the test lenders of a demo, and the public addresses of the guardians, without which an access could no longer be ended from the page. Whoever can read the files of the browser can then tell which accounts were used in it.
- A wallet can contact its own servers when it opens or shows a signature. Observed with MetaMask 13.61.1 on 31 December 2026: when a site connects, it sends the name of the site to `dapp-scanning.api.cx.metamask.io`, and when a signature is asked, it sends the address of the contract in the message, here **the address of the account**, to `security-alerts.api.cx.metamask.io`. So the maker of the wallet can link an internet address to that account. A passkey has no such third party.
- **What was done with the real MetaMask, and what was not.** Done: the extension 13.61.1 in a new Chrome without a window, with a public test phrase, on a copy of the site served by this computer. A script asked for a connection and it was accepted. Then it asked for the signature of one of our orders, with test values: MetaMask showed it, and nobody signed. Not done: signing in with the button of the page, signing an order, creating an account, lending, or reading an amount with MetaMask. In the tests of the page, the wallet is a small program that plays its part ([accounts.mjs](app/test/accounts.mjs)).

### Post-quantum accounts

An optional contract account ([source](contracts/src/account/PostQuantumAccount.sol)) that obeys one ML-DSA-65 key (FIPS 204). The signature is checked by the verifier that BNB Chain has at `0x71`. It has no owner and no upgrade. Its owner may choose a recovery key, of another family: SLH-DSA-SHA2-128s (FIPS 205), which rests on hashes only and is checked at `0x72`.

**Post-quantum:** the signature of every order, and the signature of every permission to decrypt. Zama's network reads the amounts of such an account only with the second one ([a loan read that way](https://testnet.bscscan.com/tx/0x0fbcfa87e04e7e2af760eb19fcf0b05cb1b918ac61929a1d9e5840aadeef45ec)). Amounts are encrypted with TFHE, which [Zama describes as quantum resistant](https://www.zama.org/post/zama-post-quantum-roadmap).

**Not post-quantum today:**

- Zama's proofs of encrypted inputs, and the signatures of its nodes and coprocessors. Zama plans them for early 2027. A forged attestation could give a wrong result.
- The validators of BNB Smart Chain. Whoever breaks them can rewrite the chain.
- The transaction that carries an order. Its ordinary key only pays the gas: whoever breaks it can take that gas or stop carrying, not act for the account or read its amounts.
- **Ordinary accounts in the same vault.** The fund reads every loan it owes. If the fund has an ordinary key and that key is broken, the loans of a post-quantum lender are read through it. The same goes for a read-only access given to an ordinary address. The protection is complete only if everyone who may read an amount has such an account.
- The passkey itself signs with an ordinary key. The accounts do not come from that signature, but from a secret of the passkey (PRF).

**Limits:**

- A lost key can be replaced with the recovery key, which the page saves in a file. Without that file, a lost key is a lost account, and the page says so until it is saved.
- **What the recovery key is for: a loss.** It can only ask that a new key take the account, and it waits seven days (five minutes on the demo). Any order of the present key cancels the request. Done for real on BSC testnet on 1 January 2027: [asked](https://testnet.bscscan.com/tx/0xb449a118c24de7785fc3bf8a2ecfc6c4d1e85ea9a76fb9dd20952c3e31ec04c6), [done five minutes later](https://testnet.bscscan.com/tx/0x9c5753bc49c17470fbfb8b90ada2c5e03cd21683ba74c74ffb531a93d51ac3dd), and another request [cancelled by the present key](https://testnet.bscscan.com/tx/0xfc50b330b9d6291936b499a0aae864703b4224a11715449ff1df5c2cced38f9a) ([record](deployments/recovery-97.json)). After the change, the old key could give no order any more, and the new one read the loan ([quantum.mjs](app/test/quantum.mjs)).
- **It does not save a stolen account.** A thief of the main key has every power at once, and can also cancel a recovery. A thief of the recovery key gets the account only if its owner does nothing for the whole delay: a request is public, and the page shows it to an owner who opens it.
- That an account chose a recovery key, and that a recovery is waiting, are public.
- An order that failed can be brought back by whoever kept it, at a moment they choose, until its deadline (10 minutes on the site). Another order with the same number ends it (`test_a_failed_order_can_come_back_until_another_takes_its_number`).
- Reading depends on a limit chosen by Zama: a contract gets 250,000 gas to answer for a signature. A plain call with so many bytes needs 234,052 of them on BSC testnet, almost all for the bytes. A lower limit, or a dearer price for call data, would stop the readings of these accounts. Their orders would still work.
- Zama's library does not support contract accounts yet. Six small changes are made in it when the site is built ([zama-v2.mjs](app/zama-v2.mjs)), and the build stops if the library no longer has the expected text. One of them skips a check of the library that can only recognise ordinary keys: the account is asked instead, before, and Zama's nodes ask it again.
- The fund and the lender of one visitor have different keys and different carriers. Both carriers still receive their gas from the same address, close in time.
- A post-quantum account opens a read-only access received from someone else, with a permit of its own. Zama's library expected the value to belong to whoever asks: one of the six changes lets it name the owner, and Zama's nodes check the access onchain. [quantum.mjs](app/test/quantum.mjs) gives it, reads, is refused when it acts, and ends it. Tried on BSC testnet on 1 January 2027.

**Read-only access**

- A lender or a fund can let another address decrypt what it can decrypt in one vault, and its cash balance, until a date. The right is given in the access control contract of the Zama Protocol. It gives no right to act.
- The viewer keeps what it has already read. Ending the access stops new readings only.
- The three viewer keys of the demo are public on purpose (`deployments/viewers-97.json`). They own nothing. `npm run test:viewers` checks that they cannot act. It also takes the signed request that has just opened the loan of Lender A, sends it to the relayer again with the loan of Lender B, and expects the label `not_allowed_on_host_acl`.

- A refusal shown by the site counts only if the same key has just read its own loan and the answer comes from the access list. A service that is down is never shown as a refusal ([refusal.test.ts](app/test/refusal.test.ts)).
- The page follows the time of the last block, because the relayer refuses a permit dated in the future. A node that lies about that time can stop the readings of its visitors, not see an amount.

**Trust.** The confidentiality and the public results depend on the Zama Protocol (coprocessors and KMS). A silent KMS cannot lock a vault for good: every step that waits for a proof has a way out after `proofWindow`. The vault has no owner, no upgrade and no pause.

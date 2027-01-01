# Keeping the demo alive

`scripts/src/keep.ts` runs on a server. It does the steps anyone may do for every vault (the crank), and keeps what a visitor of the site should always find.

| A visitor finds | How |
|---|---|
| a vote in progress, within seconds of a visit | three vaults take turns: a vote lasts ten minutes, or until everyone has voted, and the same vault may ask again five minutes after its end. The next vote opens 40 seconds before the last one ends |
| a sale in progress, within seconds of a visit | nobody bids, so a new round of five minutes starts when one ends |
| an offer that can be accepted | replaced five days before its due date |
| an open, covered vault with first-rank loans, used by the Attack page | five loans, renewed one after the other five days before their due date, so four remain at any time. If prices fall, the fund adds collateral |
| a recent private check of coverage | the crank sends `checkCoverage` about once an hour to the vault that everyone reads and to those of visitors, until two hours after their last operation, and to the vote vaults while the demo is awake, so that a check means nothing by itself |
| the views of Lender A, Lender B and the fund | the server renews the read-only access of the three viewer keys before it ends |
| test gas for passkey accounts | the account of `app/api/gas.js` holds up to 0.064 tBNB, enough for 20 stories of the Play page. Under half of it, the server refills it, within the limit of the day |

## Asleep, awake, resting

Votes and rounds of the sale are most of the cost, and they are useless when nobody looks. So the demo sleeps.

- **Awake.** The site calls the server when somebody opens it, then every three minutes while the page is used ([app/api/wake.js](../app/api/wake.js)). The server opens a vote and a round at once, and goes on for six minutes after the last call.
- **Asleep.** Nothing new opens. The vote in progress is still counted. The home page, the read-only views and the Attack page need nothing from it: they work at once. While a vote or a round opens, the page says so.
- **Resting.** Anyone can call that address, a robot too. Once the demo has spent 0.02 tBNB since midnight UTC, no new vote or round opens before the next midnight. The page says it, and anyone can still open a round from Auctions.

`/status` gives the state under `demo`. Asleep or resting is not an alert, as long as a vote and a sale **can** open: the server checks that too.

On the site, everyone sees that a vote is in progress and how many votes are in. Only the lenders of that vault can vote.

Every task reads the chain and does what is missing, so the program can stop anywhere and start again. Only the daily limits are kept in memory: they start again with the program.

## Vaults of visitors

Two hours after the last operation recorded by a vault (a deposit, a loan, a repayment, a bid), the server sends no routine check there any more. A new operation starts the checks again. Everything else is still settled, however old the vault is: votes, tenders to count, reserves to give back, verdicts on late loans, sales and bids.

The demo is served first: what it may spend in a day, 0.02 tBNB, is never touched. The limits follow what is left above it, so a refill raises them at once:

- a quarter a day for the vaults of visitors, all together. One vault gets at most a tenth of that, or 0.001 tBNB if that is more;
- a quarter a day for the test gas of visitors;
- a sale without any bid stops after three more rounds. Anyone can still open the next round from the site.

## Money

Send tBNB to one address only, the first account of the test phrase: `0xd1218BBD4847fe8ee46626Bd0d35Fa71DCF6aF10`. It refills the others.

At most, in one day, by balance at the start of the day (computed from the limits above):

| Balance | Demo | Vaults of visitors | Test gas of visitors | Total |
|---|---|---|---|---|
| 0.02 or less | 0.02 | 0 | 0 | 0.02 |
| 0.06 | 0.02 | 0.01 | 0.01 | 0.04 |
| 0.1 | 0.02 | 0.02 | 0.02 | 0.06 |

The demo goes a little over its 0.02 at times: what is open is still finished, and its loans are still renewed.

Measured on the server:

| | tBNB in one hour |
|---|---|
| awake without a break, 25 December 2026 from 18:04 UTC: 14 votes and 12 rounds of the sale. It would reach 0.02 in 16 hours, and stop there | 0.00124 |
| asleep, 26 December 2026 from 20:11 UTC: one coverage check of the vault that everyone reads | 0.00005 |

In that second hour, 16 vaults left by the visitors of the day cost 0.00122 more, one check each. They were then checked for a day after their last operation. That is why it is now two hours.

Measured again with the two-hour rule, on 27 December 2026 from 00:11 to 01:11 UTC, asleep: one transaction in all, 0.00005 tBNB. The three newest vaults of visitors had two checks each, at their last operation and one hour later, then none.

These hours were measured on the contracts of December. Since 1 January 2027, a check of coverage also publishes the masked answer: 1.18 million gas instead of 0.8, at most 0.00012 tBNB ([costs](COSTS.md)).

If no validator took the low price, the demo alone would cost up to twice as much.

During the first of these hours the chain was read every five seconds, 708 times. A vote was open each time, and a sale 99.3% of the time: a new round takes about five seconds to open.

The end of a visitor's sale (verdict, round, result, payment of the bid) cost the server 0.00024 tBNB.

The loans and offers of the demo end on 2 March 2027 or later. None has to be renewed before 25 February.

Transactions leave at 0.05 gwei, half the usual price, which some validators take. After 90 seconds (18 for a vote) they are sent again at the usual price. The rounds of the sale and the vaults of visitors pay the usual price at once.

When money is short:

- **Below 0.02 tBNB**, `/status` answers 503 and asks for a refill. Votes and sales still open for visitors, but the server spends nothing on their own vaults and gives them no test gas. Anyone can still do the steps of a vault from the site. After a refill, the server does what was left waiting.
- **Below 0.004 tBNB**, votes stop. The sale, the offers and the attacked vault go on.

## When an alert arrives

[watch.yml](../.github/workflows/watch.yml) reads `/status` every hour. If the answer is not 200 three times in a row, the run fails and GitHub sends an email. The address is in the repository variable `STATUS_URL`.

Open the address and read `problems`:

| Message | What to do |
|---|---|
| `the balance does not cover the next 24 hours` (0.02 tBNB, the limit of a day) | send tBNB to the address in the message. Nothing to restart |
| `not true: visitors can get test gas` | the balance is too low, or the limit of the day is reached: refill, or wait for midnight UTC |
| `not true: a vote can open`, or `a sale can open` | the demo sleeps and could not wake: same as below |
| `not true:` anything else | it has been missing for ten minutes. Look at `lastSuccess`: if every date is old, restart. If not, read the logs in the Aiven console |
| no answer | `npm run aiven -- status`, then restart |

`presentPercent` is the share of the time each thing was there since the last start.

Without a successful pass for 15 minutes, the program exits and the server starts it again.

## On Aiven

```bash
cd scripts
npm run aiven -- create        # builds containers/keep.Containerfile from the pushed commit
npm run aiven -- status
npm run aiven -- deploy        # restarts on the last pushed commit
npm run aiven -- power off     # stop
npm run aiven -- power on      # start
```

`deploy` also starts a server that is off. A `power on` just after it is refused, because the server already counts.

The script needs `AIVEN_TOKEN`, `AIVEN_PROJECT` and `AIVEN_ORG_ID`, and the two keys made by `npm run keys`, all in `.env`. It only touches the service `filigrane-keep`. The crank key holds no right. The server also has the test phrase, because the demo fund and its lenders have to sign.

Do not run `npm run keep` elsewhere at the same time: both would send from the same accounts.

A deployment starts the program twice: first the old build, then the new one. On 25 December 2026, stopped at 18:01:33 UTC during a vote and a sale, it was back at 18:02:22 and again at 18:03:47. Neither the vote nor the sale was ever closed.

Encrypting one amount takes the small server about three minutes, so it runs in a separate process ([seal.ts](../scripts/src/seal.ts)). Votes never wait for it: their fee was encrypted once by `npm run fees`.

To renew loans early, give a number of days once: `RENEW_BEFORE_DAYS=43 npm run aiven -- deploy`. Deploy again without it afterwards.

## Tests

On a fresh local node (see the README):

- `npm run test:keep -- 2027-02-15` kills the program at random moments while it builds the demo, then during a vote and during a round of the sale. Then it replays every day until the date, with prices that fall to 48% then rise, and a sale abandoned by a visitor. `RENEW_BEFORE_DAYS=40` makes the loans renew during the replay.
- `npm run test:sleep`, after `npm run seed`, checks that nothing opens without a visitor, that one visit opens both, and that a robot stops at the limit. In `app`, `npm run test:wake` checks what the page says meanwhile.
- `npm run test:visitors` checks the limits above, and a pass over 200 vaults of visitors.
- `npm run test:idle` leaves vaults alone for more than two hours: no more routine checks, but a vote, a reserve, a late loan and its sale are still settled.
- `npm run test:sleep -- money` runs the server short of money, then after a refill.

`npm run test:encrypt` checks on BSC testnet, without any transaction, that the program does not stop while an amount is encrypted.

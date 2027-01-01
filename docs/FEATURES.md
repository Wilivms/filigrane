# Every feature, in order

Press **Lender** or **Fund** at the top. **Start now** makes accounts that last as long as the tab. A passkey lets you come back to them. Either way you get both seats, and test money is free. Switch seats at the top of the page. Amounts are in thousands of dollars. Follow this order:

| Feature | Seat and page | What to do |
|---|---|---|
| **Open a vault** | Fund, Borrow | **Create my vault**, then **Deposit** 100 of BTC |
| **Get a loan** | Fund, Borrow, then Lender, Lend | **New loan offer** to yourself: first rank, 60 days. Switch seat and lend 10 |
| **Blind tender** | Fund, Borrow, then Lender, Lend | **Ask my lenders in secret**: a sum, a highest rate, how long they have. The page also plays two lenders, who answer at once. Switch seat and answer too. When everyone has answered, or when the time is over, the server counts, or anyone presses **Finish the choice**: the lowest rates are served first and the rest of the money comes back |
| **Refused loan** | Same | Send another offer and try to lend 200. Nothing moves, and only the two of you know |
| **Private check** | Lender, Positions | **Check the coverage**. Only the fund and first-rank lenders read the answer |
| **Secret debt limit** | Lender, Positions, Debt | Set the maximum to 5 and press **Declare in secret**. You already lent 10, so your next loan is refused. Then press **Remove it** |
| **Secret vote** | Fund, Borrow, then Lender, Positions | **Ask for an exception**. The page adds three test lenders in one or two minutes, or more than five with the private connection on. Ask the lenders, switch seat, give the last vote and press **Publish the result** |
| **Late loan, partial sale** | Fund, Borrow, then Lender | Offer a second-rank loan of 4 minutes and lend 10. Wait for the due date and 3 more minutes. In Positions, choose that loan, then Problem, and press **Prove that it is unpaid** |
| **Sealed auction** | Lender, Auctions | Invite yourself and bid. After 5 minutes, press **Publish it now** if the result is not there yet. The late loan is paid and the vault goes on |
| **Full sale** | Same pages, with new accounts | Deposit 100, then lend 60 in first rank for 4 minutes and leave it unpaid. A part would not be enough, so everything is sold. Collect your money in Positions |
| **Read-only access** | Any seat, Activity | **Give a read-only access** to an auditor's address, until a date. A minute later, the auditor presses **Open one I received**, then **Fund** at the top to see the vault. It can read and never act |
| **Resale of a loan** | Lender, Positions, Sell | Sell a second-rank loan at a secret price. The buyer must be another second-rank lender of this vault, with a loan that ends the same day, so this one needs a second person: the fund sends an offer to the lender address of each of you |
| **A wallet that only signs** | Any seat, when you open an account | **Connect a wallet**. The page carries each order, through Nym |
| **Second passkey** | The account window, at the top | **Add a second passkey**, on another device or a security key. If you lose one, the other still opens the accounts |
| **Guardian** | Lender, Positions, Guard | With a passkey or a wallet that signs: give a key that may do three things and no more, for a program [at your home](GUARDIAN.md) |
| **Post-quantum account** | Any seat, when you open an account | **Post-quantum account**, then the same steps as above. Its signatures are made to resist quantum computers ([what that covers](../SECURITY.md#post-quantum-accounts)) |
| **Recovery key** | The account window of a post-quantum account | **Save a recovery key** and keep the file elsewhere. In a new post-quantum account, give the file: the lost accounts come back after a delay, and any order of the old key cancels that ([limits](../SECURITY.md#post-quantum-accounts)) |
| **Hidden visitor** | Attack | **Find out who is looking**, then turn on the [private connection](PRIVATE-CONNECTION.md), and look again. See the [routing report](ROUTING-REPORT.md) |

The waiting times are those of the demo. The standard vaults give the fund a full day. A normal wallet works too, with your own test gas.

## When something breaks

Each line is a test in a real browser. One wish makes one loan, whatever happens.

| What goes wrong | What the visitor gets | Test |
|---|---|---|
| Two clicks, a third one, then Enter | One loan | [failures.mjs](../app/test/failures.mjs) |
| The tab closes before or after any of the three transactions of a loan | The accounts come back with the tab. The loan is there, or the offer still is | same |
| The same accounts in two tabs, which lend at the same second | Two loans, and both tabs read the same total | same |
| The visitor opens another page while a loan is on its way, and types there | The loan is made, and what was typed stays | same |
| The node sends errors or empty pages to half of the questions | The loan goes on, or the page gives the button back | same |
| The loan leaves and no answer comes back | The page does not say that nothing moved: it sends to Activity | same |
| Zama's service refuses an encrypted amount, or cannot be reached | After 30 to 40 seconds the page says so, and nothing was sent. Twenty seconds late, it works | [zama.mjs](../app/test/zama.mjs), on the live network |
| Zama's service does not decrypt | The page offers to try again | [page.mjs](../app/test/page.mjs) |
| The private connection is cut, or Nym is blocked | The page says so, and sends nothing around it | [cut.mjs](../app/test/cut.mjs), [blocked.mjs](../app/test/blocked.mjs) |
| A slow phone draws the page seconds before its program | A button pressed meanwhile works when the program is there | [page.mjs](../app/test/page.mjs) |
| The guardian stops | The page says that it is silent | [letters.mjs](../app/test/letters.mjs) |

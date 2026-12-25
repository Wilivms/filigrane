---
name: verify
description: Check that Filigrane really works before saying it does. Use before each push and after any change to the contracts.
---

1. `cd contracts && forge build --sizes --skip test`: every contract under 24,576 bytes.
2. `forge test --isolate`: all green, no test skipped or weakened.
3. Limits: no call above 20M HCU or 5M depth, with 8 lenders per rank and 16 bids.
4. Clock: full flow for each day from today to 31 days ahead.
5. Try to break the change as the borrower, a senior lender, a junior lender, a bidder and an outsider.
6. Privacy: check through the ACL who can decrypt each new handle, and whether events or reverts leak an amount.
7. `python3 -I research/backtest.py`: README figures still match.
8. If deployed: run the full story on chain 97 and record the transaction hashes.

Report what failed first, then what passed.

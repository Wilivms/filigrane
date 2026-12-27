# What each action costs

Every figure comes from a receipt on BSC testnet (chain 97), on 26 December 2026.

The usual price there is 0.1 gwei. A million gas then costs 0.0001 tBNB.

## Each action

Read from the recorded story, [deployments/story-97.json](../deployments/story-97.json). To print this table again: `npm run costs` in `scripts`.

| Action | Times | Gas, in millions | tBNB at 0.1 gwei, at most |
|---|---|---|---|
| `createVault` | 2 | 6.42 | 0.000642 |
| `register` | 1 | 2.88 | 0.000288 |
| `settlePartialSale` | 1 | 2.04 | 0.000204 |
| `lend` | 12 | 1.67 to 1.77 | 0.000177 |
| `withdraw` | 1 | 1.63 | 0.000163 |
| `settleBid` | 4 | 1.44 to 1.60 | 0.000160 |
| `repay` | 2 | 1.51 | 0.000151 |
| `withdrawCash` | 1 | 1.36 | 0.000136 |
| `tallyBids` | 2 | 0.68 to 1.33 | 0.000133 |
| `bid` | 4 | 1.27 to 1.31 | 0.000131 |
| `deposit` | 4 | 1.26 to 1.28 | 0.000128 |
| `confirmOverdue` | 2 | 1.22 to 1.25 | 0.000125 |
| `resolveVerdict` | 3 | 0.40 to 0.92 | 0.000092 |
| `checkCoverage` | 2 | 0.78 to 0.82 | 0.000082 |
| `confirmShortfall` | 1 | 0.75 | 0.000075 |
| `creditFees` | 2 | 0.29 to 0.74 | 0.000074 |
| `proposeTerms` | 13 | 0.41 to 0.70 | 0.000070 |
| `tallyVote` | 1 | 0.61 | 0.000061 |
| `requestException` | 1 | 0.59 | 0.000059 |
| `declareDebt` | 2 | 0.56 to 0.57 | 0.000057 |
| `collect` | 6 | 0.45 | 0.000045 |
| `settleSale` | 1 | 0.44 | 0.000044 |
| `voteOnException` | 5 | 0.40 | 0.000040 |
| `closePosition` | 1 | 0.39 | 0.000039 |
| `resolveVote` | 1 | 0.39 | 0.000039 |
| `mint` | 19 | 0.05 to 0.35 | 0.000035 |
| `wrap` | 15 | 0.35 | 0.000035 |
| `admitLender` | 1 | 0.33 | 0.000033 |
| `inviteBidder` | 4 | 0.18 to 0.20 | 0.000020 |
| `requestClose` | 1 | 0.15 | 0.000015 |
| `setOperator` | 21 | 0.03 to 0.05 | 0.000005 |
| `approve` | 15 | 0.05 | 0.000005 |
| `setShock` | 12 | 0.02 to 0.03 | 0.000003 |
| `send gas` | 10 | 0.02 | 0.000002 |

`mint`, `wrap`, `approve` and `setOperator` belong to the test tokens. `setShock` moves the prices of the demo, and does not exist in the standard factory.

Anyone can send `resolveVerdict`, `tallyVote`, `resolveVote`, `tallyBids`, `settleSale`, `settleBid` and `creditFees`. On the demo, the server pays for them.

The whole story took 173 transactions, 96.91 million gas and 0.006955 tBNB. The scripts offer 0.05 gwei first, half the usual price, so they paid less than the table.

## A refused loan

| | Gas | Events |
|---|---|---|
| [refused](https://testnet.bscscan.com/tx/0xdaa0f5d95da25b43a3a19ea895bfb47714a2aaf28b7345d946206ee2c4f9fef0) | 1,671,387 | 61 |
| [same loan, accepted](https://testnet.bscscan.com/tx/0x34f95395a671bcdca149bdfcd64a55528aa76bb587df8646c627d9731e803752) | 1,671,515 | 61 |

The two loans are 128 gas apart. They did not start from the same state: a vote changed the vault in between. From the same state, the test finds the same gas to the unit, once the price of the call data is removed, because it depends on how many bytes of the ciphertext happen to be zero ([test](../contracts/test/Privacy.t.sol), `test_a_refused_loan_costs_the_same_gas_as_an_accepted_one`).

The first loan of a vault has one more event, whatever the answer. On the Play page, that is the loan of Lender A.

## Does the gas tell the amount?

No. Measured on 27 December 2026 with `npm run test:gas` in `scripts`: six amounts from zero to 18 × 10¹⁸ units, really encrypted by Zama's network, each called from the same state. Nothing is sent.

| | Gas for each of the six amounts, without the call data | With the call data |
|---|---|---|
| Deposit | 1,231,316 | 1,235,844 to 1,235,856 |
| Withdraw | 1,612,534 | 1,617,062 to 1,617,074 |
| Lend | 1,755,692 | 1,760,220 to 1,760,244 |
| Repay | 1,495,866 | 1,500,738 to 1,500,774 |

What is left comes from chance: a random ciphertext has a few zero bytes more or less, 12 gas each. The same amount encrypted twice moves as much. A bid was not measured, because no vault allowed one at that moment.

## A visitor

Played three times on [the public site](https://filigrane-nu.vercel.app/#play) by new visitors who press each button at once, one of them at phone width:

| | Time |
|---|---|
| Pledge $100K | 13.8 to 14.7 s |
| Lend $50K | 2.0 to 5.5 s |
| Try to lend $40K | 2.9 to 6.4 s |
| the three transactions are onchain | 22.1 to 23.1 s |
| **the refusal is decrypted and shown** | **48.3, 48.5 and 60.1 s** |

A step ends when its transaction is confirmed. The rest is the wait for Zama's network, which computes the new amount and then decrypts the answer. The page shows meanwhile what the public sees of the two loans, and never announces the refusal before it is decrypted.

The story costs 0.0014 tBNB. The site gives 0.0021 once, so that no step runs out of gas. One transaction brings all the test money, for 1.08 million gas.

The server goes on after the visitor has left: it checks the coverage of the vault about once an hour, and stops two hours after its last operation ([why](OPERATIONS.md#money)). For a story played and left there, that is two checks, 0.00015 tBNB.

## A post-quantum account

Measured on 27 December 2026, in one vault, with the same calls ([postquantum-97.json](../deployments/postquantum-97.json)).

| Action | Ordinary account | Post-quantum account | More |
|---|---|---|---|
| Loan | [1,669,019](https://testnet.bscscan.com/tx/0x9db4d5773755ac7b72c736802d1373782f207030dfe40493068fc5a47bd67970) | [1,806,633](https://testnet.bscscan.com/tx/0x0fbcfa87e04e7e2af760eb19fcf0b05cb1b918ac61929a1d9e5840aadeef45ec) | 137,614 |
| `wrap` | [349,560](https://testnet.bscscan.com/tx/0xe02649c42a8c397069f2d5b9c172094181342c673c3e00001ff9d4f8f18213d5) | [487,008](https://testnet.bscscan.com/tx/0x131da4536b4a91eb851e9ff3d61375937464fc93e8bc0f0eb28e156f51198532) | 137,448 |
| `setOperator` | [51,210](https://testnet.bscscan.com/tx/0x7a808db3054a5778f435357b4c581bac92890068547a6750de677ada83085c4e) | [237,550](https://testnet.bscscan.com/tx/0x92d3a9daf665baa90baed76ecd8f931c5116a8695d4aa157c4b816f79dc33ad4) | 186,340 |
| `approve` | [46,904](https://testnet.bscscan.com/tx/0xe08036c9b78ae35780b3625214291f41dee6a6ebec06a12233d9f56ee9a79bc6) | [237,430](https://testnet.bscscan.com/tx/0x2875aa443032e4b9f6644bfeeb1ddcd2275b402d26202569ab8c0b90a46acddf) | 190,526 |

An order carries a key of 1,952 bytes and a signature of 3,309. That is where the cost comes from: the check itself takes about 9,000 gas. No order costs less than about 237,000 gas, because the chain has a minimum price for so many bytes.

The first order creates the account: with a vault, [7,556,959 gas](https://testnet.bscscan.com/tx/0xe7cc8889bc0c476c691dec7dc74b0bcc778da34ee9ccf2eac5c1d323671f091b) instead of 6.42 million. The factory took 1,551,186 gas.

The extra cost does not depend on the action. The whole test suite, run once with ordinary accounts and once with post-quantum ones, makes 5,833 calls to 38 functions of the vault: the difference is 46,000 to 67,000 gas for every one of them, and the HCU limits hold. The suite uses a stand-in for the verifier and its signatures are mostly zeros, so on testnet the difference is larger, as above.

A refused loan stays close to an accepted one: [1,778,724](https://testnet.bscscan.com/tx/0x60b7612c31c022b6f6cdb4c7b0d771a071f7f5e35c7d404c99f3f61a68526d7c) and 1,806,633 gas. They did not start from the same state: one is the first loan of the vault. From the same state, the gas is the same to the unit, once the price of the call data is removed (`test_a_refused_loan_carried_by_an_order_costs_the_same_gas`).

**The gift of the site covers it.** Played from the site on BSC testnet, opening a vault, pledging, two offers, one loan and one refused loan cost 0.0011 tBNB for the fund and 0.0006 for the lender. Each receives 0.0021, so the gift did not change.

## Deployment

17 transactions, 33,777,661 gas, 0.0034 tBNB.

| | Gas, in millions |
|---|---|
| Nine libraries | 17.10 |
| Two factories | 10.31 |
| Three test assets and three test price feeds | 6.36 |

A vault costs 6.42 million gas: `createVault` deploys a contract of its own for each fund.

What the server spends each day is in [OPERATIONS.md](OPERATIONS.md#money).

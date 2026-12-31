# The guardian

A lender cannot watch its loans at three in the morning. A server could, but that server would learn whose loan it is, and see when the lender starts to worry. The guardian is a program that the lender runs at home. It watches one vault day and night, entirely through the Nym network, and can act with a key that may do three things only.

Code: [scripts/src/guardian](../scripts/src/guardian). Tests: [scripts/test/guardian.test.ts](../scripts/test/guardian.test.ts).

## See it without installing anything

[deployments/guardian-97.json](../deployments/guardian-97.json) is the record of a real run on BSC testnet: prices fall, and the guardian does the rest alone. It holds its log, its transactions and the messages that it sent before and after the fall. `npm run guardian:proof` makes it again.

## Install it

Node 22.18 or later (24.2 or later for version 24). Earlier versions can miss a connection that goes around Nym, so the program refuses them.

```
git clone https://github.com/Wilivms/filigrane && cd filigrane/scripts && npm ci
npm run guardian -- demo                       # looks at the demo vault with a public reading key
npm run guardian -- init <vault> <account>     # writes the settings and two new keys, shows their addresses
```

On the site, open Positions, choose the loan, then Guard, and copy the two addresses. Send a little test BNB to the guard key: it pays its own gas. Then:

```
npm run guardian
```

It starts in trial mode: it says what it would do, and sends nothing. Set `trial` to `false` in `~/.filigrane-guardian/settings.json` when you agree with what it says.

## Its two keys

| Key | What it can do | What it cannot do |
|---|---|---|
| Reading key | Decrypt what the lender can decrypt in this vault, until a date | Anything on the chain |
| Guard key | Ask for the verdict on a shortfall or on a late loan, collect what a sale paid to the lender | Lend, transfer, give a right on the tokens, change the account, act in another vault |

The contract holds these limits, not the program: [SignedAccount.sol](../contracts/src/account/SignedAccount.sol). The money of a sale goes to the account of the lender, never to the guard key. The lender ends both keys from the site, at once.

The guard key needs an account that signs without sending: a passkey, or a wallet in that mode. With another account the guardian reads and warns, and cannot act. Anyone can call `checkCoverage` and `resolveVerdict`, so these two need no right.

## One beat

Every `every` seconds (300 by default), three parts leave at fixed moments:

| Moment | Message | Size |
|---|---|---|
| 0 s | The public state of the vault, to a node of BNB Chain | always 9,000 bytes |
| 10 s | A decryption, to Zama's relayer. Values already known are asked again | depends on how many checks are public |
| 40 s | A transaction, or a question without effect | always 6,000 bytes |

What it decided goes out at the next beat, in place of the question without effect. So the traffic is the same when all is well and when the loan is in danger. Two things are visible on the chain, as for anyone: a transaction of the guard key, and the fact that the account has a guard.

It asks for a private check on its age only, never because prices fell. A check that followed the prices would say what the private connection hides.

## What it decides

Plain rules, in [rules.ts](../scripts/src/guardian/rules.ts). No AI model takes part: it would have to receive the amounts, and so reveal them.

| Setting | Default | Meaning |
|---|---|---|
| `every` | 300 | Seconds between two beats, from 60 to 3600 |
| `trial` | true | Says what it would do, sends nothing |
| `beatsInARow` | 2 | The same decision must come back this many times: one wrong answer of a server is not enough |
| `checkEveryMinutes` | 60 | Asks for a check when the last public one is older. 0: never |
| `shortfall` | `act`, `minimumLoan` 0 | Asks for a verdict when the vault was not covered at every check for a grace period |
| `overdue` | `act`, `minimumLoan` 0, `extraHours` 0 | Asks for a verdict on a late loan, after the grace period and the extra hours |
| `collect` | `act`, `minimum` 0 | Collects the payment of a sale |
| `finish` | true | Brings the proof of a verdict, which is public by then |
| `notify` | true | Shows a message of the computer. It makes no request |

## If Nym stops

Nothing goes out. The program closes, waits, opens another tunnel, and tells the lender after three failures. It never connects directly. A connection that does not go to the directory of Nym or to port 9001 of a gateway is refused before its first packet, and stops the program for good.

## Limits

- The gateway sees the address of the lender and a steady flow of encrypted packets, so it knows that this computer uses Nym.
- The names of the gateways are resolved by the DNS server of the computer.
- The node and the relayer see the content of the requests: which vault, which account. They do not see who asks.
- A public node keeps about an hour of events. After a longer stop, the guardian waits until it has followed a whole grace period again before it asks for a verdict.
- The two keys are files of the computer, readable by its user only. Whoever steals them can read this vault and ask for the three things above. They cannot take money.
- It protects only while the computer is on.

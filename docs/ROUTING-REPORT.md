# Routing report

Encryption hides how much. It does not hide where a question comes from: a node that receives a request about a loan also receives the internet address of the lender. **Zama hides how much, Nym hides from where.** Which account acts stays public onchain, and that an account looks at its position takes more than a mixnet to hide: [the page asks without naming anyone](../SECURITY.md#who-worries). This report shows what goes through the Nym mixnet, what does not and why, and what it costs in time.

Made by `npm run report` in `scripts`, on 2027-01-01, against https://filigrane-nu.vercel.app, from one computer at home. **The real uses were not measured again that day**, for lack of test gas: [their times](#real-uses), their failures and their requests are those of 2026-12-31, on the contracts that the site used then. Raw data: [docs/routing](routing). The real address of that computer is replaced by `203.0.113.7`, an address kept for examples.

## Every connection

### The browser, with the private connection on

A passkey or a wallet always uses it. A visitor of the demo starts without it, as nobody is lending there, and can turn it on. Without it, the same requests go to the same servers directly: that is the "Direct" of the times below.

| Connection | Route | Why |
|---|---|---|
| Chain readings, to a node of BNB Chain | **Nym** | |
| Signed transactions, to the same node | **Nym** | passkey, post-quantum, throwaway accounts, and a wallet that only signs |
| Encryption and decryption, to Zama's relayer | **Nym** | |
| Signed transactions again, and old ones, to BNB Chain's own node | **Nym** | |
| Settings of the Zama Protocol, to a node of Ethereum's test network | **Nym** | Zama's library reads there which keys sign its answers |
| Test gas and the call that wakes the demo, to this site's functions | **Nym** | |
| Zama's public keys, 5 MB | copied on this site | the same file for everyone, checked against the chain by Zama's library |
| Nym's list of nodes, to `validator.nymtech.net` | direct | topology: the tunnel cannot open without it. The same for every user of Nym |
| Encrypted packets, to one entry gateway of Nym on port 9001 | direct | the door of the mixnet. It sees an address and a flow of packets of the same size, not what they ask |
| Files of the site, to its host | direct | the first time: the browser has nothing yet. They are then kept in the browser, which looks for a new version at most once a day. `npm run local` in `app` serves the site from your own computer instead |
| A link to BscScan or GitHub | direct | opens outside. The page says so and asks first |
| The servers of a wallet extension | direct | out of reach of a page, see [Wallets](#wallets) |

### The guardian

| Connection | Route | Why |
|---|---|---|
| Vault state, transactions, to a node of BNB Chain | **Nym** | |
| Decryptions, to Zama's relayer | **Nym** | |
| Nym's list of nodes, and one entry gateway on port 9001 | direct | topology, as above |

### Our servers

| Connection | Route | Why |
|---|---|---|
| The function that gives test gas, to a node | direct | it runs at the site's host, not at the visitor. It gets the address of an account and the exit of the mixnet, never the visitor's |
| The function that wakes the demo, to our server | direct | carries nothing about the visitor |
| The server that keeps the demo alive, to two nodes and Zama's relayer | direct | it plays the demo's own fund and lenders, whose addresses are published, and does public steps for every vault. There is nobody to hide |

## What a server sees

The same question to the same service, `api.ipify.org`:

|  | Without Nym | Through Nym |
|---|---|---|
| The site, in Chrome | `203.0.113.7` | `103.82.101.75` |
| Node, as in the guardian | `203.0.113.7` | `128.127.180.203` |

Anyone can do it again on the Attack page of the site, "Find out who is looking".

## A leak on purpose

**In the browser**, 23 ways out of the page were tried for real, from an image to a form ([leaks.mjs](../app/test/leaks.mjs)). First with the private connection off: every one of them reached our listening server. Then with it on: **23 of 23 were stopped** by the content security policy of the page. 2 others cannot be forbidden by any page: preconnect, WebRTC from an empty iframe. The site uses neither.

**In Node**, there is no such policy. The guardian refuses every connection that is not for Nym before its first packet, and stops. With one line added that connects to `example.com`, it said:

```
The private connection is open, in 1.7 s.
A connection to example.com:443 was refused: it does not go through Nym.
```

and ended with code 3. A second control listens to `net.client.socket`, where Node announces every connection. That one detects, it does not block. It was tested alone, with the first control off ([guardian.test.ts](../scripts/test/guardian.test.ts)).

## What Zama's relayer receives

Two lenders of one vault, with real passkey accounts, on 2027-01-01: each lends through Nym, closes the page, and comes back twice, each time after the vault has published a new answer on its coverage ([relayer.mjs](../app/test/relayer.mjs)). Every request to the relayer, word for word, is in [relayer.json](routing/relayer.json).

| Visit | Questions of lender 1 | Questions of lender 2 | Kinds | Names an account, a key or a signature | Same words for both |
|---|---|---|---|---|---|
| first visit, with a loan | 6 | 6 | `public-decrypt`, `user-decrypt`, `input-proof` | yes | no |
| back after an answer | 1 | 1 | `public-decrypt` | no | yes |
| back after a second answer | 1 | 1 | `public-decrypt` | no | yes |

The first visit names the account, as [SECURITY.md](../SECURITY.md#who-worries) says: it lends, then reads its own amounts and its masks. The next ones ask only for published answers.

## What Chrome wrote down

An independent control: Chrome's own network journal (`--log-net-log`) while the page opens and reads every vault. The page cannot change it. Requests that Chrome makes for itself are left out here and listed in [netlog.json](routing/netlog.json).

With the private connection:

| Server | Requests of the page |
|---|---|
| `https://filigrane-nu.vercel.app:443` | 81 |
| `https://validator.nymtech.net:443` | 28 |
| `wss://mix-fsf.testnet25.capetown:9001` | 2 |
| `wss://gw-au-03.nym.aethergate.org:9001` | 2 |
| `wss://gateway14.petroff-staking.space:9001` | 2 |

Without it:

| Server | Requests of the page |
|---|---|
| `https://filigrane-nu.vercel.app:443` | 27 |
| `https://bsc-testnet-rpc.publicnode.com:443` | 6 |

## Time

Seconds. Each run opens a new browser with nothing kept. The uses are real operations on BSC testnet, sent by throwaway accounts of the page, each until its confirmation onchain. With Nym, two browsers shared these runs, each with its own tunnel. "Decrypt my loan" asks Zama's network again each time.

### Opening the site

|  | Direct, median | worst | runs | Nym, median | worst | runs | Failures, direct / Nym |
|---|---|---|---|---|---|---|---|
| open the page and read the demo vault | 0.4 | 1.4 | 10 | 15 | 20 | 10 | 0 / 0 |
| read every vault | 0.4 | 1.4 | 10 | 21 | 33 | 10 | 0 / 0 |
| tunnel and first contacts |  |  |  | 14 | 19 | 10 | 0 / 0 |

The tunnel is counted apart on the first line, with the first contact of each server, made in parallel. Many exits do not answer, so the page tries several, a few seconds apart, and keeps the first that brings an answer: 3, 3, 3, 3, 3, 3, 3, 3, 3, 3 tunnels tried in the openings measured here. That time is included.

### Real uses

Measured on 2026-12-31.

|  | Direct, median | worst | runs | Nym, median | worst | runs | Failures, direct / Nym |
|---|---|---|---|---|---|---|---|
| read the chain | 0.0 | 0.1 | 10 | 2.0 | 3.8 | 10 | 0 / 0 |
| encrypt an amount | 6.2 | 8.7 | 10 | 36 | 47 | 10 | 0 / 0 |
| decrypt a published amount | 2.7 | 2.9 | 10 | 4.4 | 8.6 | 10 | 0 / 0 |
| create a vault | 14 | 14 | 1 | 69 | 86 | 2 | 0 / 0 |
| deposit | 18 | 18 | 1 | 118 | 122 | 2 | 0 / 0 |
| propose terms | 17 | 18 | 10 | 77 | 93 | 10 | 0 / 0 |
| lend | 24 | 28 | 10 | 90 | 120 | 10 | 0 / 0 |
| decrypt my loan | 2.8 | 2.9 | 10 | 11 | 16 | 10 | 0 / 0 |
| vote | 8.4 | 11 | 11 | 34 | 93 | 9 | 0 / 2 |
| count the votes | 67 | 70 | 3 | 35 | 61 | 4 | 0 / 0 |
| ask lenders in secret | 22 | 32 | 10 | 141 | 197 | 10 | 0 / 0 |
| answer a tender | 18 | 25 | 10 | 86 | 107 | 10 | 0 / 0 |

Failures. A step that is not in the table prepares the next ones, and is not timed. The measure stops waiting for a step after five minutes, but the page goes on:

- uses, nym: three more lenders, "nothing after five minutes"
- uses, nym: vote, "The time is over."
- uses, nym: three more lenders, "nothing after five minutes"
- uses, nym: ask for a vote, "nothing after five minutes"
- uses, nym: vote, "NoVoteInProgress Nothing moved."

On the demo vaults of this measure a vote was open for five minutes. One page that plays four lenders one after the other through Nym can be too late, and a lender who did not vote counts as a no. Since then a demo vote lasts ten minutes, and still ends as soon as everyone has voted. The standard vaults leave a full day.

### Requests that the page counted

With the private connection:

| Server and route | Requests | Failed |
|---|---|---|
| bsc-testnet-rpc.publicnode.com (nym) | 5362 | 4 |
| relayer.testnet.zama.org (nym) | 562 | 1 |
| bsc-testnet.bnbchain.org (nym) | 320 | 0 |
| ethereum-sepolia-rpc.publicnode.com (nym) | 204 | 6 |
| This site, to get test gas (nym) | 24 | 0 |
| Zama key files, copied on this site (here) | 4 | 0 |

Without it:

| Server and route | Requests | Failed |
|---|---|---|
| bsc-testnet-rpc.publicnode.com (direct) | 7680 | 0 |
| relayer.testnet.zama.org (direct) | 735 | 0 |
| bsc-testnet.bnbchain.org (direct) | 146 | 0 |
| ethereum-sepolia-rpc.publicnode.com (direct) | 84 | 0 |
| filigrane-nu.vercel.app (direct) | 18 | 0 |
| zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com (direct) | 2 | 0 |

## The guardian does not show that it worries

A program that asks more questions when prices fall says so to whoever counts its packets. The guardian sends the same messages at the same moments, whatever it reads ([how](GUARDIAN.md#one-beat)). From the record of [a real run](../deployments/guardian-97.json), one beat every 60 seconds:

|  | Beats | Messages of fixed size, per beat | Messages to decrypt, per beat |
|---|---|---|---|
| Loan covered | 6 | 9000 to bsc-testnet-rpc.publicnode.com + 6000 to bsc-testnet-rpc.publicnode.com | 3 to 8 |
| After prices fell by 55% | 17 | 9000 to bsc-testnet-rpc.publicnode.com + 6000 to bsc-testnet-rpc.publicnode.com | 4 to 8 |

The fixed messages are the same before and after. The number of messages to decrypt follows the number of checks that everyone can see on the chain, not what they say.

It opened connections to `validator.nymtech.net:443` (Nym's list of nodes) and `exits-nl-27.aurorasky.org:9001` (entry gateway of Nym), and to nothing else. It sent 6 transactions with its own key: [0x5d320eac…](https://testnet.bscscan.com/tx/0x5d320eacbf6bee60866451c1b3e68440a944071b9bc9150b510b8d790e6e1617), [0xa1f82825…](https://testnet.bscscan.com/tx/0xa1f82825cfbfbd8fd10b40587857866d64a4bc13d449f9f2daf3f68ff79e1e5b), [0xbd8fbc8a…](https://testnet.bscscan.com/tx/0xbd8fbc8a4c9c1c3d1adbf7dd64496cb68acb7cd962cbf02927843aefbaa3a6be), [0xbe9db499…](https://testnet.bscscan.com/tx/0xbe9db4997b534f7b358a996089f643255daf885cbe0b87db1265d48772db7f1e), [0x3d229abf…](https://testnet.bscscan.com/tx/0x3d229abfa42c1dcd6fa97f2d20d0fe3463fcf5ca5b1642cc951e1e146306077d), [0x6058c775…](https://testnet.bscscan.com/tx/0x6058c7752ae60bd7d93fe09f697aab394a15f124e8d16a4259a812bff7f0cb90).

## Wallets

A page cannot route what a wallet extension does. We watched MetaMask 13.61.1 on 31 December 2026, in a new Chrome with a public test phrase. It connected to a copy of the site on this computer and showed one of our orders, with test values. Nobody signed it, and no loan was made with MetaMask:

- After the creation of a wallet, it contacts about 38 servers by itself, among them its own (`cx.metamask.io`), Infura, Segment and Sentry.
- When a site connects, it sends the name of that site to `dapp-scanning.api.cx.metamask.io`.
- When a signature is asked, it sends the address of the contract in the message to `security-alerts.api.cx.metamask.io`. For our accounts, that is **the address of the account**.

So with a wallet that only signs, the nodes and the relayer do not see the internet address, but MetaMask can link an internet address to that account. A passkey or a post-quantum account has no such third party.

## Limits

- The entry gateway sees the visitor's address and that it uses Nym. The exit sees which server is called, not the content (HTTPS), and not who calls.
- The nodes and the relayer still read each request: which vault, which account. All the requests of one session leave by the same exit, so a server can link two accounts used in that session.
- Accounts, dates and kinds of operation stay public onchain. This report is about the network, not about addresses onchain.
- A mixnet protects better when many people use it. It does not resist someone who watches the whole network for a long time.
- Some exits do not answer. The page and the guardian then open another tunnel. Nothing ever falls back to a direct connection: if Nym is down, the page waits and says so.
- A socket to port 9001 of any server passes the policy of the page, because the gateways change all the time.
- The times come from one computer and one connection, on two days. Zama's network and the chain take a part of them, the same with and without Nym.

## Do it again

```bash
cd app && npm ci && cd ../scripts && npm ci
npm run report                 # everything, about two hours, with test gas given by the site
npm run report -- write        # only this text, from the raw data
```

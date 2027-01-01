# Filigrane

[![Checks](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml/badge.svg)](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml)

*French for "watermark": hidden in the banknote, yet it proves the note is real.*

**Rival lenders share one collateral vault without seeing each other. Zama hides how much. Nym hides where the questions come from.**

> **Status: live on BSC testnet.** Try it on [filigrane-nu.vercel.app](https://filigrane-nu.vercel.app). The contracts pass their tests and the whole story ran onchain. They are not audited by a professional firm.

## The idea in 2 minutes

A fund borrows from several lenders. Each one holds its own slice of collateral and sees only that slice. **That hurts both sides.**

- **Lenders** discover the total debt when it is too late. Archegos cost its banks [about $10B](https://fortune.com/2021/07/29/credit-suisse-report-archegos-loss-bank-massive-culture-problem/). Three Arrows Capital owed [$3.5B to 27 companies](https://www.theblock.co/post/158169/three-arrows-capital-3ac-creditors-list-3-5-billion-crypto-affidavits).
- **The fund** can lose collateral to one worried lender, even when all its collateral together would cover all its loans. In our backtest, a fund with three separate lenders faces a seizure in **11.5%** of 30-day periods, against **9.1%** with one shared vault. The gain is real and modest: it does not protect against a crash.

Lenders could simply share their books. They won't, because they compete.

**Filigrane puts all the collateral in one vault and keeps every loan encrypted.** The contract adds up amounts that it cannot read, and answers one question: are the lenders covered? If a new loan would break that, no money moves.

**Encryption is only half of the secret.** When prices fall, one lender looks at its loan more often than the others. The servers see it, and that question alone says that this lender is worried. So the page and the lender's own program can send everything through the [Nym mixnet](https://nym.com). The servers no longer see an internet address. That is not enough: a question also names an account, so the page asks the same questions whoever looks, and does not decrypt again by itself. From the journals of the servers, a program that found the worried lender every time now does [no better than chance](SECURITY.md#who-worries).

## The blind tender

A fund asks its lenders for a sum and gives a highest rate, both encrypted. Up to 8 lenders answer with an encrypted amount and an encrypted rate, their money locked. The contract serves the lowest rates first, checks that the collateral covers the whole, lends, and gives the rest back.

- **Each lender earns the rate it asked.** One rate for all would tell everyone the rate of the last one served. The price of that choice: a lender has a reason to ask a little more than its true minimum.
- **All or nothing on the collateral.** If it does not cover the whole sum, nobody lends and nobody is told why.
- **The public** sees who answered and when. Never a rate, an amount or a result. [A tender that lent](https://testnet.bscscan.com/tx/0xc5da6c180f43051c546d431436bc78da0ae32913c56ef48d0138507b6dff072e) and [one that lent nothing](https://testnet.bscscan.com/tx/0xb31ecc6c0c8020f6312e85c0e832d005e6a42dc8c4442fc6e15d52d84b9564c2) look the same: same calls, same number of events. From the same state, they cost the same gas ([test](contracts/test/Tender.t.sol), `test_a_tender_looks_the_same_whatever_its_result`).

With public amounts, lenders would copy the best rate and the fund would show everyone how much it needs.

## Then, for the life of the loan

| What happens | What the vault does | What the public learns |
|---|---|---|
| The fund needs more room | Offers a secret fee. Each first-rank lender votes in secret, and one refusal is enough | Yes or no |
| Prices fall | Tells only the fund and its first-rank lenders if the collateral is short. The fund has a grace period to fix it | Nothing until a lender asks for the proof |
| One loan is late | Sells 1/8, 1/4 or 1/2 of the collateral, if that pays it and the others stay covered. Then it goes on | That a part was sold |
| It cannot recover | Sells everything by sealed bids and pays in a fixed order: first rank, reserve, second rank, then the fund | The total paid to each rank |

Direct loans, second-rank loans with a reserve, secret declarations of outside debt, resale and read-only access are in [docs/FEATURES.md](docs/FEATURES.md).

## Try it in 2 minutes

Open [filigrane-nu.vercel.app](https://filigrane-nu.vercel.app). You need no wallet, no account and no gas.

1. **Look.** On the home page, choose **Lender A**: the Zama network decrypts its loan for you. **The fund** reads everything. Anyone else reads nothing.
2. **Play.** Press **Play the story**. A fund asks three rival lenders for money. You are one of them: choose your rate and offer $40K. The page plays the others. These are real transactions on BSC testnet, sent by throwaway accounts made in the page. It takes about a minute, or five with the private connection on ([measured](docs/COSTS.md#a-visitor)).
3. **Compare.** Switch between **Everyone**, **You**, **Lender B**, **Lender C** and **The fund** to see who can tell which offer was served.
4. **Attack.** On **Attack**, try to read a loan, take the collateral or force a sale, against the live contracts. Then press **Find out who is looking**: this one works, until you turn on the private connection.

## Who asks: the private connection and the guardian

- **On the site, a passkey or a wallet always goes through Nym:** readings, encryption, decryption, transactions, test gas. Only a visitor who looks at the demo starts without it, since there is nobody to hide yet, and one switch turns it on. Nothing falls back to a direct connection by itself. If Nym cannot be reached, the page stops and says so, and going on without it is a choice, for that tab only ([tested](app/test/page.mjs), `door`). The browser itself refuses what would go around ([23 ways out tried for real](app/test/leaks.mjs)).
- **Accounts that sign without sending.** A normal wallet sends its transactions through its own servers. Here, a wallet or a passkey signs an order, the page carries it through Nym, and any address pays the gas ([SignedAccount.sol](contracts/src/account/SignedAccount.sol)). The passkey is checked by BNB Chain itself, at the P-256 precompile `0x100`.
- **The guardian** is a program that a lender runs at home. It writes to the lender's page [through the mixnet, from end to end](docs/GUARDIAN.md#its-letters-to-your-page), with letters that are all alike, so no mail or bot learns about a problem. It watches one vault day and night, with the same messages at the same moments whether all is well or not. Its key can ask for a verdict and collect a payment, never lend or transfer. On BSC testnet, prices fell and [it did the rest alone, through Nym](docs/ROUTING-REPORT.md#the-guardian-does-not-show-that-it-worries) ([how it works](docs/GUARDIAN.md)).

**What it costs in time.** Medians of ten on the public site. The first line was measured on 1 January 2027, the others on 31 December 2026, on the contracts of that day ([all the times](docs/ROUTING-REPORT.md#time)):

| | Direct | Through Nym |
|---|---|---|
| Open the page and read the first vault | 0.4 s | 15 s |
| Decrypt my loan | 2.8 s | 11 s |
| Lend | 24 s | 90 s |
| Answer a tender | 18 s | 86 s |

On the demo vaults, a vote is open for ten minutes, and ends as soon as every lender has voted. A missing vote is a no.

Every connection, with its route and its reason: [docs/ROUTING-REPORT.md](docs/ROUTING-REPORT.md).

## The judging questions

| | Answer | Where to check |
|---|---|---|
| **Use case** | Rival lenders share one collateral and compete for a loan without a middleman who reads every book. With public amounts, no lender would join | [The idea](#the-idea-in-2-minutes) |
| **Confidentiality** | Amounts, rates, votes, bids and declarations stay encrypted. A refused loan looks like an accepted one: same status, same events, 140 gas apart on 1.68M. The amount does not change the gas either ([measured from zero to the largest](docs/COSTS.md#does-the-gas-tell-the-amount)) | [who can see what](#would-it-break-if-the-data-were-public), [a refused loan](https://testnet.bscscan.com/tx/0xf89daa05a861d32fe2a8e57c999f7d05c7783d36f548acafc5f32b9315bda845) and [the same one accepted](https://testnet.bscscan.com/tx/0xd80ab04035b0f68503e4619c9a4abd5315489546b7d1efd7bc95b8de19fb9e14) |
| **Network privacy** | A passkey or a wallet always goes through Nym, and so does the guardian. Every direct connection that remains is listed with its reason | [routing report](docs/ROUTING-REPORT.md), [the guardian](docs/GUARDIAN.md) |
| **End to end** | Tenders, loans, votes, late payments, sealed sales and payouts, all from the site | [the story onchain](#proof-that-it-runs), [every feature](docs/FEATURES.md) |
| **Experience** | A first loan without wallet, account or gas. Amounts are typed and read in dollars | [Play the story](https://filigrane-nu.vercel.app/#play) |
| **Mainnet readiness** | 408 contract tests, which see 1,345 of the 1,368 mistakes we made on purpose ([the others change nothing](docs/MUTATION.md)), run again with everyone on a post-quantum account and on an account that only signs, each known attack has one, random sequences checked against a plain copy of the rules, measured limits | [SECURITY.md](SECURITY.md), [docs/SPEC.md](docs/SPEC.md), [path to mainnet](#path-to-mainnet) |

## Proof that it runs

**The story onchain** (201 real transactions, all in [deployments/story-97.json](deployments/story-97.json)): [a secret offer](https://testnet.bscscan.com/tx/0x1fc0c7807ce1bede8ae0b97476442fd6e2c0d3ec5f87ab3338c0259587b9f6e2), [the count that chooses and lends](https://testnet.bscscan.com/tx/0xc5da6c180f43051c546d431436bc78da0ae32913c56ef48d0138507b6dff072e), [a loan above the limit moves nothing](https://testnet.bscscan.com/tx/0xf89daa05a861d32fe2a8e57c999f7d05c7783d36f548acafc5f32b9315bda845), [five secret votes accept it](https://testnet.bscscan.com/tx/0x9491e1dc05df09a3db19039aa4e6627dc89872a9068ee5e96fb82b493bd09411), [a sealed bid](https://testnet.bscscan.com/tx/0x1a8db2bad98f3be8ca06f0e70feed6ee6a6c7ccf0594cc67c76778a97fe58124), [the payout by rank](https://testnet.bscscan.com/tx/0xa1a15bad23a700468f12682a6522c1407cba33bf86cadc012be5e329a5aec66e).

**One tender, three kinds of account, all through Nym.** On the public site, a fund asked for $30K at 5% at most. Three lenders offered $10K each: [a passkey at 2%](https://testnet.bscscan.com/tx/0xd56d63e82b44f8c133b267de54b05e74aa4dc351dae257761e4fd5286d7de32c), [a post-quantum account at 3%](https://testnet.bscscan.com/tx/0x9c5bc3c2d5151c4639d7f5840a272814f48354a4374d56d540f4f411e9d5cbc7) and [a wallet that only signs at 4%](https://testnet.bscscan.com/tx/0x120263a0f6fd96ba4a0156a597af0ae986cf0bad7db31e4aaa3c303951511db7). The passkey and the wallet started in a new browser without Nym: the page turned it on by itself before it opened the account. Each lender was served, then decrypted its own loan. With Nym on, no request to another server left the three browsers directly ([all 12 transactions](deployments/tender-97.json), on the contracts of 31 December 2026, which the site used that day).

**A lost key, for real.** The recovery key of a post-quantum account put a new key in its place: [asked](https://testnet.bscscan.com/tx/0xb449a118c24de7785fc3bf8a2ecfc6c4d1e85ea9a76fb9dd20952c3e31ec04c6), [done five minutes later](https://testnet.bscscan.com/tx/0x9c5753bc49c17470fbfb8b90ada2c5e03cd21683ba74c74ffb531a93d51ac3dd), and another request [cancelled by the present key](https://testnet.bscscan.com/tx/0xfc50b330b9d6291936b499a0aae864703b4224a11715449ff1df5c2cced38f9a) ([all the transactions](deployments/recovery-97.json), for the fund and the lender accounts of one person).

**Example** ([tested](contracts/test/Limits.t.sol), `test_readme_example`): five lenders share a vault and an outside lender adds 50. Prices drop 35%: the reserve holds and nothing is sold. Prices drop 50%: the vault sells, all five first-rank lenders are repaid in full, and the outside lender loses 45 of its 50. No lender ever saw another's loan.

## Would it break if the data were public?

Yes. Lenders would see each other's book and rates, and traders could target the fund's liquidation price.

| | Can see |
|---|---|
| **Lender** | its own loan and its own offer. In first rank, also whether that rank is covered |
| **Fund** | its collateral, its own debts, and what each lender declared about it. Never an offer that was not served |
| **Invited bidder** | what is for sale, only during a sale |
| **Viewer** | what one lender or the fund lets it read, until a date. It cannot act |
| **Public** | addresses, votes cast (not their content), yes/no results, and totals per rank after a full sale |

## Why FHE, and why onchain

- **FHE:** the contract must compare and add up secrets from rivals who don't trust each other. A ZK proof alone doesn't do that.
- **Onchain:** a loan and its claim are created in the same transaction, and nobody can renegotiate the payout order in a crisis. No agent sees everything.
- **For the long term:** a chain keeps everything, and an account keeps the right to decrypt its old amounts. A lender or a fund can hold that right with an ML-DSA-65 key instead of an ordinary one, checked by BNB Chain at `0x71` ([a loan read that way](https://testnet.bscscan.com/tx/0x0fbcfa87e04e7e2af760eb19fcf0b05cb1b918ac61929a1d9e5840aadeef45ec), on the contracts of 27 December 2026, [limits](SECURITY.md#post-quantum-accounts)).

**Why these three.** BNB Chain's [privacy white paper](https://bnbchain.ghost.io/content/files/2026/12/1207_BNB_Chain_Privacy_Whitepaper.pdf) of December 2026, "Public Settlement, Private Books", lists the Zama Protocol for computing on encrypted amounts and Nym for hiding internet addresses (pages 8 and 9). Filigrane puts both in one product: the chain settles in public, and each lender keeps its book. Every function used, with its file and its proof, and what we left out and why: [docs/STACKS.md](docs/STACKS.md).

**Built with Zama:** ERC-7984 confidential tokens, `FHE.select` for all-or-nothing loans and for the order of the offers, `FHE.mulDiv` for encrypted fees and payouts, per-user decryption, ERC-1271 permissions for contract accounts, and KMS-verified public results.

**Built with BNB Chain:** the P-256 precompile at `0x100` checks passkeys and the ML-DSA-65 one at `0x71` checks post-quantum keys, so no server vouches for a signature. If that key is lost, a recovery key of another family, SLH-DSA at `0x72`, can ask for a new one after a delay, and any order of the present key cancels it ([tests](contracts/test/Recovery.t.sol), [how](docs/DESIGN.md#8-recovery-of-a-post-quantum-account)). Prices come from Chainlink on BNB Smart Chain. Accounts that only sign let any address carry an order and pay its gas.

**Built with Nym:** `nym-client-wasm` carries the letters of the guardian, answered with SURBs so that it never learns where the page is ([letters.mjs](app/test/letters.mjs)). `mix-fetch` carries every request of the page and of the guardian, and a content security policy on the page and a connection filter in Node refuse what would go around it.

## What it does not solve

- Hidden debt stays hidden if a lender declares too little, or if a lender and the fund lie together.
- A fund with friendly lenders can learn, tender after tender, that the lowest rate is above what its friend asked. To learn it exactly, it has to borrow from that lender.
- A fund can add friendly lenders to help guess who refused an exception. They can never force a yes.
- Friends of the fund with older loans can delay an honest late lender, by about a day each.
- The bidders of a partial sale read what is for sale, so they can guess what the vault still holds.
- An outside lender is not protected if the fund lends to itself through friends at the same rank.
- Accounts and dates are public onchain. Nym hides where a request comes from, not which account it is about: a lender reads each new answer on coverage without giving its name, but the servers still see that somebody looks at this vault, and the first visit in a browser names the account ([measured](SECURITY.md#who-worries)). A wallet extension can still contact its own servers.
- Asset prices come from Chainlink, which must be trusted.

All known limits are in [SECURITY.md](SECURITY.md).

## Path to mainnet

**Ready.** The contracts pick the Zama Protocol addresses from the chain, BNB Smart Chain mainnet included ([`ZamaBscConfig`](contracts/src/FiligraneVault.sol)). The standard factory has no test shock on its prices. Every vault call is measured against the HCU limits, once with every seat taken ([test](contracts/test/Limits.t.sol)).

**Still needed, in this order:**

1. An independent audit. None has been made.
2. A pilot with one fund and its real lenders, to set the ratios and the delays.
3. The opening of the Zama Protocol on BNB Smart Chain mainnet, [planned for 2027](https://theblock.co/news/ecosystems/2026-12-15-zama-expands-beyond-ethereum-with-confidential-tokens-bnb-chain-targets-2027-mainnet-launch-455300), and a confidential dollar there. On 25 December 2026, the [official registry](https://github.com/zama-ai/protocol-registry) listed none on that chain. `npm run preflight` in `scripts` reads the chain and says what is there and what is missing ([docs/MAINNET.md](docs/MAINNET.md)).
4. The passkey account that the chain checks, with a second passkey as a backup, as the only one offered. The throwaway accounts are for tests.
5. A [relayer API key](https://docs.zama.org/protocol/sdk/guides/relayer-api-keys.md) kept on a server, never in the page, and a paid RPC endpoint.
6. Several independent operators for the public steps. Anyone can already run them.

## Run it

You need [Foundry](https://getfoundry.sh), Node.js 22.18 or later, and Python 3.

```bash
cd contracts
forge soldeer install
forge test --isolate                    # --isolate measures the HCU limits per transaction
python3 -I ../research/backtest.py      # reproduces the figures above
```

The whole story, with real transactions on a local node:

```bash
anvil --hardfork osaka                  # in another terminal. It checks passkeys as BNB Chain does
cd contracts
export CHAIN_ID=31337 TESTNET_MNEMONIC="test test test test test test test test test test test junk"
forge script script/LocalStack.s.sol    # Zama Protocol, cleartext test version
cast rpc anvil_setCode 0x7109709ECfa91a80626fF3989D68f67F5b1DD12D 0x425f525a6020524460405260605f205f5260205ff3   # that version asks Foundry's test address for its random numbers: 21 bytes that answer one
forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
cd ../scripts && npm ci
npm run export -- 31337
npm run story
```

To fill the site on that node, `npm run seed` in `scripts`, then `npm ci && node build.mjs 31337` in `app`, and serve `app/dist`.

On BSC testnet, `npm run keys` creates a test key in `.env` and prints the address to fund. `npm run seed` then fills the demo factory with an open vault, votes, offers and a sale, and can run again at any time. `npm run crank` does the steps that anyone can do, for every vault. `npm run keep` does both without end, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

| BSC testnet | |
|---|---|
| Demo factory, used by the site: delays of a few minutes, Chainlink prices with a public test shock | [`0xde040966470bf7c6acdd0f76131dd25ad9c68395`](https://testnet.bscscan.com/address/0xde040966470bf7c6acdd0f76131dd25ad9c68395) |
| Standard factory: raw Chainlink prices, one day to vote | [`0xbacd07702877d9f3a685340fd2d8468c15510191`](https://testnet.bscscan.com/address/0xbacd07702877d9f3a685340fd2d8468c15510191) |

## Find your way

| | |
|---|---|
| [docs/FEATURES.md](docs/FEATURES.md) | every feature, with the page and the button |
| [docs/STACKS.md](docs/STACKS.md) | what we use of Zama, Nym and BNB Chain, and what we left out |
| [docs/SPEC.md](docs/SPEC.md) | rules, design decisions, limits |
| [docs/FRONT.md](docs/FRONT.md) | everything needed to build a front |
| [SECURITY.md](SECURITY.md) | attacks closed, with their tests, and known limits |
| [contracts/](contracts) | contracts, tests, deployment |
| [docs/CONTRACTS.md](docs/CONTRACTS.md) | verified contracts on BSC testnet |
| [docs/MAINNET.md](docs/MAINNET.md) | is mainnet ready, and what to do when something fails |
| [docs/SLITHER.md](docs/SLITHER.md) | static analysis, finding by finding |
| [docs/MUTATION.md](docs/MUTATION.md) | do the tests see a mistake: the contracts broken on purpose, 1,372 times |
| [docs/DESIGN.md](docs/DESIGN.md) | attacks listed before the code, and what the reviews changed |
| [docs/PRIVATE-CONNECTION.md](docs/PRIVATE-CONNECTION.md) | how the site hides who is looking |
| [docs/ROUTING-REPORT.md](docs/ROUTING-REPORT.md) | every connection, measured: `npm run report` in `scripts` makes it again |
| [docs/GUARDIAN.md](docs/GUARDIAN.md) | the program that watches a loan from the lender's home |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | the server that keeps the demo alive |
| [docs/COSTS.md](docs/COSTS.md) | gas and cost of each action |
| [scripts/](scripts) | keys, crank, end-to-end story, seed, server |
| [app/](app) | the site |
| [deployments/97.json](deployments/97.json) | every address on BSC testnet |

*Backtest: BTC, ETH and BNB in equal parts for every lender, Chainlink prices on BNB Chain, June 2021 to December 2026, three loans made ten days apart, each at 60% loan-to-value, seizure at 85%.*

[MIT licence](LICENSE).

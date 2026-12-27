# Filigrane

[![Checks](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml/badge.svg)](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml)

*French for "watermark": hidden in the banknote, yet it proves the note is real.*

**One encrypted collateral vault that rival lenders can share without seeing each other.**

> **Status: live on BSC testnet.** Try it on [filigrane-nu.vercel.app](https://filigrane-nu.vercel.app). The contracts pass their tests and the whole story ran onchain. They are not audited by a professional firm.

## The idea in 2 minutes

A fund borrows from several lenders. Today, each lender holds its own slice of collateral and sees only that slice.

**That hurts both sides.**

- **Lenders** discover the total debt when it is too late. Archegos cost its banks [about $10B](https://fortune.com/2021/07/29/credit-suisse-report-archegos-loss-bank-massive-culture-problem/). Three Arrows Capital owed [$3.5B to 27 companies](https://www.theblock.co/post/158169/three-arrows-capital-3ac-creditors-list-3-5-billion-crypto-affidavits).
- **The fund** can lose collateral to one worried lender, even when all its collateral together would cover all its loans. In our backtest, a fund with three separate lenders faces a seizure in **11.5%** of 30-day periods, against **9.1%** with one shared vault. The gain is real and modest: it does not protect against a crash.

Lenders could simply share their books. They won't, because they compete.

**Filigrane puts all the collateral in one vault and keeps every loan encrypted.** The contract adds up amounts that it cannot read, and answers one question: are the lenders covered? If a new loan would break that, no money moves.

| What happens | What the vault does | What the public learns |
|---|---|---|
| The fund wants a loan | Lends only if first-rank lenders stay covered | That someone tried, not the amount or the answer |
| It also borrows elsewhere | Each lender can declare that debt in secret and set a maximum. Above it, its next loan is refused | That a declaration exists |
| It needs more room | Offers a secret fee. Each first-rank lender votes in secret, and one refusal is enough | Yes or no |
| Prices fall | Tells only the fund and its first-rank lenders if the collateral is short. The fund has a grace period to fix it | Nothing until a lender asks for the proof |
| One loan is late | Sells 1/8, 1/4 or 1/2 of the collateral, if that pays it and the others stay covered. Then it goes on | That a part was sold |
| It cannot recover | Sells everything by sealed bids and pays in a fixed order: first rank, reserve, second rank, then the fund | The total paid to each rank |

A lender from outside the vault can also register its loan: it gets second rank on the collateral, and 20% of that loan stays inside as a safety reserve.

## Try it in 2 minutes

Open [filigrane-nu.vercel.app](https://filigrane-nu.vercel.app). You need no wallet, no account and no gas.

1. **Look.** On the home page, choose **Lender A**: the Zama network decrypts its loan for you. Press **Try to read it** next to Lender B's loan: the network refuses. **The fund** reads everything.
2. **Play.** Press **Play the story**. You pledge collateral as the fund, lend as Lender A, then try to lend as its rival, Lender B. These are real transactions on BSC testnet, sent by throwaway accounts made in the page. It takes about a minute ([measured](docs/COSTS.md#a-visitor)).
3. **Compare.** Lender B was refused. Switch between **Everyone**, **Lender A**, **Lender B** and **The fund** to see who can tell. Onchain, both loans look alike.
4. **Attack.** On **Attack**, try to read a loan, take the collateral or force a sale. Every attempt runs against the live contracts.

## Then test every feature

Press **Go on with this vault** at the end of the story, or press **Lender** or **Fund** at the top. **Start now** makes accounts that last as long as the tab. A passkey lets you come back to them. Either way you get both seats, and test money is free. Switch seats at the top of the page. Amounts are in thousands of dollars. Follow this order:

| Feature | Seat and page | What to do |
|---|---|---|
| **Open a vault** | Fund, Borrow | **Create my vault**, then **Deposit** 100 of BTC |
| **Get a loan** | Fund, Borrow, then Lender, Lend | **New loan offer** to yourself: first rank, 60 days. Switch seat and lend 10 |
| **Refused loan** | Same | Send another offer and try to lend 200. Nothing moves, and only the two of you know |
| **Private check** | Lender, Positions | **Check the coverage**. Only the fund and first-rank lenders read the answer |
| **Secret debt limit** | Lender, Positions, Debt | Set the maximum to 5 and press **Declare in secret**. You already lent 10, so your next loan is refused. Then press **Remove it** |
| **Secret vote** | Fund, Borrow, then Lender, Positions | **Ask for an exception**. The page adds three test lenders in one or two minutes. Ask the lenders, switch seat, give the last vote and press **Publish the result** |
| **Late loan, partial sale** | Fund, Borrow, then Lender | Offer a second-rank loan of 4 minutes and lend 10. Wait for the due date and 3 more minutes. In Positions, choose that loan, then Problem, and press **Prove that it is unpaid** |
| **Sealed auction** | Lender, Auctions | Invite yourself and bid. After 5 minutes, press **Publish it now** if the result is not there yet. The late loan is paid and the vault goes on |
| **Full sale** | Same pages, with new accounts | Deposit 100, then lend 60 in first rank for 4 minutes and leave it unpaid. A part would not be enough, so everything is sold. Collect your money in Positions |
| **Read-only access** | Any seat, Activity | **Give a read-only access** to an auditor's address, until a date. A minute later, the auditor presses **Open one I received**, then **Fund** at the top to see the vault. It can read and never act |
| **Resale of a loan** | Lender, Positions, Sell | Sell a second-rank loan at a secret price. The buyer must be another second-rank lender of this vault, with a loan that ends the same day, so this one needs a second person: the fund sends an offer to the lender address of each of you |
| **Post-quantum account** | Any seat, when you open an account | **Post-quantum account**, then the same steps as above. Its signatures are made to resist quantum computers ([what that covers](SECURITY.md#post-quantum-accounts)) |
| **Hidden visitor** | Attack | **Find out who is looking**, then turn on the [private connection](docs/PRIVATE-CONNECTION.md), which takes about a minute to open, and look again |

The waiting times are those of the demo. The standard vaults give the fund a full day. A normal wallet works too, with your own test gas.

## The five judging questions

| | Answer | Where to check |
|---|---|---|
| **Use case** | Rival lenders share one collateral without a middleman who reads every book. With public amounts, no lender would join | [The idea](#the-idea-in-2-minutes) |
| **Confidentiality** | Amounts, rates, votes, bids and declarations stay encrypted. A refused loan looks like an accepted one: same status, same events, 128 gas apart on 1.67M. The amount does not change the gas either ([measured from zero to the largest](docs/COSTS.md#does-the-gas-tell-the-amount)) | [who can see what](#would-it-break-if-the-data-were-public), [a refused loan](https://testnet.bscscan.com/tx/0xdaa0f5d95da25b43a3a19ea895bfb47714a2aaf28b7345d946206ee2c4f9fef0) and [the same one accepted](https://testnet.bscscan.com/tx/0x34f95395a671bcdca149bdfcd64a55528aa76bb587df8646c627d9731e803752) |
| **End to end** | Loans, votes, outside debt, late payments, sealed sales and payouts, all from the site | [the story onchain](#proof-that-it-runs), [every feature](#then-test-every-feature) |
| **Experience** | A first loan without wallet, account or gas. Amounts are typed and read in dollars | [Play the story](https://filigrane-nu.vercel.app/#play) |
| **Mainnet readiness** | 203 contract tests, each known attack has one, random sequences checked against a plain copy of the rules, measured limits | [SECURITY.md](SECURITY.md), [docs/SPEC.md](docs/SPEC.md), [path to mainnet](#path-to-mainnet) |

## Proof that it runs

**Example** ([tested](contracts/test/Limits.t.sol), `test_readme_example`): five lenders share a vault and an outside lender adds 50. Prices drop 35%: the reserve holds and nothing is sold. Prices drop 50%: the vault sells, all five first-rank lenders are repaid in full, and the outside lender loses 45 of its 50. No lender ever saw another's loan.

**The same story onchain** (173 real transactions, all in [deployments/story-97.json](deployments/story-97.json)): [a loan above the limit moves nothing](https://testnet.bscscan.com/tx/0xdaa0f5d95da25b43a3a19ea895bfb47714a2aaf28b7345d946206ee2c4f9fef0), [five secret votes accept it](https://testnet.bscscan.com/tx/0xb3f5649f772a44a7cc9b57701849e717cde7b0e6000813e5e399235bd8ce4af6), [the reserve holds a fall](https://testnet.bscscan.com/tx/0x7b0e4d4fabc8c3735c57d052ad59e635be68c817606c4689ba00ff17c4927e94), [a sealed bid](https://testnet.bscscan.com/tx/0xf409c5d7ed0e215f0e016a8aadfb4b9afce71db4f4295236def654c8f72e35e6), [the payout by rank](https://testnet.bscscan.com/tx/0xc7332fa0513b6b55e9c7b54a7e7ce9b69b8bb67f5a44d0b743be92a295856282).

## Would it break if the data were public?

Yes. Lenders would see each other's book, and traders could target the fund's liquidation price.

| | Can see |
|---|---|
| **Lender** | its own loan. In first rank, also whether that rank is covered |
| **Fund** | its collateral, its own debts, and what each lender declared about it |
| **Invited bidder** | what is for sale, only during a sale |
| **Viewer** | what one lender or the fund lets it read, until a date. It cannot act |
| **Public** | addresses, votes cast (not their content), yes/no results, and totals per rank after a full sale |

## Why FHE, and why onchain

- **FHE:** the contract must add up secrets from rivals who don't trust each other. A ZK proof alone doesn't do that.
- **Onchain:** a loan and its claim are created in the same transaction, and nobody can renegotiate the payout order in a crisis. No agent sees everything.
- **For the long term:** a chain keeps everything, and an account keeps the right to decrypt its old amounts. A lender or a fund can hold that right with an ML-DSA-65 key instead of an ordinary one ([a loan read that way](https://testnet.bscscan.com/tx/0x0fbcfa87e04e7e2af760eb19fcf0b05cb1b918ac61929a1d9e5840aadeef45ec), [limits](SECURITY.md#post-quantum-accounts)).

**Built with Zama:** ERC-7984 confidential tokens, `FHE.select` for all-or-nothing loans, `FHE.mulDiv` for encrypted fees, per-user decryption, and KMS-verified public results.

## What it does not solve

- Hidden debt stays hidden if a lender declares too little, or if a lender and the fund lie together.
- A fund can add friendly lenders to help guess who refused an exception. They can never force a yes.
- Friends of the fund with older loans can delay an honest late lender, by about a day each.
- The bidders of a partial sale read what is for sale, so they can guess what the vault still holds.
- An outside lender is not protected if the fund lends to itself through friends at the same rank.
- Asset prices come from Chainlink, which must be trusted.

All known limits are in [SECURITY.md](SECURITY.md).

## Path to mainnet

**Ready.** The contracts pick the Zama Protocol addresses from the chain, BNB Smart Chain mainnet included ([`ZamaBscConfig`](contracts/src/FiligraneVault.sol)). The standard factory has no test shock on its prices. Every vault call is measured against the HCU limits, once with every seat taken ([test](contracts/test/Limits.t.sol)).

**Still needed, in this order:**

1. An independent audit. None has been made.
2. A pilot with one fund and its real lenders, to set the ratios and the delays.
3. The opening of the Zama Protocol on BNB Smart Chain mainnet, [planned for 2027](https://theblock.co/news/ecosystems/2026-12-15-zama-expands-beyond-ethereum-with-confidential-tokens-bnb-chain-targets-2027-mainnet-launch-455300), and a confidential dollar there. On 25 December 2026, the [official registry](https://github.com/zama-ai/protocol-registry) listed none on that chain. `npm run preflight` in `scripts` reads the chain and says what is there and what is missing ([docs/MAINNET.md](docs/MAINNET.md)).
4. Passkey accounts as smart accounts, with a way to recover them. Today the page holds the key in memory while it is open.
5. A [relayer API key](https://docs.zama.org/protocol/sdk/guides/relayer-api-keys.md) kept on a server, never in the page, and a paid RPC endpoint.
6. Several independent operators for the public steps. Anyone can already run them.

## Run it

You need [Foundry](https://getfoundry.sh), Node.js 22 or later, and Python 3.

```bash
cd contracts
forge soldeer install
forge test --isolate                    # --isolate measures the HCU limits per transaction
python3 -I ../research/backtest.py      # reproduces the figures above
```

The whole story, with real transactions on a local node:

```bash
anvil                                   # in another terminal
cd contracts
export CHAIN_ID=31337 TESTNET_MNEMONIC="test test test test test test test test test test test junk"
forge script script/LocalStack.s.sol    # Zama Protocol, cleartext test version
cast rpc anvil_setCode 0x7109709ECfa91a80626fF3989D68f67F5b1DD12D 0x00   # that version calls Foundry's test address
forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
cd ../scripts && npm ci
npm run export -- 31337
npm run story
```

To fill the site on that node, `npm run seed` in `scripts`, then `npm ci && node build.mjs 31337` in `app`, and serve `app/dist`.

On BSC testnet, `npm run keys` creates a test key in `.env` and prints the address to fund. `npm run seed` then fills the demo factory with an open vault, votes, offers and a sale, and can run again at any time. `npm run crank` does the steps that anyone can do, for every vault. `npm run keep` does both without end, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

| BSC testnet | |
|---|---|
| Demo factory, used by the site: delays of a few minutes, Chainlink prices with a public test shock | [`0x0014eabe50d3a81f99b023d32a0b18dd17f2649c`](https://testnet.bscscan.com/address/0x0014eabe50d3a81f99b023d32a0b18dd17f2649c) |
| Standard factory: raw Chainlink prices, one day to vote | [`0xebfb985949cdc39e21693e95ee501c9456737350`](https://testnet.bscscan.com/address/0xebfb985949cdc39e21693e95ee501c9456737350) |

## Find your way

| | |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | rules, design decisions, limits |
| [docs/FRONT.md](docs/FRONT.md) | everything needed to build a front |
| [SECURITY.md](SECURITY.md) | attacks closed, with their tests, and known limits |
| [contracts/](contracts) | contracts, tests, deployment |
| [docs/CONTRACTS.md](docs/CONTRACTS.md) | verified contracts on BSC testnet |
| [docs/MAINNET.md](docs/MAINNET.md) | is mainnet ready, and what to do when something fails |
| [docs/SLITHER.md](docs/SLITHER.md) | static analysis, finding by finding |
| [docs/DESIGN.md](docs/DESIGN.md) | attacks listed before the code, and what the reviews changed |
| [docs/PRIVATE-CONNECTION.md](docs/PRIVATE-CONNECTION.md) | how the site hides who is looking |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | the server that keeps the demo alive |
| [docs/COSTS.md](docs/COSTS.md) | gas and cost of each action |
| [scripts/](scripts) | keys, crank, end-to-end story, seed, server |
| [app/](app) | the site |
| [deployments/97.json](deployments/97.json) | every address on BSC testnet |

*Backtest: BTC, ETH and BNB in equal parts for every lender, Chainlink prices on BNB Chain, June 2021 to December 2026, three loans made ten days apart, each at 60% loan-to-value, seizure at 85%.*

[MIT licence](LICENSE).

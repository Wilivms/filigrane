# Filigrane

[![Checks](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml/badge.svg)](https://github.com/Wilivms/filigrane/actions/workflows/checks.yml)

*French for "watermark": hidden in the banknote, yet it proves the note is real.*

**One encrypted collateral vault that rival lenders can share without seeing each other.**

> **Status: live on BSC testnet.** Try it on [filigrane-nu.vercel.app](https://filigrane-nu.vercel.app). The contracts pass their tests and the whole story ran onchain. They are not audited by a professional firm.

## The problem

A fund borrows from several lenders. Each holds its own slice of collateral, and none sees the full picture.

- **Lenders get hurt.** Three Arrows Capital owed [$3.5B to 27 companies](https://www.theblock.co/post/158169/three-arrows-capital-3ac-creditors-list-3-5-billion-crypto-affidavits). Archegos cost its banks [about $10B](https://fortune.com/2021/07/29/credit-suisse-report-archegos-loss-bank-massive-culture-problem/).
- **Borrowers get hurt too.** Each new loan needs its own slice of collateral. After a fall, the newest slice is short while the older ones still have room, so one lender seizes although the whole would hold. In our backtest, that happens to a fund with three separate lenders in **11.5%** of 30-day periods, against **9.1%** with one shared vault. The gain is real and modest: the vault protects against a badly placed slice, not against a crash.

Sharing the data would fix this, but no lender wants to show its book to competitors.

## The solution

All the collateral sits in one vault. The contract does the math on encrypted amounts.

1. **Borrow.** Each loan has an encrypted interest and a due date. It goes through only if first-rank lenders stay covered. Otherwise, no money moves.
2. **Declare outside debt.** An outside lender who registers a new loan gets second rank on the collateral. 20% of that loan stays in the vault as a safety reserve.
3. **Ask for an exception.** The fund offers an encrypted fee to borrow up to about 11% more. Each lender secretly sets its minimum. Only yes or no comes out.
4. **Survive a crash.** The reserve delays a forced sale. If it isn't enough, or if a due date is missed, sealed bids open and the contract pays everyone in a fixed order.

**Example** ([tested](contracts/test/Limits.t.sol), `test_readme_example`): five lenders share a vault and an outside lender adds 50. Prices drop 35%: the reserve holds and nothing is sold. Prices drop 50%: the vault sells, all five first-rank lenders are repaid in full, and the outside lender loses 45 of its 50. No lender ever saw another's loan.

**The same story onchain** (113 real transactions, all in [deployments/story-97.json](deployments/story-97.json)): [a loan above the limit moves nothing](https://testnet.bscscan.com/tx/0xe0212e3f52739c7da76c5f22b8ae232f7a021d6b9e3654d84229ba574bd62bef), [five secret votes accept it](https://testnet.bscscan.com/tx/0xd5bcaec0bf0333e7bf53200ef75e30c96c8a2dee14eb1e5cfd2181487ac4958b), [the reserve holds a fall](https://testnet.bscscan.com/tx/0x42f2c83fe32171435c005dc3535f8b3c171bb2ff085141fe4ba36ea4eef4a135), [a sealed bid](https://testnet.bscscan.com/tx/0x2ea7d163a9e87363f70ba8a03e29e0e5fc6ed7b3115a5adf579043402c9687e5), [the payout by rank](https://testnet.bscscan.com/tx/0x0f1886256830c132fd02727ddfe5e2e91958bfdc15d6281f3852df0c2a40c335).

## Would it break if the data were public?

Yes. Lenders would see each other's book, and traders could target the fund's liquidation price.

| | Can see |
|---|---|
| **Lender** | its own loan, and whether first-rank lenders are covered |
| **Fund** | its collateral and its own debts |
| **Invited bidder** | the collateral, only at default |
| **Public** | addresses, votes cast (not their content), yes/no results, and totals per rank at default |

## Why FHE, and why onchain

- **FHE:** the contract must add up secrets from rivals who don't trust each other. A ZK proof alone doesn't do that.
- **Onchain:** a loan and its claim are created in the same transaction, and nobody can renegotiate the payout order in a crisis. No agent sees everything.

**Built with Zama:** ERC-7984 confidential tokens, `FHE.select` for all-or-nothing loans, `FHE.mulDiv` for encrypted fees, per-user decryption, and KMS-verified public results.

## Try it alone, in a few minutes

Press **Lender** or **Fund** on the site and create an account with a passkey. There is nothing to install, and test money is included. One passkey gives two accounts, so one person can play the whole story:

1. **Fund:** open a vault, deposit collateral, send an offer to your own lender account. Choose a term of a few minutes.
2. **Lender:** accept it. Once the due date has passed, prove it, open the sale, bid, and collect your share.
3. **Vote:** with a loan that is not due yet, ask for an exception from the fund. The page adds three test lenders that vote yes. Your own vote is the last one: refuse, and see that the fund only learns "no".

A normal wallet works too. The [Attack page](https://filigrane-nu.vercel.app/#attack) lets anyone try to break in.

## Who is looking stays private too

Encryption hides the amounts, not the visitor. The servers that answer a site see the internet address of a lender and the vaults it asks about. With the **private connection** on, every request of the page goes through the [Nym mixnet](https://nym.com): chain readings, encryption, decryption, and the transactions of a passkey account.

- **Nothing falls back.** If the mixnet is down, requests fail. A content security policy also makes the browser refuse any direct connection to these servers.
- **Check it yourself.** The Attack page shows the address a server sees, the route of every request, and the time each kind takes.
- **Limits:** a browser wallet sends its own transactions outside it, and the site's host still sees who opens the page. See [SECURITY.md](SECURITY.md).

## What it does not solve

- We can't see debt that a fund hides. Declaring it is worthwhile for the lender, but the fund has to agree. A vault can also assume a hidden minimum for each asset; on testnet this setting is zero.
- A fund can add friendly lenders to help guess who refused an exception. They can never force a yes.
- One proven missed payment sells the whole collateral, even if the fund is solvent. What is left goes back to the fund, in cash.
- A proven shortfall is public before the grace period ends, so traders learn that the fund is in trouble.
- An outside lender is not protected if the fund lends to itself through friends at the same rank.
- Asset prices come from Chainlink, which must be trusted.

All known limits are in [SECURITY.md](SECURITY.md).

## Path to mainnet

**Ready.** The contracts pick the Zama Protocol addresses from the chain, BNB Smart Chain mainnet included ([`ZamaBscConfig`](contracts/src/FiligraneVault.sol)). The standard factory has no test shock on its prices. Every vault call is measured against the HCU limits, once with every seat taken ([test](contracts/test/Limits.t.sol)).

**Still needed, in this order:**

1. An independent audit. None has been made.
2. A pilot with one fund and its real lenders, to set the ratios and the delays.
3. The opening of the Zama Protocol on BNB Smart Chain mainnet, [planned for 2027](https://theblock.co/news/ecosystems/2026-12-15-zama-expands-beyond-ethereum-with-confidential-tokens-bnb-chain-targets-2027-mainnet-launch-455300), and a confidential dollar there. On 25 December 2026, the [official registry](https://github.com/zama-ai/protocol-registry) listed none on that chain.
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

On BSC testnet, `npm run keys` creates a test key in `.env` and prints the address to fund. `npm run seed` then fills the demo factory with an open vault, votes, offers and a sale, and can run again at any time. `npm run crank` does the steps that anyone can do, for every vault. `npm run keep` does both without end, see [docs/OPERATIONS.md](docs/OPERATIONS.md).

| BSC testnet | |
|---|---|
| Demo factory, used by the site: delays of a few minutes, Chainlink prices with a public test shock | [`0xa3e8129a2d52ac58496b4b595a59e96145ddae73`](https://testnet.bscscan.com/address/0xa3e8129a2d52ac58496b4b595a59e96145ddae73) |
| Standard factory: raw Chainlink prices, one day to vote | [`0x78981f37982f048fa4cbef81d19392d2667d68af`](https://testnet.bscscan.com/address/0x78981f37982f048fa4cbef81d19392d2667d68af) |

Every contract below is verified on Sourcify with the result "match": the bytecode onchain is the one this repository compiles to, except the hash of the compiler's metadata, at commit [`6ba8154`](https://github.com/Wilivms/filigrane/commit/6ba8154).

| Verified source | |
|---|---|
| Factories | [demo](https://repo.sourcify.dev/97/0xa3e8129a2d52ac58496b4b595a59e96145ddae73), [standard](https://repo.sourcify.dev/97/0x78981f37982f048fa4cbef81d19392d2667d68af) |
| Vault used by the Attack page | [Vault](https://repo.sourcify.dev/97/0x11c69E8F158C73Aeaf579409d8C4af6790811B16) |
| Libraries | [Consent](https://repo.sourcify.dev/97/0x6d26EE99e5dC68Cb3b93428638692fC7D066c22D), [Defaults](https://repo.sourcify.dev/97/0x70844c5dC969018f7063ed5e280Cdacef1bC2002), [Loans](https://repo.sourcify.dev/97/0xFA8199f91a34fB6664443d940E870f35F5388Ccf), [Resale](https://repo.sourcify.dev/97/0x1b730bC36635466f24FB29D7dD927143b523d728), [Sale](https://repo.sourcify.dev/97/0xEC08B9eC13AE817cB558EAb33BA45D89391Dac28), [Setup](https://repo.sourcify.dev/97/0xA50Ce4C1625f5D5De6fb0B99767c1D23EE8F98aC), [Treasury](https://repo.sourcify.dev/97/0xaee7044519f936E5daf857DcbB6872D4F6B844aA) |
| Test assets | [1](https://repo.sourcify.dev/97/0x490167d22e41bc0a868154ac7e791ca49823e000), [2](https://repo.sourcify.dev/97/0x7dcb1762f3ab2ff1e65a611c6b295d5a779eb1ec), [3](https://repo.sourcify.dev/97/0xb17a5d8590281975a8b95dc3a10ee3da56092242) |
| Prices with a test shock | [1](https://repo.sourcify.dev/97/0x5beccc76990fb5c0991c30295284064b8a57fc58), [2](https://repo.sourcify.dev/97/0xf262cf420d97de48ae41d0583fb9d6cb25e78031), [3](https://repo.sourcify.dev/97/0xbc464634fe31da35e9da2ba5d5341fff35146d78) |

## Find your way

| | |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | rules, design decisions, limits |
| [docs/FRONT.md](docs/FRONT.md) | everything needed to build a front |
| [SECURITY.md](SECURITY.md) | attacks closed, with their tests, and known limits |
| [contracts/](contracts) | contracts, tests, deployment |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | the server that keeps the demo alive |
| [scripts/](scripts) | keys, crank, end-to-end story, seed, server |
| [app/](app) | the site |
| [deployments/97.json](deployments/97.json) | every address on BSC testnet |

*Backtest: BTC, ETH and BNB in equal parts for every lender, Chainlink prices on BNB Chain, June 2021 to December 2026, three loans made ten days apart, each at 60% loan-to-value, seizure at 85%.*

[MIT licence](LICENSE).

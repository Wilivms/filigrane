# The three stacks

What Filigrane uses of the Zama Protocol, of Nym and of BNB Chain, where, and how to check it. Then what we looked at and left out, with the reason. Read from the full indexes of the three documentations on 1 January 2027 ([Zama](https://docs.zama.org/protocol/llms.txt), [its SDK](https://docs.zama.org/protocol/sdk/llms.txt), [Nym](https://nym.com/docs/llms.txt), [BNB Chain](https://docs.bnbchain.org/llms.txt), [BEPs](https://github.com/bnb-chain/BEPs)), then from the installed code. When they disagree, the code and the chain are right.

**Without one of them, what is lost?**

| | What the product loses |
|---|---|
| Zama Protocol | Everything. With public amounts, rivals read each other's loans and rates, and no lender joins |
| Nym | The servers see which internet address reads which loan, and a guardian needs a mail or a bot that learns who has a problem |
| BNB Chain | A passkey or a post-quantum key needs a server to vouch for it, so a server could pretend to be a lender |

## Zama Protocol

Installed: `@fhevm/solidity` 0.14.9, `@fhevm/forge` 0.14.1, `@zama-fhe/sdk` 3.10.0, `@fhevm/sdk` 0.13.9.

| Used | For | Code | Proof |
|---|---|---|---|
| Encrypted inputs, `FHE.fromExternal` | Every amount, rate, vote and bid arrives encrypted, with a proof tied to its sender and its vault | [Loans.sol](../contracts/src/lib/Loans.sol) | [Attacks.t.sol](../contracts/test/Attacks.t.sol) |
| `FHE.select`, comparisons, `min`, `max` | A refused loan runs the same code as an accepted one. The offers of a tender are ordered without reading them | [Tenders.sol](../contracts/src/lib/Tenders.sol) | `test_a_refusal_looks_like_a_success`, `test_a_tender_looks_the_same_whatever_its_result` |
| `FHE.sum` | Totals of up to eight lenders in one operation. The count of the votes went from 2.54M to 0.83M HCU, the most expensive call from 18.3M to 17.5M | [Risk.sol](../contracts/src/lib/Risk.sol), [Consent.sol](../contracts/src/lib/Consent.sol) | [limits](SPEC.md#limits) |
| `FHE.mulDiv` | Fees of an exception and payouts after a sale, in proportion, without an overflow in between | [Consent.sol](../contracts/src/lib/Consent.sol), [Sale.sol](../contracts/src/lib/Sale.sol) | [Exception.t.sol](../contracts/test/Exception.t.sol), [Sale.t.sol](../contracts/test/Sale.t.sol) |
| Access list: `allow`, `allowThis`, `allowTransient` | Each amount has its own readers, and a token gets a right for one transaction only | [Book.sol](../contracts/src/lib/Book.sol) | [Privacy.t.sol](../contracts/test/Privacy.t.sol) tries every reader |
| Public decryption with a proof, `makePubliclyDecryptable` and `checkSignatures` | Yes or no of a vote, default, totals of a sale. Anyone brings the proof | [Book.sol](../contracts/src/lib/Book.sol) | [Sale.t.sol](../contracts/test/Sale.t.sol), [Default.t.sol](../contracts/test/Default.t.sol) |
| Encrypted random numbers, `FHE.randEuint256` | Each reader of a vault holds a mask, so the vault can publish its answer on coverage in one number that says nothing to the others. Nobody asks for it by name ([who worries](../SECURITY.md#who-worries)) | [Masks.sol](../contracts/src/lib/Masks.sol) | [Masks.t.sol](../contracts/test/Masks.t.sol), [what the relayer received](ROUTING-REPORT.md#what-zamas-relayer-receives) |
| User decryption, and ERC-1271 permissions | A lender reads its loan, also when its account is a contract with a passkey or a post-quantum key | [account.ts](../app/src/account.ts) | `test_zama_accepts_the_permission_of_each_kind_of_key` |
| Delegation of user decryption | Read-only access for an auditor or a guardian, until a date | [chain.ts](../app/src/chain.ts) | `rights` in [page.mjs](../app/test/page.mjs) |
| ERC-7984 tokens and operators | Cash and collateral move without showing the sum | [Book.sol](../contracts/src/lib/Book.sol) | [story-97.json](../deployments/story-97.json) |
| Registry of confidential tokens | If Zama withdraws a token, the page says so and refuses new loans | [chain.ts](../app/src/chain.ts) | `withdrawn` in [story.mjs](../app/test/story.mjs) |
| Check of Zama's public keys against its `KMSGeneration` contract | A false key given by the relayer would let its author read what is encrypted with it. The library checks, and we keep that check when the files come from our site | [chain.ts](../app/src/chain.ts) | its questions to Ethereum Sepolia are in the [routing report](ROUTING-REPORT.md#requests-that-the-page-counted) |
| HCU limits | Every call of every test is measured, the worst with every seat taken | [VaultTest.sol](../contracts/test/utils/VaultTest.sol) | [limits](SPEC.md#limits) |

| Left out | Why |
|---|---|
| Waiting 95 blocks before a decryption, as the page on [reorganisations](https://docs.zama.org/protocol/solidity-guides/smart-contract/acl/reorgs_handling.md) advises | The figure is for Ethereum. BSC is final in one to three blocks. We looked at each right to read instead, and closed the serious case ([a block that is dropped](../SECURITY.md#a-block-that-is-dropped)) |
| `confidentialTransferAndCall` | It would save one transaction, the first time only, and make each vault call arrive from the token. The permission is given once |
| Labels of the SDK on each request (`x-zama-sdk-operation`) | On by default since 3.7. They tell the relayer the kind of each operation, so they are off ([labels.mjs](../app/test/labels.mjs)) |
| Confidential ERC-4626 vaults of the SDK | They share one yield between all. Here each lender has its own rate, rank and date |
| The confidential bridge | The access contract on BSC testnet names one (`0x0956…2FcD`), without a peer on the five networks we asked. A vault lives on one chain |
| Go and Rust clients, React hooks | The page and the guardian are in TypeScript, without React |

## Nym

Installed: `@nymproject/mix-fetch` 3.1.2, `@nymproject/nym-client-wasm` 1.4.1.

| Used | For | Code | Proof |
|---|---|---|---|
| `mix-fetch` in the browser | Every request of a passkey or a wallet: chain, relayer, key files, test gas, transactions | [net.ts](../app/src/net.ts) | [routing report](ROUTING-REPORT.md#what-chrome-wrote-down), [leaks.mjs](../app/test/leaks.mjs) |
| `mix-fetch` in Node | Every request of the guardian. A filter refuses any other socket | [guardian/nym.ts](../scripts/src/guardian/nym.ts) | [guardian.test.ts](../scripts/test/guardian.test.ts) |
| Raw messages, from end to end | The guardian writes to the page of its owner: no exit, no server, no third party | [letters.ts](../app/src/letters.ts), [guardian/post.ts](../scripts/src/guardian/post.ts) | [letters.mjs](../app/test/letters.mjs) |
| Reply blocks (SURBs) | The guardian answers a page without knowing where it is | [letters.worker.ts](../app/src/letters.worker.ts) | same |
| Cover traffic and random delays | Left on everywhere | [net.ts](../app/src/net.ts) | no option of this kind in the code |
| Several tunnels, one winner | 3 or 4 tunnels out of 8 opened by hand had an exit that answered nothing. The page tries several and keeps the first that answers | [tunnels.ts](../app/src/tunnels.ts) | [tunnels.test.ts](../app/test/tunnels.test.ts) |
| Own servers for names (`dohEndpoints`) | The same lookup, still inside the mixnet, by address. First answer in 4.8 s instead of 9.5 s (median of 8 tunnels each) | [net.ts](../app/src/net.ts) | measured on 1 January 2027 |
| The idea of [nym-swizzle](https://nym.com/docs/developers/swizzle): the pattern of the questions also speaks | Same questions whoever looks, whole groups of vaults, a guardian with a fixed beat | [Snapshot.sol](../contracts/src/tools/Snapshot.sol), [round.ts](../app/src/round.ts), [beat.ts](../scripts/src/guardian/beat.ts) | the attack falls from [100% to chance](../SECURITY.md#who-worries) |

| Left out | Why |
|---|---|
| `mix-websocket`, to be told of each block | Measured: a question takes 0.54 to 0.79 s, against 0.58 to 0.76 s with `mix-fetch`. Blocks arrive 0.3 s after the direct ones, but 3 tunnels of 8 were dead, and questions got slower beside the stream. The receipt already comes with the transaction, and what remains is Zama's computation |
| More reply blocks per answer (`dataReplySurbs`, `openReplySurbs`) | Measured: 4 changes nothing, 20 makes an answer of 49 KB two to three times slower. The default values are the best |
| Less cover traffic or shorter delays | Faster, and it would remove what the mixnet is for |
| The `nym-swizzle` library itself | It is written in Rust. A random delay is not enough here: what gave a lender away was which question it asked, not when |
| dVPN mode, `smolmix`, SOCKS5 | Two hops, or programs to install. A browser cannot run them |
| A fixed exit (`preferredIpr`) | One exit would then see every visitor of the site |

## BNB Chain

| Used | For | Code | Proof |
|---|---|---|---|
| P-256 precompile, `0x100` ([BEP-659](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-659.md)) | The chain checks the passkey of a lender | [SignedAccount.sol](../contracts/src/account/SignedAccount.sol) | [a passkey that lends](https://testnet.bscscan.com/tx/0xd56d63e82b44f8c133b267de54b05e74aa4dc351dae257761e4fd5286d7de32c) |
| ML-DSA-65 precompile, `0x71` ([BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md)) | The chain checks the orders and the reading permissions of a post-quantum account | [MLDSA65.sol](../contracts/src/account/MLDSA65.sol) | [a loan](https://testnet.bscscan.com/tx/0x9c5bc3c2d5151c4639d7f5840a272814f48354a4374d56d540f4f411e9d5cbc7) |
| SLH-DSA-SHA2-128s precompile, `0x72` (BEP-736) | A recovery key of another family, if the first key is lost ([how](DESIGN.md#8-recovery-of-a-post-quantum-account)) | [SLHDSA128s.sol](../contracts/src/account/SLHDSA128s.sol) | [Recovery.t.sol](../contracts/test/Recovery.t.sol), [a real recovery and a real cancellation](../deployments/recovery-97.json) |
| `eth_sendRawTransactionSync` | The receipt comes in the answer to the transaction: no more questions, which matters when each costs a second through Nym | [send.ts](../app/src/send.ts) | [send.test.ts](../app/test/send.test.ts) |
| Fast finality and blocks of 0.45 s | An operation is called done after three blocks. At worst 1.4 s in our measures | [chain.ts](../app/src/chain.ts) | [Reorg.t.sol](../contracts/test/Reorg.t.sol) |
| Gas limit of a transaction ([BEP-652](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-652.md)) | Every call stays under it with every seat taken: 6.6M at worst, for 16.8M | [VaultTest.sol](../contracts/test/utils/VaultTest.sol) | [limits](SPEC.md#limits) |
| Transient storage | A lock against calls that come back in | [FiligraneVault.sol](../contracts/src/FiligraneVault.sol) | [Reentry.t.sol](../contracts/test/Reentry.t.sol) |
| Chainlink prices on BNB Smart Chain | Value of the collateral | [Risk.sol](../contracts/src/lib/Risk.sol) | [Prices.t.sol](../contracts/test/Prices.t.sol) |

The index of BEPs still marked BEP-736 as a draft on 1 January 2027. Both verifiers answer on BSC testnet, and `npm run preflight` in `scripts` asks mainnet itself with real signatures: on 1 January 2027, neither of them answered there, so post-quantum accounts exist on the test network only. An account refuses to open where its verifier is missing.

| Left out | Why |
|---|---|
| The paymaster for ordinary wallets ([BEP-414](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-414.md), MegaFuel) | The sponsor sees each transaction before the chain, and it needs an account with a company. Here any address carries an order and pays |
| Code on an ordinary address ([BEP-441](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-441.md), EIP-7702) | The ordinary key keeps full power over the address, so a passkey or a post-quantum key would protect nothing |
| ERC-4337 | A shared contract, a bundler and its fees, for what an order carried by anyone already does |
| opBNB, Greenfield | The Zama Protocol runs on BNB Smart Chain. A vault needs no file storage |
| Clock in milliseconds ([BEP-706](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-706.md)) | The shortest delay of a vault is counted in seconds |

# BNB Smart Chain mainnet

Filigrane is not on mainnet, and nothing in this repository sends a transaction there: the deployment script refuses any chain but 97 and a local node ([Deploy.s.sol](../contracts/script/Deploy.s.sol)).

## Is the chain ready?

```bash
cd scripts && npm ci
npm run preflight                       # RPC_56=https://... to use another node
```

The script reads chain 56 and Zama's [registry](https://github.com/zama-ai/protocol-registry). It has no key and no wallet, and its connection refuses every method that signs or sends before it leaves the computer ([readonly.ts](../scripts/src/readonly.ts), [test](../scripts/test/readonly.test.ts)). It ends with an error while something is missing.

Result on 31 December 2026:

| Needed | Chain 56 |
|---|---|
| Zama contracts: access list, executor, KMS verifier | there, at the addresses built into our vaults, in the same versions as on BSC testnet |
| Limits per transaction | 20,000,000 HCU, depth 5,000,000, the ones [our tests](../contracts/test/Limits.t.sol) check against |
| Decryption committee | 13 signers, 7 answers needed |
| Chainlink BTC, ETH and BNB prices | there, less than a minute old |
| Zama SDK | **missing**: no entry for chain 56 in the version we use (3.10.0) |
| A confidential dollar | **missing** |
| Confidential BTC, ETH and BNB | **missing** |
| P-256 verifier at `0x100`, only for passkeys that the chain checks | there: a real signature is accepted, a wrong one refused |
| ML-DSA-65 verifier at `0x71` (Hooke upgrade), only for post-quantum accounts | **absent**: nothing answers there. We found no date for it. On BSC testnet it is active |
| SLH-DSA verifier at `0x72` (same upgrade), only for the recovery key of those accounts | **absent** too. Active on BSC testnet |

Without the ML-DSA verifier, creating a post-quantum account fails and says `VerifierMissing`. The vaults do not need it. `npm run preflight` asks it with a real signature.

The contracts being there does not mean that the service is open: we did not ask the mainnet relayer for a decryption.

## Before a first deployment

1. An independent audit.
2. The missing lines above. Another ERC-7984 token can be used if its issuer is trusted: whoever can freeze or mint it can hurt the vault.
3. A new deployment script, reviewed on its own, with the standard delays and without `ShockFeed` or `TestAsset`. `TestAsset` refuses chain 56 in its constructor. The addresses of the feeds are in [preflight.ts](../scripts/src/preflight.ts); check them again with Chainlink.
4. For the private connection, a paid node and a relayer that accept requests from the exits of Nym, and more than one of each. A lender's guardian needs them too.
5. Lower ratios and small amounts at first. The vault has no owner, no pause and no upgrade: a mistake in a setting stays.

## When something fails

| What | What happens | What to do |
|---|---|---|
| **Our server stops** | No money is at risk: it holds no right. Votes, verdicts and sales wait for their public steps | Anyone runs `npm run crank`, or presses the button on the site. On mainnet, have several independent operators |
| **A price feed stops** | That asset counts for nothing in new loans. Withdrawals stop, and no shortfall can be declared. Repayments go on. A missed payment is decided again after one alarm window, and then leads to the full sale | Wait for the feed. Its address cannot be changed in an existing vault: for a feed that closes for good, repay and open a vault from a new factory |
| **The relayer stops** | Nobody can encrypt a new amount or read one. So nobody can lend, repay, vote or bid. Results that need a proof wait, and after `proofWindow` anyone can undo the step: `unfreeze`, `abandonVote`, `restartSale` | Wait. The collateral stays in the vault. The delays go on, so a fund whose payment was due must pay as soon as the service is back. Tell the lenders |
| **Zama's committee answers wrongly** | A wrong proof could decide a vote or a sale. Nothing in the vault can detect it | None: this trust is part of the design, see [SECURITY.md](../SECURITY.md) |
| **The fund loses its key** | It cannot repay or withdraw. Its lenders are still paid: once a loan is late, they prove it and the collateral is sold. What is left for the fund stays locked | Use a multisig or a smart account for the fund |
| **The key of the fund is stolen** | The thief can withdraw what the lenders do not need, and offer new loans. It cannot go below the cover of first-rank lenders | The same. There is no way to change the borrower of a vault |
| **A lender loses its key** | Repayments still go to its address, where they are lost with the key. After a sale, its share stays in the vault | The same. Resell the position before a planned change of address |
| **The key of our server is stolen** | It only pays gas. On testnet it also sets the test shock, which does not exist in the standard factory | Replace it and refill the new one |
| **A viewer key is stolen** | The thief reads what the viewer could read, until the date chosen by its owner | The owner ends the access on the site. What was read stays read |

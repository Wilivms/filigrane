# Slither

Static analysis of `contracts/src`, version 0.11.6, 102 detectors.

```bash
cd contracts && uvx --from slither-analyzer==0.11.6 slither .     # settings in slither.config.json
```

Result on 1 January 2027: no High finding. Every finding was read. None is a defect, so no contract was changed for it. The checks on GitHub fail on any High finding.

| Finding | Number | Why it is not a problem |
|---|---|---|
| `unused-return` | 34 | `FHE.allow…` returns its own argument, so that calls can be chained. `Book.push` returns what moved: it always sends money the vault holds and has already taken off its books. In `Sale._anyFeedStopped`, only the freshness is wanted, not the price. The factories of accounts do not need the answer of the first order, and the accounts only want three fields of Zama's domain, and the signer and the error of a recovery. `Tenders.refund` gives back money that the vault holds |
| `reentrancy-no-eth`, `reentrancy-benign` in `createVault` | 2 | The external calls are those of the constructor of the vault, to the token and the feeds of the factory. These are chosen when the factory is deployed and call nobody |
| `reentrancy-benign` in `finishRecovery` | 1 | The factory calls only an account it created, whose code is known, and then writes under which key the account can be found |
| `reentrancy-events` | 22 | The external contracts are Zama's and the token of the factory. Only the order of events could change. The functions that move money are `nonReentrant`, or mark the payment as made before they send it (`collect`, `settleBid`, `collectSurplus`) |
| `boolean-cst` | 2 | `refusedAt[false]` and `refusedAt[true]` are the two entries of a mapping: refusals of a shortfall, and of a late loan |
| `divide-before-multiply` in `overdueFrom` | 1 | The turn of each lender is a fraction of the grace period, rounded down. The error is under one second per place in the queue |
| `uninitialized-local` in `Tenders.refund` | 1 | A counter that starts at zero |
| `uninitialized-local` in `register` | 1 | `r` is a memory structure. The lines that follow fill it, and its other fields are written in `_checkRegistration` and `_register` before they are read |
| `timestamp` | 44 | Due dates and delays need the time. They last minutes in the demo and hours or days in the standard vaults, and a validator can only move the time by seconds |
| `calls-loop` in `Setup.init` | 1 | Three assets, a fixed number |
| `calls-loop` in `Tenders.refund` | 1 | Eight offers at most, and a transfer that fails is skipped (`test_a_refused_refund_blocks_nobody`) |
| `missing-inheritance` | 1 | `IGuardedVault` is what the account of a guard calls. The vault has these functions without naming that interface |
| `missing-zero-check` in `ShockFeed` | 1 | Test contract. A zero operator would only mean that nobody can move the test shock |
| `low-level-calls` in `Risk`, `Defaults`, `PostQuantumAccount` and `SignedAccount` | 4 | Wanted: an account carries any order, and passes on the reason of a failure. In `Defaults`, a token that has no list of blocked addresses must block nobody. In `Risk`, a feed that disappears or reverts must count as stopped, and not block repayments (`test_a_feed_that_disappears_does_not_lock_the_vault`) |
| `assembly` in `Verifier`, `PostQuantumAccount` and `SignedAccount` | 3 | Reads one word of the verifier and its exact length, and passes on the reason of a failed call |
| `assembly` in `Snapshot`, `Pack` and `PackedCall` | 6 | The tools that read a whole vault in one question and shorten the answer. They hold nothing and are never called by a vault |
| `assembly` in `Risk.toCover` | 1 | Shortens a list in memory to the loans it holds, before `FHE.sum` adds them |
| `calls-loop` in `Snapshot` | 22 | A reading tool: it asks a vault everything in one call, and sends no transaction |
| `too-many-digits` in the two factories of accounts | 2 | The code of the account, needed to know its address in advance |

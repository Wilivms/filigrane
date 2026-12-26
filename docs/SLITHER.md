# Slither

Static analysis of `contracts/src`, version 0.11.6, 102 detectors.

```bash
cd contracts && uvx --from slither-analyzer==0.11.6 slither .     # settings in slither.config.json
```

Result on 26 December 2026: no High finding. Every finding was read. None is a defect, so no contract was changed for it. The checks on GitHub fail on any High finding.

| Finding | Number | Why it is not a problem |
|---|---|---|
| `unused-return` | 24 | `FHE.allow…` returns its own argument, so that calls can be chained. `Book.push` returns what moved: it always sends money the vault holds and has already taken off its books. In `Sale._anyFeedStopped`, only the freshness is wanted, not the price |
| `reentrancy-no-eth`, `reentrancy-benign` in `createVault` | 2 | The external calls are those of the constructor of the vault, to the token and the feeds of the factory. These are chosen when the factory is deployed and call nobody |
| `reentrancy-events` | 20 | The external contracts are Zama's and the token of the factory. Only the order of events could change. The functions that move money are `nonReentrant`, or mark the payment as made before they send it (`collect`, `settleBid`, `collectSurplus`) |
| `boolean-cst` | 2 | `refusedAt[false]` and `refusedAt[true]` are the two entries of a mapping: refusals of a shortfall, and of a late loan |
| `divide-before-multiply` in `overdueFrom` | 1 | The turn of each lender is a fraction of the grace period, rounded down. The error is under one second per place in the queue |
| `uninitialized-local` in `register` | 1 | `r` is a memory structure. The lines that follow fill it, and its other fields are written in `_checkRegistration` and `_register` before they are read |
| `timestamp` | 30 | Due dates and delays need the time. They last minutes in the demo and hours or days in the standard vaults, and a validator can only move the time by seconds |
| `calls-loop` in `Setup.init` | 1 | Three assets, a fixed number |
| `missing-zero-check` in `ShockFeed` | 1 | Test contract. A zero operator would only mean that nobody can move the test shock |
| `low-level-calls` in `Risk` | 1 | Wanted: a feed that disappears or reverts must count as stopped, and not block repayments (`test_a_feed_that_disappears_does_not_lock_the_vault`) |

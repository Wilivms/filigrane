# Filigrane

Encrypted collateral vault shared by rival lenders, built with the Zama Protocol on BNB Chain. Read `README.md`, `docs/SPEC.md` and `SECURITY.md` before changing anything.

## Scope
You own the backend: contracts, tests, deployment, scripts, server, documentation.

The site (`app/`) is shared with another Claude session, which leads its design. You may fix bugs there and add what a feature needs, in `app/src`, `app/api` and the logic of `app/public/app.js`. Keep the look, the tabs and the tone of the texts. Do not redesign a page: say what you would change. Pull before you touch `app/`, keep commits small, and look at the page on a computer and a phone width before you push. A push to `main` publishes the site.

## Quality bar
Use case, confidentiality design, end-to-end function on BSC testnet, UX, mainnet readiness (clean, tested, documented code). First question: "Would the application break if the data were public?"

## Rules
- Code, comments and docs in English. Talk to Wiliams in French, short and simple.
- Never state something in the README that a test or a transaction does not prove. If the code changes, update the claim.
- Every bug found gets a test that fails first.
- Keep a plaintext model of the vault and fuzz random sequences against it.
- Every external call must be tested against the HCU limits, at the maximum number of lenders and bids.
- Time test: run the whole flow for each day from today to one month ahead. Nothing may depend on a hard-coded date.
- `forge test` needs `--isolate`, otherwise HCU limits are not measured per transaction.
- Testnet keys: generate them, store them in `.env` (git-ignored), never print them. Never touch mainnet or a personal wallet.
- Ask before any deployment.
- Push once tests pass.
- The Zama packages move fast. Check the installed source and the current docs instead of relying on memory.
- Do not name the hackathon in the repo, commits or description until submission.

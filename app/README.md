# Filigrane site

Every figure comes from the chain. `src/chain.ts` reads the vaults, decrypts what the connected wallet may read, and computes limits with the same haircuts as `Risk.sol` at the live price. It refreshes every 8 seconds.

- `npm run build` reads `deployments/97.json` and `deployments/abi/`, and writes the static site to `dist/`.
- `node build.mjs 31337` builds the same site for a local node.
- `public/` holds the pages and the 3D note. They only know the interface of `chain.ts`.
- `preview-model.js` is the same interface with sample figures, for a preview without a chain. The site never loads it.
- `public/wall.js` draws the wall of deposit boxes: on the home page it shows one example vault, on the other pages one box for each operation read from the chain, open when the connected account can decrypt it. `art/` holds the Blender script that rendered the boxes.
- `npm test` checks what counts as a refusal. `npm run test:page -- http://localhost:8123` opens the built site in Chrome with a wrong clock, a decryption service that is down and a passkey account.
- On a phone (940 px or less), the note comes first, then the action, then the lists; `ONLY=phone` checks it at 393 and 360 px. `W()` in `app.js` marks the sentences that only a wide screen shows.
- `npm run test:story -- http://localhost:8123` plays the story with guest accounts on a local node: reloads, answers lost on the way, amounts that cannot be read, then a vote on the same vault. `ONLY=story`, `lost` or `vote` runs one part.
- The Attack page runs each attempt on the live contracts: a decryption request made with a throwaway key, and three calls simulated by the node (`eth_call`), so nothing is sent. Any answer other than the expected error is shown as such, never as a success.

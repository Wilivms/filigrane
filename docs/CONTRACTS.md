# Contracts on BSC testnet

Every contract below is verified on Sourcify with the result "match": the bytecode onchain is the one this repository compiles to, except the hash of the compiler's metadata, at commit [`26ccf56`](https://github.com/Wilivms/filigrane/commit/26ccf56).

| Verified source | |
|---|---|
| Factories | [demo](https://repo.sourcify.dev/97/0x0014eabe50d3a81f99b023d32a0b18dd17f2649c), [standard](https://repo.sourcify.dev/97/0xebfb985949cdc39e21693e95ee501c9456737350) |
| Vault used by the Attack page | [Vault](https://repo.sourcify.dev/97/0xA38a5c04650b5E327713F3438C65a67B390d8200) |
| Libraries | [Consent](https://repo.sourcify.dev/97/0x159D7A50a2B64bf6b08809e06D2a0C02a9133F95), [Declarations](https://repo.sourcify.dev/97/0xAa9fdC1131A0C0044a90F5CD274605de4E26f820), [Defaults](https://repo.sourcify.dev/97/0x4556E82D3ecc45f15935A75b34049c68C3A6f7CB), [Loans](https://repo.sourcify.dev/97/0x80702fdaB5d15d5aa51860E6287d9442D13104fB), [Lots](https://repo.sourcify.dev/97/0x473b966C9f368aF8e6fF8Db7B84f1c68Db657Fe6), [Resale](https://repo.sourcify.dev/97/0xE7F75eA21877EC1362802385f2D836C249644b4a), [Sale](https://repo.sourcify.dev/97/0x16C50571260CD8f413795C179562c0E64C94fbAf), [Setup](https://repo.sourcify.dev/97/0x4063196E13593a0833645688eF85051368Dc81D7), [Treasury](https://repo.sourcify.dev/97/0x75A0a709360d0A045a55cd5c87cDd24651161863) |
| Test assets | [1](https://repo.sourcify.dev/97/0x1d85c67230574bb466494914a1a85d2d16bdf43b), [2](https://repo.sourcify.dev/97/0x8109184b61d71142add3755c86450e5154472b8a), [3](https://repo.sourcify.dev/97/0x6632e6e5d6ea9791aeab2053a1efb49b8c7fea3b) |
| Prices with a test shock | [1](https://repo.sourcify.dev/97/0x365e85ac38e5ae278222a455ba1019af2799c506), [2](https://repo.sourcify.dev/97/0x6ebc417ffd6bdd425ecc95c36030fbce6e315e84), [3](https://repo.sourcify.dev/97/0x7408b9de0d7d21025f077abb5852fd26e1f6098e) |
| Post-quantum accounts | [factory](https://repo.sourcify.dev/97/0xDE446da0fd0bd01aF0Ef5884054f0A5dC4Bca9Ee), [a fund](https://repo.sourcify.dev/97/0xE67250c445B9E3a4109780B17bDe06eE7B281F5e) and [a lender](https://repo.sourcify.dev/97/0x32B3e0e2B735D2005C96EdB781142c0080aF22c8) of the [recorded journey](../deployments/postquantum-97.json) |

The post-quantum accounts came later, on 27 December 2026, from the code of `contracts/src/account` that is in this repository. `npm run postquantum` refuses to run if the factory onchain is not the one this code compiles to. The vaults and their factories did not change.

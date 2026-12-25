// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {Book} from "./Book.sol";
import {Risk} from "./Risk.sol";
import {ASSETS, AssetConfig, Delays, Rank, VaultState} from "../VaultTypes.sol";

/// @title First values of a vault. Kept out of the vault so that the factory stays under the size limit.
library Setup {
    function init(
        VaultState storage s,
        address borrower,
        IERC7984 cash,
        AssetConfig[ASSETS] memory assets,
        Delays memory delays,
        bool declaring
    ) external {
        require(borrower != address(0) && address(cash) != address(0), IVaultErrors.InvalidConfig());
        require(
            delays.vote > 0 && delays.grace > 0 && delays.alarmWindow > 0 && delays.bidding > 0
                && delays.proofWindow > 0 && delays.declaration > 0,
            IVaultErrors.InvalidConfig()
        );
        s.borrower = borrower;
        s.cash = cash;
        s.delays = delays;
        s.declaring = declaring;
        s.declared = Book.zero();
        for (uint256 i; i < ASSETS; i++) {
            require(assets[i].token != cash, IVaultErrors.InvalidConfig());
            for (uint256 j; j < i; j++) {
                require(assets[i].token != assets[j].token, IVaultErrors.InvalidConfig());
            }
            Risk.configure(s.assets[i], assets[i], cash.decimals());
            s.collateral[i] = Book.share(Book.zero(), borrower);
            euint64 none = Book.zero();
            (euint64 outsideWeight, euint64 weight) = Risk.weights(s.assets[i], none, s.collateral[i]);
            Book.setOutside(s, i, none, outsideWeight, weight);
        }
        for (uint256 r; r < 3; r++) {
            // Three zeros with three different handles: the proof of a sale lists them together.
            Book.setDebt(s, Rank(r), FHE.sub(FHE.asEuint64(uint64(r)), uint64(r)));
        }
        s.cureCash = Book.share(Book.zero(), borrower);
    }
}

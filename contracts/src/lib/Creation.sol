// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {FiligraneVault} from "../FiligraneVault.sol";
import {ASSETS, AssetConfig, Delays} from "../VaultTypes.sol";

/// @title The code of a new vault. Kept out of the factory, which would otherwise be over the size limit.
/// @dev A linked library runs in the name of the factory: the address of a vault still follows from the factory and its fund.
library Creation {
    function create(
        address borrower,
        IERC7984 cash,
        AssetConfig[ASSETS] storage assets,
        Delays storage delays,
        bool declarations
    ) external returns (address) {
        return address(
            new FiligraneVault{salt: bytes32(uint256(uint160(borrower)))}(borrower, cash, assets, delays, declarations)
        );
    }
}

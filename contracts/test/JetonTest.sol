// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// Free-mint confidential token. Tests only, never deploy as real money.
contract JetonTest is ERC7984, ZamaMultiChainConfig {
    constructor(string memory n) ERC7984(n, n, "") {}
    function mint(address to, uint64 v) external { _mint(to, FHE.asEuint64(v)); }
}

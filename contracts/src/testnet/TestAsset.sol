// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title Worthless confidential token, free for anyone to mint. Testnet only.
/// @dev Zama publishes a single confidential token on chain 97 (cUSDCMock), so collateral needs its own.
contract TestAsset is ERC7984, ZamaBscConfig {
    uint8 private immutable _decimals;

    /// @dev Largest amount of one mint.
    uint64 public constant FAUCET_LIMIT = 1e13;

    error AboveFaucetLimit();

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC7984(name_, symbol_, "") {
        require(block.chainid != 56, "testnet only");
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice The minted amount is public. Transfer or deposit afterwards to hide what you hold.
    function mint(address to, uint64 amount) external {
        require(amount <= FAUCET_LIMIT, AboveFaucetLimit());
        _mint(to, FHE.asEuint64(amount));
    }
}

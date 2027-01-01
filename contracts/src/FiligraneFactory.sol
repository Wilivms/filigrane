// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {FiligraneVault} from "./FiligraneVault.sol";
import {ASSETS, AssetConfig, Delays} from "./VaultTypes.sol";

/// @title Creates one vault per borrower, all with the same public rules.
/// @dev No owner and no setter: the assets, haircuts, price feeds and delays are fixed at deployment.
contract FiligraneFactory {
    error VaultExists(address vault);

    event VaultCreated(address indexed borrower, address indexed vault);

    IERC7984 public immutable cash;
    mapping(address => address) public vaultOf;
    address[] private _vaults;
    AssetConfig[ASSETS] private _assets;
    Delays private _delays;

    constructor(IERC7984 cash_, AssetConfig[ASSETS] memory assets_, Delays memory delays_) {
        cash = cash_;
        for (uint256 i; i < ASSETS; i++) {
            _assets[i] = assets_[i];
        }
        _delays = delays_;
    }

    /// @notice Creates the caller's vault.
    /// @dev Its address follows from the caller, not from the order of the creations: if a block is dropped, what a lender
    ///      signed for this vault cannot find the vault of another fund there.
    /// @param declarations Accept that lenders secretly declare what they lent to the caller outside the vault, and
    ///        refuse to lend above a total. The choice is public and cannot change.
    function createVault(bool declarations) external returns (address vault) {
        require(vaultOf[msg.sender] == address(0), VaultExists(vaultOf[msg.sender]));
        vault = address(
            new FiligraneVault{
                salt: bytes32(uint256(uint160(msg.sender)))
            }(msg.sender, cash, _assets, _delays, declarations)
        );
        vaultOf[msg.sender] = vault;
        _vaults.push(vault);
        emit VaultCreated(msg.sender, vault);
    }

    function vaults() external view returns (address[] memory) {
        return _vaults;
    }

    function assets() external view returns (AssetConfig[ASSETS] memory) {
        return _assets;
    }

    function delays() external view returns (Delays memory) {
        return _delays;
    }
}

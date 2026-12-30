// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Order} from "./PostQuantumAccount.sol";
import {SignedAccount} from "./SignedAccount.sol";

/// @title Opens the accounts of wallets and passkeys that only sign. It has no power over them.
/// @dev The address of an account follows from its first key alone, so it can receive before it exists.
contract SignedAccountFactory {
    event AccountCreated(address indexed account, bytes32 indexed keyHash);

    /// @notice The address of the account whose first key has this hash.
    function accountOf(bytes32 keyHash) public view returns (address) {
        return Create2.computeAddress(0, keccak256(_code(keyHash)));
    }

    /// @notice Creates the account of this key if needed, then carries out one signed order. Anyone may call it.
    function createAndExecute(Order calldata order, bytes calldata key, bytes calldata signature)
        external
        returns (address account)
    {
        bytes32 keyHash = keccak256(key);
        account = accountOf(keyHash);
        if (account.code.length == 0) {
            new SignedAccount{salt: 0}(keyHash);
            emit AccountCreated(account, keyHash);
        }
        SignedAccount(payable(account)).execute(order, key, signature);
    }

    function _code(bytes32 keyHash) private pure returns (bytes memory) {
        return abi.encodePacked(type(SignedAccount).creationCode, keyHash);
    }
}

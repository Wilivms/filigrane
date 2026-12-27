// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Order, PostQuantumAccount} from "./PostQuantumAccount.sol";

/// @title Opens post-quantum accounts. It has no power over them.
/// @dev The address of an account follows from its key alone, so it can receive before it exists. It is created by its
///      first order: a chain whose verifier does not accept a real signature cannot create any.
contract PostQuantumAccountFactory {
    event AccountCreated(address indexed account, bytes32 indexed keyHash);

    /// @notice The address of the account that obeys the key with this hash.
    function accountOf(bytes32 keyHash) public view returns (address) {
        return Create2.computeAddress(0, keccak256(_code(keyHash)));
    }

    /// @notice Creates the account if needed, then carries out one signed order. Anyone may call it.
    function createAndExecute(Order calldata order, bytes calldata publicKey, bytes calldata signature)
        external
        returns (address account)
    {
        bytes32 keyHash = keccak256(publicKey);
        account = accountOf(keyHash);
        if (account.code.length == 0) {
            new PostQuantumAccount{salt: 0}(keyHash);
            emit AccountCreated(account, keyHash);
        }
        PostQuantumAccount(payable(account)).execute(order, publicKey, signature);
    }

    function _code(bytes32 keyHash) private pure returns (bytes memory) {
        return abi.encodePacked(type(PostQuantumAccount).creationCode, keyHash);
    }
}

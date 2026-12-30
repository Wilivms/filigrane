// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Order} from "./PostQuantumAccount.sol";
import {SignedAccount} from "./SignedAccount.sol";

/// @title Opens the accounts of wallets and passkeys that only sign. It has no power over them.
/// @dev The address of an account follows from its first key and a number alone, so it can receive before it exists. The
///      number lets one key open several accounts. They are not secret from each other: every order shows its key.
contract SignedAccountFactory {
    event AccountCreated(address indexed account, bytes32 indexed keyHash, uint256 number);

    /// @notice The address of account `number` of the key that has this hash.
    function accountOf(bytes32 keyHash, uint256 number) public view returns (address) {
        return Create2.computeAddress(bytes32(number), keccak256(_code(keyHash)));
    }

    /// @notice Creates this account if needed, then carries out one signed order. Anyone may call it.
    function createAndExecute(uint256 number, Order calldata order, bytes calldata key, bytes calldata signature)
        external
        returns (address account)
    {
        bytes32 keyHash = keccak256(key);
        account = accountOf(keyHash, number);
        if (account.code.length == 0) {
            new SignedAccount{salt: bytes32(number)}(keyHash);
            emit AccountCreated(account, keyHash, number);
        }
        SignedAccount(payable(account)).execute(order, key, signature);
    }

    function _code(bytes32 keyHash) private pure returns (bytes memory) {
        return abi.encodePacked(type(SignedAccount).creationCode, keyHash);
    }
}

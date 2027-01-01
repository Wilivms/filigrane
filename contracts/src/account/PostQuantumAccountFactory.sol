// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Order, PostQuantumAccount} from "./PostQuantumAccount.sol";

/// @title Opens post-quantum accounts, and remembers which one a new key took over. It has no power over them.
/// @dev The address of an account follows from its first key, so it can receive before it exists. It is created by its
///      first order: a chain whose verifier does not accept a real signature cannot create any.
contract PostQuantumAccountFactory {
    event AccountCreated(address indexed account, bytes32 indexed keyHash);

    /// @notice How long a new key waits before it replaces a lost one, in every account of this factory.
    uint256 public immutable recoveryDelay;
    /// @notice The account that a key took over by a recovery.
    mapping(bytes32 keyHash => address) public recovered;

    constructor(uint256 recoveryDelay_) {
        recoveryDelay = recoveryDelay_;
    }

    /// @notice The account of the key with this hash: the one it took over, or the one whose address follows from it.
    function accountOf(bytes32 keyHash) public view returns (address account) {
        account = recovered[keyHash];
        if (account == address(0)) account = firstAccountOf(keyHash);
    }

    /// @notice The address that follows from a first key, whatever key the account obeys today.
    function firstAccountOf(bytes32 firstKeyHash) public view returns (address) {
        return Create2.computeAddress(0, keccak256(_code(firstKeyHash)));
    }

    /// @notice Creates the account if needed, then carries out one signed order. Anyone may call it.
    function createAndExecute(Order calldata order, bytes calldata publicKey, bytes calldata signature)
        external
        returns (address account)
    {
        bytes32 keyHash = keccak256(publicKey);
        account = accountOf(keyHash);
        if (account.code.length == 0) {
            new PostQuantumAccount{salt: 0}(keyHash, recoveryDelay);
            emit AccountCreated(account, keyHash);
        }
        PostQuantumAccount(payable(account)).execute(order, publicKey, signature);
    }

    /// @notice Finishes a recovery that waited long enough, and lets `accountOf` find the account from its new key. Anyone
    ///         may call it, also after someone finished the recovery directly.
    /// @dev The address follows from the first key, so it can only be an account of this factory. The new key signed for it.
    function finishRecovery(bytes32 firstKeyHash) external returns (address account) {
        account = firstAccountOf(firstKeyHash);
        PostQuantumAccount of_ = PostQuantumAccount(payable(account));
        (, uint256 readyAt) = of_.pending();
        if (readyAt != 0) of_.finishRecovery();
        bytes32 keyHash = of_.keyHash();
        if (keyHash != firstKeyHash) recovered[keyHash] = account;
    }

    function _code(bytes32 keyHash) private view returns (bytes memory) {
        return abi.encodePacked(type(PostQuantumAccount).creationCode, abi.encode(keyHash, recoveryDelay));
    }
}

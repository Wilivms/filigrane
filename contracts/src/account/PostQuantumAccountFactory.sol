// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {Order, PostQuantumAccount} from "./PostQuantumAccount.sol";

/// @title Opens post-quantum accounts, and remembers which one a new key took over. It has no power over them.
/// @dev The address of an account follows from its first key, so it can receive before it exists. It is created by its
///      first order: a chain whose verifier does not accept a real signature cannot create any.
contract PostQuantumAccountFactory {
    error UnknownAccount();

    event AccountCreated(address indexed account, bytes32 indexed keyHash);

    /// @notice How long a new key waits before it replaces a lost one, in every account of this factory.
    uint256 public immutable recoveryDelay;
    /// @notice The accounts that this factory created.
    mapping(address account => bool) public created;
    /// @dev The account that a key took over by a recovery. It may have gone to another key since.
    mapping(bytes32 keyHash => address) private _recovered;

    constructor(uint256 recoveryDelay_) {
        recoveryDelay = recoveryDelay_;
    }

    /// @notice The account of the key with this hash: the one it took over, while it obeys this key, or the one whose
    ///         address follows from it.
    function accountOf(bytes32 keyHash) public view returns (address) {
        address taken = _recovered[keyHash];
        bool still = taken != address(0) && PostQuantumAccount(payable(taken)).keyHash() == keyHash;
        return still ? taken : _own(keyHash);
    }

    /// @notice Creates the account if needed, then carries out one signed order. Anyone may call it.
    function createAndExecute(Order calldata order, bytes calldata publicKey, bytes calldata signature)
        external
        returns (address account)
    {
        account = accountOf(keccak256(publicKey));
        _execute(account, order, publicKey, signature);
    }

    /// @notice The same for the address that follows from the key itself, when this key also took over another account:
    ///         what was sent to that address before is not lost.
    function createOwnAndExecute(Order calldata order, bytes calldata publicKey, bytes calldata signature)
        external
        returns (address account)
    {
        account = _own(keccak256(publicKey));
        _execute(account, order, publicKey, signature);
    }

    function _execute(address account, Order calldata order, bytes calldata publicKey, bytes calldata signature)
        private
    {
        if (account.code.length == 0) {
            bytes32 keyHash = keccak256(publicKey);
            new PostQuantumAccount{salt: 0}(keyHash, recoveryDelay);
            created[account] = true;
            emit AccountCreated(account, keyHash);
        }
        PostQuantumAccount(payable(account)).execute(order, publicKey, signature);
    }

    /// @notice Finishes a recovery that waited long enough, and lets `accountOf` find the account from its new key. Anyone
    ///         may call it, also after someone finished the recovery directly.
    /// @dev Only accounts of this factory, whose code is known: the new key signed for this one. Anyone calls this, for any
    ///      account, so it must not move a key that is already found: the address of a key itself is never written down, and
    ///      a key that took over several accounts finds the first one that was named here, for as long as it holds it. Anyone
    ///      can be the one who names it. The key obeys in all of them.
    function finishRecovery(address account) external {
        require(created[account], UnknownAccount());
        PostQuantumAccount its = PostQuantumAccount(payable(account));
        (, uint256 readyAt) = its.pending();
        if (readyAt != 0) its.finishRecovery();
        bytes32 keyHash = its.keyHash();
        if (accountOf(keyHash) == _own(keyHash) && account != _own(keyHash)) _recovered[keyHash] = account;
    }

    function _own(bytes32 keyHash) private view returns (address) {
        return Create2.computeAddress(0, keccak256(_code(keyHash)));
    }

    function _code(bytes32 keyHash) private view returns (bytes memory) {
        return abi.encodePacked(type(PostQuantumAccount).creationCode, abi.encode(keyHash, recoveryDelay));
    }
}

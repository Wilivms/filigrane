// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {CommonBase} from "forge-std/Base.sol";
import {MLDSA65} from "../../src/account/MLDSA65.sol";
import {Order, PostQuantumAccount} from "../../src/account/PostQuantumAccount.sol";
import {SLHDSA128s} from "../../src/account/SLHDSA128s.sol";
import {Carried} from "./Carried.sol";
import {StandInVerifier} from "./StandInVerifier.sol";

/// @dev Post-quantum accounts for the tests. The verifier is a stand-in: see StandInVerifier.
abstract contract PostQuantum is CommonBase, Carried {
    address internal constant CARRIER = address(0xCA881E8);
    uint256 internal constant RECOVERY_DELAY = 7 days;

    function _standIn() internal {
        if (MLDSA65.VERIFIER.code.length != 0) return;
        vm.etch(MLDSA65.VERIFIER, type(StandInVerifier).runtimeCode);
        vm.etch(SLHDSA128s.VERIFIER, type(StandInVerifier).runtimeCode);
    }

    /// @dev A public key with the right length, different for each name.
    function _publicKey(address who) internal pure returns (bytes memory key) {
        key = new bytes(MLDSA65.PUBLIC_KEY);
        bytes32 word = keccak256(abi.encode("key", who));
        assembly ("memory-safe") {
            mstore(add(key, 32), word)
        }
    }

    /// @dev What the stand-in takes for a signature.
    function _sign(bytes memory publicKey, bytes32 message) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encodePacked(publicKey, message)), new bytes(MLDSA65.SIGNATURE - 32));
    }

    /// @dev The same for a recovery key.
    function _signRecovery(bytes32 key, bytes32 message) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encodePacked(key, message)), new bytes(SLHDSA128s.SIGNATURE - 32));
    }

    /// @dev Puts the code of a post-quantum account at the address of a test actor.
    function _become(address who) internal returns (PostQuantumAccount account) {
        account = PostQuantumAccount(payable(who));
        if (who.code.length != 0) return account;
        _standIn();
        address made = address(new PostQuantumAccount(keccak256(_publicKey(who)), RECOVERY_DELAY));
        vm.etch(who, made.code);
        vm.copyStorage(made, who);
    }

    function _order(PostQuantumAccount account, address target, bytes memory data)
        internal
        view
        returns (Order memory)
    {
        return Order(target, 0, 40_000_000, account.nonce(), block.timestamp + 10 minutes, data);
    }

    /// @dev The same call as `who` would make, by a signed order that a stranger carries.
    function _callByOrder(address who, address target, bytes memory data) internal returns (bool ok, bytes memory out) {
        PostQuantumAccount account = _become(who);
        Order memory order = _order(account, target, data);
        bytes memory signature = _sign(_publicKey(who), account.hashOrder(order));
        carried = abi.encodeCall(account.execute, (order, _publicKey(who), signature));
        vm.prank(CARRIER);
        (ok, out) = who.call(carried);
        if (ok) out = abi.decode(out, (bytes));
    }
}

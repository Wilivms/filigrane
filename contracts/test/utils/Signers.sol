// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {CommonBase} from "forge-std/Base.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {WebAuthn} from "@openzeppelin/contracts/utils/cryptography/WebAuthn.sol";
import {Carried} from "./Carried.sol";
import {Order} from "../../src/account/PostQuantumAccount.sol";
import {Rank} from "../../src/VaultTypes.sol";
import {GuardAction, GuardOrder, IGuardedVault, SignedAccount} from "../../src/account/SignedAccount.sol";

/// @dev Real signatures of wallets and passkeys for the tests.
abstract contract Signers is CommonBase, Carried {
    uint256 private constant P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551;

    function _walletKey(uint256 secret) internal pure returns (bytes memory) {
        return abi.encode(vm.addr(secret));
    }

    function _walletSign(uint256 secret, bytes32 message) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(secret, message);
        return abi.encodePacked(r, s, v);
    }

    function _passkey(uint256 secret) internal pure returns (bytes memory) {
        (uint256 x, uint256 y) = vm.publicKeyP256(secret);
        return abi.encode(x, y);
    }

    /// @dev What a browser returns, for a site named filigrane.test.
    function _passkeySign(uint256 secret, bytes32 message) internal pure returns (bytes memory) {
        return _passkeySign(secret, message, 0x05, "webauthn.get");
    }

    /// @param flags 1: someone was there. 4: the device checked who.
    function _passkeySign(uint256 secret, bytes32 message, uint8 flags, string memory kind)
        internal
        pure
        returns (bytes memory)
    {
        WebAuthn.WebAuthnAuth memory a;
        a.clientDataJSON = string.concat(
            '{"type":"',
            kind,
            '","challenge":"',
            Base64.encodeURL(abi.encodePacked(message)),
            '","origin":"https://filigrane.test"}'
        );
        (a.typeIndex, a.challengeIndex) = (1, 11 + bytes(kind).length);
        a.authenticatorData = abi.encodePacked(sha256("filigrane.test"), flags, uint32(0));
        (a.r, a.s) = vm.signP256(secret, sha256(abi.encodePacked(a.authenticatorData, sha256(bytes(a.clientDataJSON)))));
        if (uint256(a.s) > P256_ORDER / 2) a.s = bytes32(P256_ORDER - uint256(a.s));
        return _unwrapped(a);
    }

    /// @dev Without the offset of the outer struct, as the library reads it.
    function _unwrapped(WebAuthn.WebAuthnAuth memory a) internal pure returns (bytes memory) {
        return abi.encode(a.r, a.s, a.challengeIndex, a.typeIndex, a.authenticatorData, a.clientDataJSON);
    }

    /// @dev Puts the code of a signed account at the address of a test actor, with one wallet as its key.
    function _becomeSigned(address who) internal returns (SignedAccount account, uint256 secret) {
        account = SignedAccount(payable(who));
        secret = uint256(keccak256(abi.encode("wallet", who)));
        if (who.code.length != 0) return (account, secret);
        bytes32 keyHash = keccak256(_walletKey(secret));
        vm.etch(who, address(new SignedAccount(keyHash)).code);
        vm.store(who, bytes32(uint256(3)), bytes32(uint256(1))); // keyCount
        vm.store(who, keccak256(abi.encode(keyHash, uint256(4))), bytes32(uint256(1))); // isKey
        require(account.isKey(keyHash) && account.keyCount() == 1, "layout");
    }

    /// @dev The same call as `who` would make, signed by its wallet and carried by a stranger.
    function _callSigned(address who, address target, bytes memory data) internal returns (bool ok, bytes memory out) {
        (SignedAccount account, uint256 secret) = _becomeSigned(who);
        Order memory order = Order(target, 0, 40_000_000, account.nonce(), block.timestamp + 10 minutes, data);
        bytes memory signature = _walletSign(secret, account.hashOrder(order));
        carried = abi.encodeCall(account.execute, (order, _walletKey(secret), signature));
        vm.prank(address(0xCA881E8));
        (ok, out) = who.call(carried);
        if (ok) out = abi.decode(out, (bytes));
    }

    uint256 private constant GUARD_SECRET = uint256(keccak256("the guard of everyone"));

    /// @dev The three things that a guard can ask for go through the guard. The owner chooses it at the first one.
    function _callSignedOrGuarded(address who, address target, bytes memory data)
        internal
        returns (bool ok, bytes memory out)
    {
        bytes4 what = bytes4(data);
        GuardAction action;
        if (what == IGuardedVault.confirmShortfall.selector) action = GuardAction.ConfirmShortfall;
        else if (what == IGuardedVault.confirmOverdue.selector) action = GuardAction.ConfirmOverdue;
        else if (what == IGuardedVault.collect.selector) action = GuardAction.Collect;
        else return _callSigned(who, target, data);
        Rank rank;
        if (data.length > 4) {
            assembly ("memory-safe") {
                rank := mload(add(data, 36))
            }
        }
        (SignedAccount account,) = _becomeSigned(who);
        address guard = vm.addr(GUARD_SECRET);
        if (account.guardOf(guard).until <= block.timestamp || account.guardOf(guard).vault != target) {
            uint40 until = uint40(block.timestamp + 30 days);
            (ok, out) = _callSigned(who, who, abi.encodeCall(account.setGuard, (guard, target, until, 7)));
            require(ok, "the guard was not set");
        }
        GuardOrder memory order =
            GuardOrder(target, action, rank, account.guardOf(guard).nonce, block.timestamp + 10 minutes);
        bytes memory signature = _walletSign(GUARD_SECRET, account.hashGuardOrder(order));
        carried = abi.encodeCall(account.executeAsGuard, (order, signature));
        vm.prank(address(0xCA881E8));
        return who.call(carried);
    }
}

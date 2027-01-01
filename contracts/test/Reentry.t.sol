// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import "./utils/VaultTest.sol";

/// @dev What the false token sends back to the vault.
contract Payload {
    bytes public call;

    function set(bytes calldata data) external {
        call = data;
    }
}

/// @dev A token that calls the vault back in the middle of a transfer, and repeats what the vault answers.
contract FalseToken {
    fallback() external {
        (bool ok, bytes memory out) = msg.sender.call(Payload(address(0xEC0)).call());
        require(!ok, "the vault let it in");
        assembly ("memory-safe") {
            revert(add(out, 32), mload(out))
        }
    }
}

/// @dev Every function that moves money or counts it refuses to run inside another one.
contract ReentryTest is VaultTest {
    function test_attack_a_token_calls_the_vault_back() public {
        externalEuint64 h;
        bytes memory p;
        bytes[17] memory calls = [
            abi.encodeCall(vault.deposit, (0, h, p)),
            abi.encodeCall(vault.withdraw, (0, h, p)),
            abi.encodeCall(vault.addCash, (h, p)),
            abi.encodeCall(vault.withdrawCash, (h, p)),
            abi.encodeCall(vault.repay, (Rank.Senior, L1, h, p)),
            abi.encodeCall(vault.collectSurplus, ()),
            abi.encodeCall(vault.lend, (0, h, p)),
            abi.encodeCall(vault.register, (0, h, p)),
            abi.encodeCall(vault.offerLoan, (1, false, h, h, h, p)),
            abi.encodeCall(vault.buyPosition, (L1, h, h, p)),
            abi.encodeCall(vault.collect, (Rank.Senior)),
            abi.encodeCall(vault.bid, (h, p)),
            abi.encodeCall(vault.settleBid, (1, B1)),
            abi.encodeCall(vault.countTender, ()),
            abi.encodeCall(vault.refundTender, (1)),
            abi.encodeCall(vault.releaseReserve, (X1)),
            abi.encodeCall(vault.settlePartialSale, (true, p))
        ];
        vm.etch(address(0xEC0), type(Payload).runtimeCode);
        (h, p) = _enc(FUND, M);
        vm.etch(address(cash), type(FalseToken).runtimeCode);
        for (uint256 i; i < calls.length; i++) {
            Payload(address(0xEC0)).set(calls[i]);
            vm.prank(FUND);
            vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
            vault.addCash(h, p);
        }
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// Zama's confidential dollar can block an address: every transfer from it or to it then reverts, and `isBlocked` says
/// so. Nobody else may lose anything because of that.
contract BlockedTest is VaultTest {
    function _block(address who) private {
        vm.mockCall(address(cash), abi.encodeWithSignature("isBlocked(address)", who), abi.encode(true));
        bytes4[2] memory to = [
            bytes4(keccak256("confidentialTransfer(address,bytes32)")),
            bytes4(keccak256("confidentialTransferFrom(address,address,bytes32)"))
        ];
        vm.mockCallRevert(address(cash), abi.encodeWithSelector(to[0], who), "blocked");
        vm.mockCallRevert(address(cash), abi.encodeWithSelector(to[1], who), "blocked");
        address[7] memory others = [FUND, L1, L2, X1, B1, B2, address(vault)];
        for (uint256 i; i < others.length; i++) {
            vm.mockCallRevert(address(cash), abi.encodeWithSelector(to[1], others[i], who), "blocked");
        }
    }

    /// The fund wants to pay and the token refuses. Without this rule the lender would call itself late, and everything
    /// would be sold: a partial sale cannot pay it either.
    function test_a_blocked_lender_that_cannot_be_repaid_cannot_force_a_sale() public {
        _twoLoans();
        _block(L2);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 50 * M);
        (bool repaid,) = _try(FUND, abi.encodeCall(vault.repay, (Rank.Senior, L2, h, p)));
        assertFalse(repaid);
        vm.warp(vault.overdueFrom(Rank.Senior, L2));
        _fails(IVaultErrors.Blocked.selector, L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        // The other lender keeps its rights.
        uint256 snapshot = vm.snapshotState();
        assertTrue(_confirmOverdue(Rank.Senior, L1));
        vm.revertToState(snapshot);
        // Once it can be paid again, so does this one.
        vm.clearMockedCalls();
        assertTrue(_confirmOverdue(Rank.Senior, L2));
    }

    /// A token without this function, or one that answers anything else, blocks nobody.
    function test_an_odd_answer_blocks_nobody() public {
        _twoLoans();
        vm.warp(vault.overdueFrom(Rank.Senior, L2));
        bytes[3] memory answers = [bytes(""), abi.encode(uint256(0)), abi.encode(uint256(2))];
        for (uint256 i; i < 3; i++) {
            uint256 snapshot = vm.snapshotState();
            vm.mockCall(address(cash), abi.encodeWithSignature("isBlocked(address)", L2), answers[i]);
            assertTrue(_confirmOverdue(Rank.Senior, L2));
            vm.revertToState(snapshot);
        }
    }

    /// After a full sale, everyone takes its own part: one that the token refuses waits, alone.
    function test_a_blocked_address_stops_nobody_after_a_sale() public {
        _twoLoans();
        _setPrice(40);
        assertTrue(_declareShortfall());
        _sell(200 * M, 190 * M);
        _block(L2);
        _block(B2);
        _collect(Rank.Senior, L1);
        _settleBid(1, B1);
        _send("collectSurplus", FUND, abi.encodeCall(vault.collectSurplus, ()));
        (bool ok,) = _try(L2, abi.encodeCall(vault.collect, (Rank.Senior)));
        assertFalse(ok);
        (ok,) = _try(OUTSIDER, abi.encodeCall(vault.settleBid, (1, B2)));
        assertFalse(ok);
        vm.clearMockedCalls();
        _collect(Rank.Senior, L2);
        _settleBid(1, B2);
        assertEq(_cashOf(L2), 1000 * M);
        assertEq(_cashOf(B2), 1000 * M);
    }

    /// The token refuses the fund: its tender cannot be decided, and every lender gets its money back.
    function test_a_blocked_fund_does_not_keep_the_money_of_a_tender() public {
        _twoLoans();
        _openTender(50 * M, 2000, due);
        _offerLoan(L1, 50 * M, 100, 0);
        _block(FUND);
        vm.warp(vault.tender(1).closesAt);
        while (vault.tender(1).step != CountStep.Price) vault.countTender();
        (bool ok,) = _try(OUTSIDER, abi.encodeCall(vault.countTender, ()));
        assertFalse(ok);
        vm.warp(vault.tender(1).closesAt + 1 hours);
        _refundTender(1);
        assertEq(_cashOf(L1), 900 * M);
    }

    function _try(address who, bytes memory data) private returns (bool ok, bytes memory out) {
        vm.prank(who);
        return address(vault).call(data);
    }
}

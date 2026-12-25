// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Shortfall and missed due date, up to the sale.
contract DefaultTest is VaultTest {
    function test_the_reserve_prevents_the_seizure() public {
        _twoLoans(); // 150 owed
        _register(X1, 0, 50 * M);
        _setPrice(64);
        assertEq(_outcome(_lend(L1, 1)), NOT_COVERED); // short without the reserve
        assertTrue(_holds()); // covered with it
        assertFalse(_declareShortfall());
        assertEq(uint256(vault.state()), uint256(State.Open));
        assertEq(_outcome(_repay(Rank.Junior, X1, 40 * M)), NOT_COVERED); // juniors wait
    }

    /// Weighted units above the outside position: (240 - 15) x price against 150, then 140 with the reserve.
    function test_exact_thresholds() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        int256[4] memory price = [int256(66), 67, 62, 63];
        for (uint256 i; i < 4; i++) {
            uint256 snapshot = vm.snapshotState();
            _setPrice(price[i]);
            if (i < 2) assertEq(_outcome(_lend(L1, 1)) == DONE, i == 1);
            else assertEq(_holds(), i == 3);
            vm.revertToState(snapshot);
        }
    }

    function test_shortfall_leads_to_a_sale_after_two_proofs() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_report());
        (uint40 alarmAt,,) = vault.alarm();
        assertEq(alarmAt, block.timestamp);
        _fails(IVaultErrors.TooEarly.selector, L1, abi.encodeCall(vault.confirmShortfall, ()));
        vm.warp(block.timestamp + 1 days);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, abi.encodeCall(vault.confirmShortfall, ()));
        _send("confirmShortfall", L2, abi.encodeCall(vault.confirmShortfall, ()));
        assertEq(uint256(vault.state()), uint256(State.Confirming));
        assertTrue(_verdict());
        assertEq(uint256(vault.state()), uint256(State.ForSale));
    }

    function test_borrower_can_cure_during_the_grace_period() public {
        _twoLoans();
        _setPrice(60); // 144 for 150
        assertTrue(_report());
        _addCash(6 * M);
        vm.warp(block.timestamp + 1 days);
        _send("confirmShortfall", L1, abi.encodeCall(vault.confirmShortfall, ()));
        assertFalse(_verdict());
        assertEq(uint256(vault.state()), uint256(State.Open));
        (uint40 alarmAt,,) = vault.alarm();
        assertEq(alarmAt, 0);
    }

    // ---------------------------------------------------------------- missed due date

    function _overdueSale(Rank r, address who) internal returns (bool) {
        vm.warp(due);
        if (!_reportOverdue(r, who)) return false;
        vm.warp(block.timestamp + 1 days);
        _send("confirmOverdue", who, abi.encodeCall(vault.confirmOverdue, (r, who)));
        return _verdict();
    }

    function test_missed_due_date_leads_to_a_sale() public {
        _twoLoans();
        assertTrue(_overdueSale(Rank.Senior, L2));
        assertEq(uint256(vault.state()), uint256(State.ForSale));
        _sell(250 * M, 245 * M);
        _collect(Rank.Senior, L1);
        _collect(Rank.Senior, L2);
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cashOf(L2), 1000 * M);
    }

    function test_missed_junior_due_date_leads_to_a_sale() public {
        _lend(L1, 50 * M);
        _register(X1, 0, 50 * M);
        assertTrue(_overdueSale(Rank.Junior, X1));
        _sell(250 * M, 245 * M);
        _collect(Rank.Senior, L1);
        _collect(Rank.Junior, X1);
        _collect(Rank.Reserve, X1);
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cashOf(X1), 1000 * M);
    }

    function test_paid_loan_cannot_be_declared_overdue() public {
        _twoLoans();
        _repay(Rank.Senior, L2, ALL);
        assertFalse(_overdueSale(Rank.Senior, L2));
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    function test_paying_during_the_grace_period_stops_the_default() public {
        _twoLoans();
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Senior, L2));
        _repay(Rank.Senior, L2, ALL);
        vm.warp(block.timestamp + 1 days);
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior, L2)));
        assertFalse(_verdict());
        assertEq(vault.position(Rank.Senior, L2).overdueSince, 0);
        _close(Rank.Senior, L2);
    }

    function test_nothing_is_overdue_before_its_date() public {
        _twoLoans();
        vm.warp(due - 1);
        bytes memory report = abi.encodeCall(vault.reportOverdue, (Rank.Senior));
        _fails(IVaultErrors.NotDue.selector, L1, report);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, report);
        vm.warp(due);
        _fails(IVaultErrors.NoAlarm.selector, L1, abi.encodeCall(vault.confirmOverdue, (Rank.Senior, L1)));
    }

    // ---------------------------------------------------------------- nothing can block

    function test_vault_unfreezes_if_the_proof_never_comes() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_report());
        vm.warp(block.timestamp + 1 days);
        _send("confirmShortfall", L1, abi.encodeCall(vault.confirmShortfall, ()));
        (, ebool verdict,) = vault.alarm();
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(verdict);
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, abi.encodeCall(vault.unfreeze, ()));
        vm.warp(block.timestamp + 1 hours + 1);
        _send("unfreeze", OUTSIDER, abi.encodeCall(vault.unfreeze, ()));
        _fails(IVaultErrors.WrongState.selector, OUTSIDER, abi.encodeCall(vault.resolveVerdict, (yes, proof)));
        _send("confirmShortfall", L1, abi.encodeCall(vault.confirmShortfall, ())); // the alarm is still on
        assertTrue(_verdict());
    }

    function test_a_false_answer_is_rejected() public {
        _twoLoans();
        _send("reportShortfall", L1, abi.encodeCall(vault.reportShortfall, ()));
        (bool short, bytes memory proof) = decryptPublicWithSignatures(vault.shortfallReport(L1).short);
        assertFalse(short);
        vm.expectRevert();
        vault.proveShortfall(L1, true, proof);
    }
}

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

    function test_shortfall_leads_to_a_sale_after_the_grace_period() public {
        _twoLoans();
        _setPrice(45);
        bytes memory confirm = abi.encodeCall(vault.confirmShortfall, ());
        _fails(IVaultErrors.NoAlarm.selector, L1, confirm);
        assertFalse(_holds());
        vm.warp(block.timestamp + 1 days - 1);
        _fails(IVaultErrors.NoAlarm.selector, L1, confirm);
        vm.warp(block.timestamp + 1);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, confirm);
        _send("confirmShortfall", L2, confirm);
        assertEq(uint256(vault.state()), uint256(State.Confirming));
        assertTrue(_verdict());
        assertEq(uint256(vault.state()), uint256(State.ForSale));
        assertFalse(_inPart());
    }

    function test_borrower_can_cure_during_the_grace_period() public {
        _twoLoans();
        _setPrice(60); // 144 for 150
        assertFalse(_holds());
        _addCash(6 * M);
        vm.warp(block.timestamp + 1 days);
        assertFalse(_confirmShortfall(L1));
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    // ---------------------------------------------------------------- missed due date

    function test_missed_due_date_leads_to_a_sale() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _toFullSale();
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
        assertTrue(_declareOverdue(Rank.Junior, X1));
        _toFullSale();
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
        assertFalse(_declareOverdue(Rank.Senior, L2));
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    function test_paying_during_the_grace_period_stops_the_default() public {
        _twoLoans();
        vm.warp(due + 1 hours);
        _repay(Rank.Senior, L2, ALL);
        assertFalse(_declareOverdue(Rank.Senior, L2));
        _close(Rank.Senior, L2);
    }

    function test_nothing_is_overdue_before_its_date() public {
        _twoLoans();
        vm.warp(due - 1);
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Senior));
        _fails(IVaultErrors.NotDue.selector, L1, confirm);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, confirm);
        vm.warp(due + 1 days - 1);
        _fails(IVaultErrors.TooEarly.selector, L1, confirm);
    }

    // ---------------------------------------------------------------- nothing can block

    function test_vault_unfreezes_if_the_proof_never_comes() public {
        _twoLoans();
        _setPrice(45);
        _holds();
        vm.warp(block.timestamp + 1 days);
        bytes memory confirm = abi.encodeCall(vault.confirmShortfall, ());
        _send("confirmShortfall", L1, confirm);
        bytes memory proof = _bothProofs();
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, abi.encodeCall(vault.unfreeze, ()));
        vm.warp(block.timestamp + 1 hours + 1);
        _send("unfreeze", OUTSIDER, abi.encodeCall(vault.unfreeze, ()));
        (ebool asked,,,,) = vault.verdict();
        assertEq(ebool.unwrap(asked), 0, "nobody should take it for a question that waits");
        bytes memory late = abi.encodeCall(vault.resolveVerdict, (true, false, proof));
        _fails(IVaultErrors.WrongState.selector, OUTSIDER, late);
        _send("confirmShortfall", L1, confirm); // it was not told no, so it can ask again
        assertTrue(_verdict());
    }

    function _bothProofs() internal returns (bytes memory proof) {
        (ebool a, ebool b,,,) = vault.verdict();
        bytes32[] memory h = new bytes32[](2);
        (h[0], h[1]) = (ebool.unwrap(a), ebool.unwrap(b));
        (, proof) = decryptPublicWithSignatures(h);
    }

    function test_a_false_answer_is_rejected() public {
        _twoLoans();
        vm.warp(due + 1 days);
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        bytes memory proof = _bothProofs(); // late, and a part is enough
        bool[2][3] memory lies = [[true, false], [false, true], [false, false]];
        for (uint256 i; i < 3; i++) {
            vm.expectRevert();
            vault.resolveVerdict(lies[i][0], lies[i][1], proof);
        }
        vault.resolveVerdict(true, true, proof);
    }
}

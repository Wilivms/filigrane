// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Nothing is public before the verdict. The attacks listed in docs/DESIGN.md, section 2. See also Privacy.t.sol.
contract SilentAlarmTest is VaultTest {
    bytes internal confirm = abi.encodeCall(FiligraneVault.confirmShortfall, ());

    /// A healthy answer does not start the clock: the fall must have been seen a grace period ago.
    function test_attack_clock_started_in_advance() public {
        _twoLoans();
        assertTrue(_holds());
        vm.warp(block.timestamp + 1 days);
        _setPrice(45);
        assertFalse(_confirmShortfall(L1));
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    function test_attack_an_old_answer_kept_to_skip_the_grace_period() public {
        _twoLoans();
        _setPrice(45);
        assertFalse(_holds());
        vm.warp(block.timestamp + 3 days + 1); // grace, then the alarm window
        _fails(IVaultErrors.NoAlarm.selector, L1, confirm);
    }

    function test_an_answer_counts_until_its_last_second() public {
        _twoLoans();
        _setPrice(45);
        assertFalse(_holds());
        vm.warp(block.timestamp + vault.delays().grace + vault.delays().alarmWindow);
        assertTrue(_confirmShortfall(L1));
    }

    /// The vault recovers, a routine check sees it, then the price falls again: a new grace period is needed.
    function test_attack_an_old_answer_after_a_recovery() public {
        _twoLoans();
        _setPrice(45);
        assertFalse(_holds());
        vm.warp(block.timestamp + 12 hours);
        _setPrice(100);
        assertTrue(_holds());
        vm.warp(block.timestamp + 12 hours);
        _setPrice(45);
        assertFalse(_confirmShortfall(L1));
        assertFalse(_holds());
        vm.warp(block.timestamp + 1 days);
        assertTrue(_confirmShortfall(L1));
    }

    /// A check a second after the last one keeps no new answer, but still voids the old ones.
    function test_a_recovery_counts_even_between_two_kept_answers() public {
        _twoLoans();
        _setPrice(45);
        assertFalse(_holds());
        (, uint8 last) = vault.watches();
        vm.warp(block.timestamp + 1);
        _setPrice(100);
        assertTrue(_holds());
        (, uint8 same) = vault.watches();
        assertEq(last, same);
        _setPrice(45);
        vm.warp(block.timestamp + 1 days);
        assertFalse(_confirmShortfall(L1));
    }

    /// Whatever the rhythm, one answer is always old enough.
    function test_attack_checks_sent_again_and_again() public {
        _twoLoans();
        _setPrice(45);
        uint32[4] memory rhythm = [uint32(10 minutes), 1 hours, 7 hours, 9 hours];
        for (uint256 k; k < 4; k++) {
            uint256 snapshot = vm.snapshotState();
            uint256 end = block.timestamp + 1 days;
            _holds();
            for (; block.timestamp < end; vm.warp(block.timestamp + rhythm[k])) {
                _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
            }
            for (uint256 n; n < 5; n++) {
                uint256 now_ = vm.snapshotState();
                assertTrue(_confirmShortfall(L1));
                vm.revertToState(now_);
                vm.warp(block.timestamp + rhythm[k]);
                _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
            }
            vm.revertToState(snapshot);
        }
    }

    function test_attack_a_lender_freezes_the_vault_again_and_again() public {
        _twoLoans();
        assertTrue(_holds());
        vm.warp(block.timestamp + 1 days);
        assertFalse(_confirmShortfall(L1));
        assertEq(vault.refusedAt(L1, false), block.timestamp);
        _fails(IVaultErrors.TooEarly.selector, L1, confirm);
        assertFalse(_confirmShortfall(L2)); // the others keep their right
        vm.warp(block.timestamp + 1 days);
        assertFalse(_confirmShortfall(L1));
    }

    /// The same limit for a paid lender who keeps claiming a missed payment.
    function test_attack_a_paid_lender_freezes_the_vault() public {
        _twoLoans();
        _repay(Rank.Senior, L2, ALL);
        assertFalse(_declareOverdue(Rank.Senior, L2));
        bytes memory again = abi.encodeCall(vault.confirmOverdue, (Rank.Senior));
        _fails(IVaultErrors.TooEarly.selector, L2, again);
        _close(Rank.Senior, L2); // and the fund can remove it
        vm.warp(block.timestamp + 1 days);
        _fails(IVaultErrors.NotLender.selector, L2, again);
    }

    function test_a_junior_cannot_ask_for_a_shortfall() public {
        _lend(L1, 10 * M);
        _register(X1, 0, 50 * M);
        _holds();
        vm.warp(block.timestamp + 1 days);
        _fails(IVaultErrors.NotLender.selector, X1, confirm);
    }

    /// The reserve absorbs the fall, then a second fall is not absorbed.
    function test_the_answer_counts_the_reserve() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _setPrice(64);
        assertTrue(_holds());
        _setPrice(60);
        assertFalse(_holds());
    }
}

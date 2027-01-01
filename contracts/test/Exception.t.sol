// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Secret unanimous consent to a lower threshold.
contract ExceptionTest is VaultTest {
    function _allVote(uint64 minimum) internal {
        address[4] memory l = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(l[i], minimum);
        }
    }

    function test_approved_exception_pays_the_fee_then_lowers_the_threshold() public {
        _fourLoans(); // 120 owed, capacity 240
        assertEq(_outcome(_lend(L1, 121 * M)), NOT_COVERED);
        _request(5, 100);
        _vote(L1, 50);
        _vote(L2, 100);
        _vote(L3, 80);
        _vote(L4, 10);
        assertTrue(_endVote());
        assertEq(vault.coverageThreshold(), 95);
        assertEq(_claim(Rank.Senior, L1), 40_400_000);
        assertEq(_claim(Rank.Senior, L4), 20_200_000);
        assertEq(_debt(Rank.Senior), 121_200_000);
        assertEq(_outcome(_lend(L1, 121 * M)), DONE);
    }

    function test_no_need_to_wait_once_everyone_has_voted() public {
        _fourLoans();
        _request(5, 100);
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        _allVote(100);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
    }

    function test_exception_ends_on_its_date() public {
        _fourLoans();
        _request(10, 0);
        _allVote(0);
        assertTrue(_endVote());
        assertEq(_outcome(_lend(L1, 140 * M)), DONE); // 260 owed for 240 of value
        assertTrue(_holds());
        vm.warp(vault.exception().grantedUntil);
        assertEq(vault.coverageThreshold(), 100);
        assertFalse(_holds());
    }

    function test_fee_is_at_most_one_percent_per_point() public {
        _fourLoans();
        _request(2, 10_000);
        _allVote(200);
        assertTrue(_endVote());
        assertEq(_claim(Rank.Senior, L1), 40_800_000);
    }

    function test_one_refusal_or_one_silence_blocks() public {
        _fourLoans();
        _request(5, 100);
        _vote(L1, 50);
        _vote(L2, 101);
        _vote(L3, 80);
        _vote(L4, 10);
        assertFalse(_endVote());
        vm.warp(block.timestamp + 30 days);
        _request(5, 100);
        _vote(L1, 50);
        _vote(L2, 1);
        _vote(L3, 80);
        assertFalse(_endVote());
        assertEq(vault.coverageThreshold(), 100);
        assertEq(_debt(Rank.Senior), 120 * M);
    }

    function test_points_time_and_votes_are_bounded() public {
        _fourLoans();
        (externalEuint64 h, bytes memory p) = _enc(FUND, 1);
        uint40 until = uint40(block.timestamp + 60 days);
        bytes memory again = abi.encodeCall(vault.requestException, (1, until, h, p));
        bytes memory tooMuch = abi.encodeCall(vault.requestException, (11, until, h, p));
        _fails(IVaultErrors.InvalidPoints.selector, FUND, tooMuch);
        bytes memory tooShort = abi.encodeCall(vault.requestException, (1, uint40(block.timestamp + 1 days), h, p));
        _fails(IVaultErrors.InvalidDate.selector, FUND, tooShort);
        _request(6, 100);
        _fails(IVaultErrors.ExceptionInProgress.selector, FUND, again);
        _vote(L1, 0);
        (h, p) = _enc(L1, 0);
        _fails(IVaultErrors.AlreadyVoted.selector, L1, abi.encodeCall(vault.voteOnException, (h, p)));
        (h, p) = _enc(OUTSIDER, 0);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, abi.encodeCall(vault.voteOnException, (h, p)));
        vm.warp(vault.exception().voteEnds);
        (h, p) = _enc(L2, 0);
        _fails(IVaultErrors.TooLate.selector, L2, abi.encodeCall(vault.voteOnException, (h, p)));
        assertFalse(_endVote());
        _fails(IVaultErrors.TooEarly.selector, FUND, again);
    }

    function test_senior_loans_wait_for_the_vote_but_repayments_do_not() public {
        _fourLoans();
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        _request(5, 100);
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _fails(IVaultErrors.ExceptionInProgress.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
        bytes memory admit = abi.encodeCall(vault.admitLender, (Rank.Senior, OUTSIDER));
        _fails(IVaultErrors.ExceptionInProgress.selector, FUND, admit);
        _repay(Rank.Senior, L1, 10 * M);
        assertEq(_claim(Rank.Senior, L1), 30 * M);
    }

    function test_vote_without_a_proof_can_be_abandoned() public {
        _fourLoans();
        _request(5, 100);
        _allVote(0);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, abi.encodeCall(vault.abandonVote, ()));
        vm.warp(block.timestamp + 1 hours + 1);
        _send("abandonVote", OUTSIDER, abi.encodeCall(vault.abandonVote, ()));
        assertEq(_outcome(_lend(L1, M)), DONE);
        assertEq(vault.coverageThreshold(), 100);
    }

    function test_three_lenders_are_not_enough_to_ask() public {
        _lend(L1, 40 * M);
        _lend(L2, 30 * M);
        _lend(L3, 30 * M);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 1);
        uint40 until = uint40(block.timestamp + 60 days);
        bytes memory ask = abi.encodeCall(vault.requestException, (1, until, h, p));
        _fails(IVaultErrors.NotEnoughLenders.selector, FUND, ask);
        _lend(L4, 20 * M);
        _send("requestException", FUND, ask);
    }

    /// @dev Four credits a call: a fifth would take the call close to what Zama computes in one transaction.
    function test_fees_are_paid_four_lenders_at_a_time_and_the_exception_waits_for_the_last() public {
        _fourLoans();
        _lend(X1, 10 * M);
        _request(5, 100);
        _allVote(100);
        _vote(X1, 100);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (yes, proof)));
        _send("creditFees", OUTSIDER, abi.encodeCall(vault.creditFees, ()));
        assertEq(vault.exception().creditsLeft, 1);
        assertEq(vault.coverageThreshold(), 100);
        _send("creditFees", OUTSIDER, abi.encodeCall(vault.creditFees, ()));
        assertEq(vault.coverageThreshold(), 95);
        assertEq(_debt(Rank.Senior), 131_300_000);
    }
}

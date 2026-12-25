// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev What an independent review of the contracts found, one test each. All of them failed before the fixes.
contract ReviewTest is VaultTest {
    bytes internal confirmSenior = abi.encodeCall(vault.confirmOverdue, (Rank.Senior));
    bytes internal confirmJunior = abi.encodeCall(vault.confirmOverdue, (Rank.Junior));

    function _sellPart(address by, uint64 x) internal {
        _invite(by, B1);
        _bid(B1, x);
        _tallyBids();
        assertTrue(_settlePart());
    }

    // ---------------------------------------------------------------- 1. the queue after a partial sale

    /// Friends of the fund, late one after the other, sell a part each time. An honest lender must get its turn.
    function test_attack_friends_keep_an_honest_late_lender_out() public {
        _lendAt(L2, M, 0, due - 1 hours); // friend, due first
        _lend(L1, 50 * M); // honest
        _lendAt(L3, M, 0, due + 1 hours); // friend, due later
        _lendAt(L4, M, 0, due + 1 hours);
        vm.warp(due + 2 days);
        assertTrue(_confirmOverdue(Rank.Senior, L2));
        _sellPart(FUND, 35 * M);

        uint256 resume = block.timestamp + 6 hours; // the time the vault was frozen
        assertEq(vault.overdueFrom(Rank.Senior, L1), resume); // L2 has been paid: it is still seated but does not count
        assertEq(vault.overdueFrom(Rank.Senior, L3), resume + 6 hours);
        vm.warp(resume);
        _fails(IVaultErrors.TooEarly.selector, L3, confirmSenior);
        _fails(IVaultErrors.TooEarly.selector, L4, confirmSenior);
        assertTrue(_confirmOverdue(Rank.Senior, L1)); // nobody could come before
    }

    /// A friend paid and lent to again has a new date, so it goes behind everyone who was already late.
    function test_a_new_loan_goes_to_the_end_of_the_queue() public {
        _lendAt(L2, M, 0, due - 1 hours);
        _lend(L1, 50 * M);
        vm.warp(due + 1 days);
        assertTrue(_confirmOverdue(Rank.Senior, L2));
        _sellPart(FUND, 35 * M);
        _close(Rank.Senior, L2);
        _lendAt(L2, M, 0, uint40(block.timestamp + 1));
        assertEq(vault.overdueFrom(Rank.Senior, L1), block.timestamp + 6 hours);
        vm.warp(block.timestamp + 3 days);
        assertTrue(_confirmOverdue(Rank.Senior, L1));
    }

    /// The fund cannot repay while the vault is frozen, so the grace period of the others must not run out meanwhile.
    function test_a_partial_sale_gives_its_time_back_to_the_fund() public {
        _lend(L2, 5 * M);
        _lendAt(L1, 100 * M, 0, due + 12 hours);
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _tallyBids();
        _sellPart(L1, 35 * M); // 12 hours in all
        _fails(IVaultErrors.TooEarly.selector, L1, confirmSenior);
        assertGe(vault.overdueFrom(Rank.Senior, L1), block.timestamp + 12 hours);
        _repay(Rank.Senior, L1, ALL);
        assertEq(_claim(Rank.Senior, L1), 0);
    }

    // ---------------------------------------------------------------- 2. an exception around a junior due date

    function _friendsVoteYes() internal {
        _request(10, 1000);
        for (uint160 i; i < 4; i++) {
            _vote(address(0x4001 + i), 0);
        }
    }

    function _friendsAndAJunior() internal {
        for (uint160 i; i < 4; i++) {
            _lendAt(address(0x4001 + i), 15 * M, 0, due + 60 days);
        }
        _register(X1, 0, 120 * M); // 96 owed
        _withdraw(0, 100 * M); // leaves 160 of value
    }

    function test_attack_exception_requested_just_before_a_junior_is_late() public {
        _friendsAndAJunior();
        vm.warp(due - 1 hours);
        _friendsVoteYes();
        vm.warp(due);
        assertFalse(_endVote());
        assertEq(_debt(Rank.Senior), 60 * M); // no fee ahead of the junior
    }

    function test_attack_the_proof_of_a_vote_waits_for_a_junior_to_be_late() public {
        _friendsAndAJunior();
        vm.warp(due - 1 days);
        _friendsVoteYes();
        vm.warp(due - 1);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        assertTrue(yes);
        vm.warp(due);
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (true, proof)));
        assertEq(uint256(vault.exception().phase), uint256(VotePhase.None));
        assertEq(vault.coverageThreshold(), 100);
    }

    /// Second-rank lenders do not vote, so an exception must not lower what is kept for a late one.
    function test_attack_an_old_exception_lowers_the_cover_of_a_late_junior() public {
        _friendsAndAJunior();
        _friendsVoteYes();
        assertTrue(_endVote()); // 66 owed to seniors, 59.4 to cover
        vm.warp(block.timestamp + 1);
        uint256 until = vault.exception().grantedUntil;
        assertLt(until, due); // so this loan must fall due sooner
        _registerAt(X2, 1, 10 * M, 0, uint40(until - 10 days)); // 8 owed
        vm.warp(until - 10 days);
        assertEq(vault.coverageThreshold(), 90);
        // 59.4 and 8 must stay out of 160: 92.6 can leave, and 100 units of an asset are worth 80.
        assertEq(_outcome(_withdraw(2, 100 * M)), DONE);
        assertEq(_outcome(_withdraw(1, 15_600_000)), DONE);
        assertEq(_outcome(_withdraw(1, 300_000)), NOT_COVERED); // it would fit with 7.2 for the junior
    }

    /// The reserve of a paid junior can stay locked while prices are low: exactly when an exception is useful.
    function test_a_paid_junior_does_not_block_an_exception() public {
        for (uint160 i; i < 4; i++) {
            _lendAt(address(0x4001 + i), 40 * M, 0, due + 60 days);
        }
        _register(X1, 0, 50 * M);
        vm.warp(due);
        _repay(Rank.Junior, X1, ALL);
        _setPrice(65); // 156 for 160
        _release(X1);
        assertEq(_reserveOf(X1), 10 * M);
        _friendsVoteYes();
        assertTrue(_endVote());
    }

    // ---------------------------------------------------------------- 3. a rival measures a late claim

    /// A few free bids of the same rival must all get the same answer, whatever the claim.
    function test_attack_a_rival_measures_a_late_claim_with_free_bids() public {
        _lendAt(L1, 10 * M, 0, due + 60 days);
        _lend(L2, 51_234_567);
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _tallyBids(); // second round: 60% of 75 is 45
        for (uint160 i; i < 5; i++) {
            address b = address(0x7001 + i);
            _fund(b, 1000 * M);
            _invite(L1, b);
            assertEq(_outcome(_bid(b, uint64(46 + 2 * i) * M)), DONE);
        }
        _tallyBids();
        assertTrue(_settlePart()); // 54 pays 51.2
    }

    // ---------------------------------------------------------------- 4. a paid position that never closes

    function test_attack_two_juniors_stop_a_paid_position_from_closing() public {
        _register(X1, 0, 5 * M);
        _register(X2, 0, 5 * M);
        _repay(Rank.Junior, X1, ALL);
        _repay(Rank.Junior, X2, ALL);
        _release(X1);
        _release(X2);
        _offer(X1, X2, 0);
        bytes memory ask = abi.encodeCall(vault.requestClose, (Rank.Junior, X1));
        _send("requestClose", FUND, ask);
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Junior, X1).closeCheck);
        bytes memory purchase = _buyData(X2, X1);
        _fails(IVaultErrors.TooEarly.selector, X2, purchase);
        uint256 snapshot = vm.snapshotState();
        _send("closePosition", FUND, abi.encodeCall(vault.closePosition, (Rank.Junior, X1, empty, proof)));
        vm.revertToState(snapshot);
        // The fund cannot use this to stop a resale for ever: the same time must pass before it asks again.
        vm.warp(block.timestamp + 1 hours + 1);
        _fails(IVaultErrors.TooEarly.selector, FUND, ask);
        _send("buyPosition", X2, purchase);
        _fails(IVaultErrors.TooEarly.selector, FUND, ask);
        vm.warp(block.timestamp + 1 hours);
        _send("requestClose", FUND, ask);
    }

    function _buyData(address buyer, address seller) internal returns (bytes memory) {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(0), tvUint64(0));
        EncryptedInput memory e = encryptValues(v, address(vault), buyer);
        return
            abi.encodeCall(vault.buyPosition, (seller, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()));
    }

    /// Each repayment, even of nothing, voids the check. It must not give the fund a new request at once.
    function test_attack_the_fund_stops_a_resale_for_ever() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 40 * M);
        bytes memory ask = abi.encodeCall(vault.requestClose, (Rank.Junior, X1));
        _send("requestClose", FUND, ask);
        vm.warp(block.timestamp + 50 minutes);
        _repay(Rank.Junior, X1, 0);
        _fails(IVaultErrors.TooEarly.selector, FUND, ask);
        assertEq(_outcome(_buy(X2, X1, 40 * M, 40 * M)), DONE);
    }

    // ---------------------------------------------------------------- 5, 7, 9. verdicts

    function test_attack_a_refused_verdict_leaves_the_old_alarm_alive() public {
        _twoLoans();
        _setPrice(45);
        assertFalse(_holds());
        vm.warp(block.timestamp + 1 days);
        _setPrice(100);
        assertFalse(_confirmShortfall(L1)); // the vault has just found itself covered
        vm.warp(block.timestamp + 1 days);
        _setPrice(45);
        assertFalse(_confirmShortfall(L2)); // so a new fall has its own grace period
    }

    function test_attack_a_late_lender_waits_for_a_stopped_feed() public {
        _lendAt(L1, 100 * M, 0, due + 60 days);
        _lend(L2, M);
        vm.warp(due + 1 days);
        feeds[0].freeze(block.timestamp - 1 days - 1);
        feeds[1].freeze(block.timestamp - 1 days - 1);
        _fails(IVaultErrors.StalePrice.selector, L2, confirmSenior); // everything would be sold for a claim of 1
        vm.warp(block.timestamp + 2 days); // a dead feed cannot protect the fund for ever
        assertTrue(_confirmOverdue(Rank.Senior, L2));
        assertFalse(_inPart());
    }

    /// Same for a feed that answers nothing at all.
    function test_attack_a_late_lender_waits_for_a_broken_feed() public {
        _lendAt(L1, 100 * M, 0, due + 60 days);
        _lend(L2, M);
        vm.warp(due + 1 days);
        _holds();
        vm.etch(address(feeds[0]), "");
        vm.etch(address(feeds[1]), "");
        _fails(IVaultErrors.StalePrice.selector, L2, confirmSenior);
        vm.warp(block.timestamp + 3 days + 1);
        assertTrue(_confirmOverdue(Rank.Senior, L2));
        assertFalse(_inPart());
    }

    function test_attack_a_feed_stops_during_a_partial_sale() public {
        _lendAt(L1, 180 * M, 0, due + 60 days);
        _lend(L2, M);
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertTrue(_inPart());
        feeds[0].freeze(block.timestamp - 1 days);
        _sellPart(L1, 35 * M); // the last price still counts for a time
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    /// Friends due one minute before each other, and all before the honest lender: one day each at most.
    function test_older_friends_delay_an_honest_lender_by_a_day_each() public {
        address[3] memory friends = [L2, L3, L4];
        for (uint256 i; i < 3; i++) {
            _lendAt(friends[i], M, 0, uint40(due - 3 minutes + i * 1 minutes));
        }
        _lend(L1, 50 * M);
        vm.warp(due + 1 days);
        for (uint256 i; i < 3; i++) {
            assertTrue(_confirmOverdue(Rank.Senior, friends[i]));
            _tallyBids(); // nobody comes to the first round
            _sellPart(FUND, 35 * M);
            vm.warp(vault.overdueFrom(Rank.Senior, i < 2 ? friends[i + 1] : L1));
        }
        assertEq(block.timestamp, due + 4 days);
        assertTrue(_confirmOverdue(Rank.Senior, L1));
    }

    function test_a_refused_shortfall_does_not_delay_a_missed_payment() public {
        _twoLoans();
        vm.warp(due + 23 hours);
        _holds();
        vm.warp(due + 47 hours);
        assertFalse(_confirmShortfall(L1));
        assertTrue(_confirmOverdue(Rank.Senior, L1));
    }

    // ---------------------------------------------------------------- 10. a late lender who cannot be paid

    /// If the cash token refuses the late lender, the partial sale must not start again for ever.
    function test_a_partial_result_that_never_arrives_twice() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        for (uint256 i; i < 2; i++) {
            assertTrue(_inPart());
            _invite(L1, B1);
            _bid(B1, 65 * M);
            _tallyBids();
            vm.warp(block.timestamp + 1 hours + 1);
            _send("restartSale", OUTSIDER, abi.encodeCall(vault.restartSale, ()));
        }
        assertFalse(_inPart());
    }
}

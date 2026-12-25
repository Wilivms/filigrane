// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev One test per attack listed in SECURITY.md.
contract AttacksTest is VaultTest {
    function test_attack_friendly_lenders_cannot_force_an_exception() public {
        _fourLoans();
        address s1 = address(0x7001);
        address s2 = address(0x7002);
        _fund(s1, 0);
        _fund(s2, 80 * M);
        _propose(Rank.Senior, s1, 0, due, 0); // never lends
        _lend(s2, 60 * M);
        _request(5, 0);
        _vote(s1, 0);
        _vote(s2, 0);
        assertFalse(_endVote());
        // A lender with no live loan does not block either.
        vm.warp(block.timestamp + 30 days);
        _request(5, 100);
        address[4] memory l = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(l[i], 90);
        }
        _vote(s2, 0);
        assertTrue(_endVote());
    }

    function test_attack_emptied_lenders_do_not_isolate_the_last_one() public {
        address[4] memory l = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _propose(Rank.Senior, l[i], 0, due, 0);
        }
        _lend(L1, 40 * M);
        _request(5, 100);
        for (uint256 i; i < 4; i++) {
            _vote(l[i], 10);
        }
        assertFalse(_endVote()); // fewer than four live loans
        (externalEuint64 h, bytes memory p) = _enc(FUND, 90);
        uint40 until = uint40(block.timestamp + 60 days);
        _fails(IVaultErrors.TooEarly.selector, FUND, abi.encodeCall(vault.requestException, (5, until, h, p)));
    }

    function test_attack_price_raised_before_a_resale() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 1000 * M);
        uint256 id = _buy(X2, X1, 45 * M, 50 * M);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_cashOf(X2), 1000 * M);
        assertEq(_claim(Rank.Junior, X1), 40 * M);
    }

    function test_attack_claim_repaid_before_a_resale() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 45 * M);
        _repay(Rank.Junior, X1, 40 * M);
        assertEq(_outcome(_buy(X2, X1, 45 * M, 50 * M)), NOT_COVERED);
        assertEq(_cashOf(X2), 1000 * M);
    }

    /// Repaying L2 would leave L1 with 100 owed and 96 of value: refused. Cash for everyone is accepted.
    function test_attack_friendly_lender_repaid_at_the_expense_of_another() public {
        _twoLoans();
        _setPrice(40);
        uint256 id = _repay(Rank.Senior, L2, 50 * M);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_claim(Rank.Senior, L2), 50 * M);
        assertEq(_cashOf(L2), 950 * M);
        _addCash(54 * M);
        assertTrue(_holds());
        uint64 before = _cashOf(FUND);
        assertEq(_outcome(_withdrawCash(54 * M)), NOT_COVERED);
        assertEq(_cashOf(FUND), before);
        _setPrice(100);
        assertEq(_outcome(_withdrawCash(54 * M)), DONE);
        assertEq(_cashOf(FUND), before + 54 * M);
    }

    function test_cure_cash_joins_the_waterfall() public {
        _twoLoans();
        _addCash(10 * M);
        _setPrice(50);
        assertTrue(_declareShortfall());
        _sell(130 * M, 125 * M);
        (,,,,,, uint64[3] memory paid,) = vault.sale();
        assertEq(paid[0], 140 * M);
    }

    function test_attack_clock_started_in_advance() public {
        _twoLoans();
        bytes memory report = abi.encodeCall(vault.reportShortfall, ());
        bytes memory confirm = abi.encodeCall(vault.confirmShortfall, ());
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, report);
        assertFalse(_report()); // healthy: the clock does not start
        (uint40 alarmAt,,) = vault.alarm();
        assertEq(alarmAt, 0);
        vm.warp(block.timestamp + 30 days);
        _setPrice(45);
        _fails(IVaultErrors.NoAlarm.selector, L1, confirm);
        assertTrue(_report());
        vm.warp(block.timestamp + 4 days); // the alarm has expired
        _fails(IVaultErrors.NoAlarm.selector, L1, confirm);
    }

    /// Found during the rewrite: a proof kept from an old dip could start the clock whenever its owner liked.
    function test_attack_old_proof_kept_for_later() public {
        _twoLoans();
        _setPrice(45);
        _send("reportShortfall", L1, abi.encodeCall(vault.reportShortfall, ()));
        (bool short, bytes memory proof) = decryptPublicWithSignatures(vault.shortfallReport(L1).short);
        assertTrue(short);
        _setPrice(100);
        vm.warp(block.timestamp + 1 hours + 1);
        _fails(IVaultErrors.TooLate.selector, L1, abi.encodeCall(vault.proveShortfall, (L1, short, proof)));
    }

    /// Found during the rewrite: with a single report slot, a friendly lender could overwrite the honest one forever.
    function test_attack_friendly_lender_overwrites_the_report() public {
        _twoLoans();
        _setPrice(45);
        _send("reportShortfall", L1, abi.encodeCall(vault.reportShortfall, ()));
        (bool short, bytes memory proof) = decryptPublicWithSignatures(vault.shortfallReport(L1).short);
        _send("reportShortfall", L2, abi.encodeCall(vault.reportShortfall, ()));
        _send("proveShortfall", OUTSIDER, abi.encodeCall(vault.proveShortfall, (L1, short, proof)));
        (uint40 alarmAt,,) = vault.alarm();
        assertEq(alarmAt, block.timestamp);
    }

    function test_attack_single_bidder_offers_almost_nothing() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        uint256 id = _bid(B1, 1);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_cashOf(B1), 1000 * M);
        for (uint256 i; i < 6; i++) {
            if (i == 0) {
                _tallyBids();
                _settle();
            } else {
                _tallyBids();
            }
        }
        (,,, uint256 minimum,,,,) = vault.sale();
        assertEq(minimum, 2000); // never lower while prices are live
        _invite(L1, B1);
        assertEq(_outcome(_bid(B1, 26 * M)), NOT_COVERED); // 20% of 135 is 27
    }

    function test_attack_fake_bidders_fill_every_seat() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        assertEq(vault.invitesPerLender(), 8); // 16 seats for two lenders
        for (uint160 i; i < 8; i++) {
            _invite(L1, address(0x8001 + i));
        }
        bytes memory oneMore = abi.encodeCall(vault.inviteBidder, (address(0x8100)));
        _fails(IVaultErrors.NoInviteLeft.selector, L1, oneMore);
        _invite(L2, B1); // the other lender keeps its own seats
        assertEq(_outcome(_bid(B1, 110 * M)), DONE);
    }

    function test_attack_wasted_invitations_do_not_lock_the_sale() public {
        _lend(L1, 100 * M);
        _default(Rank.Senior, L1);
        for (uint160 i; i < 16; i++) {
            _invite(L1, address(0x8001 + i)); // none of them ever bids
        }
        _tallyBids();
        _invite(L1, B1); // the seats come back at each round
        _fails(IVaultErrors.AlreadyInvited.selector, L1, abi.encodeCall(vault.inviteBidder, (B1)));
        assertEq(_outcome(_bid(B1, 200 * M)), DONE);
    }

    function test_attack_sale_without_buyers_does_not_block() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        for (uint256 i; i < 5; i++) {
            _tallyBids();
        }
        assertEq(uint256(vault.state()), uint256(State.ForSale));
        _sell(30 * M, 28 * M);
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    /// The prototype held the money of a registration between two transactions. Now it is one transaction, so no
    /// default can catch it halfway: refused or late, the lender keeps everything.
    function test_attack_registration_caught_by_a_default() public {
        _twoLoans();
        uint256 id = _propose(Rank.Junior, X1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(X1, 50 * M);
        _setPrice(40);
        assertTrue(_declareShortfall());
        _fails(IVaultErrors.WrongState.selector, X1, abi.encodeCall(vault.register, (id, h, p)));
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_cashOf(address(vault)), 0);
    }

    function test_attack_lender_probes_the_headroom() public {
        _twoLoans();
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (0, h, p)));
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        (h, p) = _enc(L1, 500 * M);
        _send("lend", L1, abi.encodeCall(vault.lend, (id, h, p))); // refused, yet the attempt is spent
        assertEq(_claim(Rank.Senior, L1), 100 * M);
        (h, p) = _enc(L1, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
    }

    function test_attack_repaid_outside_loans_still_reduce_capacity() public {
        for (uint256 i; i < 4; i++) {
            _register(X1, 0, 100 * M);
            _repay(Rank.Junior, X1, 80 * M);
            _release(X1);
        }
        assertEq(_outcome(_lend(L1, 239 * M)), DONE);
    }

    /// Found during the rewrite: tiny repayments must not push back a missed due date.
    function test_attack_tiny_repayments_delay_a_due_date() public {
        _twoLoans();
        vm.warp(due);
        _send("reportOverdue", L2, abi.encodeCall(vault.reportOverdue, (Rank.Senior)));
        (bool unpaid, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L2).overdueCheck);
        _repay(Rank.Senior, L2, 1);
        _send("proveOverdue", L2, abi.encodeCall(vault.proveOverdue, (Rank.Senior, L2, unpaid, proof)));
        vm.warp(block.timestamp + 1 days);
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior, L2)));
        (externalEuint64 h, bytes memory p) = _enc(FUND, 1);
        _fails(IVaultErrors.WrongState.selector, FUND, abi.encodeCall(vault.repay, (Rank.Senior, L2, h, p)));
        assertTrue(_verdict());
    }

    /// Someone else's encrypted input cannot be replayed.
    function test_attack_stolen_input() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(L2, M);
        vm.prank(L1);
        vm.expectRevert();
        vault.lend(id, h, p);
    }

    // ---------------------------------------------------------------- found by the independent review

    function _default(Rank r, address who) internal {
        vm.warp(vault.position(r, who).due);
        assertTrue(_reportOverdue(r, who));
        vm.warp(block.timestamp + 1 days);
        _send("confirmOverdue", who, abi.encodeCall(vault.confirmOverdue, (r, who)));
        assertTrue(_verdict());
        assertEq(uint256(vault.state()), uint256(State.ForSale));
    }

    function test_attack_a_vault_without_senior_lender_can_still_be_sold() public {
        _register(X1, 0, 50 * M);
        _default(Rank.Junior, X1);
        _invite(X1, B1);
        assertEq(_outcome(_bid(B1, 240 * M)), DONE);
        _tallyBids();
        _settle();
        _collect(Rank.Reserve, X1);
        _collect(Rank.Junior, X1);
        assertEq(_cashOf(X1), 1000 * M); // paid in full
    }

    /// The only senior is a friend of the borrower. It waits for the 20% minimum, then invites the borrower's bidder.
    function test_attack_borrower_cannot_buy_back_cheaply_through_a_friend() public {
        address friend = address(0x7777);
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, friend)));
        _register(X1, 0, 100 * M);
        _register(X2, 0, 100 * M);
        _default(Rank.Junior, X1);
        for (uint256 i; i < 3; i++) {
            _tallyBids();
        }
        _invite(friend, B1);
        assertEq(_outcome(_bid(B1, 60 * M)), DONE);
        _invite(X2, B2); // a junior lender brings a real buyer
        assertEq(_outcome(_bid(B2, 230 * M)), DONE);
        _tallyBids();
        _settle();
        _settleBid(_round(), B1);
        assertEq(_cashOf(B1), 1000 * M); // refunded, nothing bought
        address[2] memory x = [X1, X2];
        for (uint256 i; i < 2; i++) {
            _collect(Rank.Reserve, x[i]);
            _collect(Rank.Junior, x[i]);
            assertEq(_cashOf(x[i]), 1000 * M);
        }
    }

    /// @dev Buys with no limit, and expects the plain refusal of an alarmed position.
    function _buyFails(address buyer, address seller) internal {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(ALL), tvUint64(0));
        EncryptedInput memory e = encryptValues(v, address(vault), buyer);
        bytes memory data =
            abi.encodeCall(vault.buyPosition, (seller, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()));
        _fails(IVaultErrors.AlarmActive.selector, buyer, data);
    }

    function test_attack_resale_does_not_skip_the_grace_period() public {
        _register(X1, 0, 50 * M);
        _register(X2, 0, 50 * M);
        _offer(X2, X1, 0);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Junior, X1));
        _repay(Rank.Junior, X1, ALL);
        vm.warp(block.timestamp + 1 days);
        _buyFails(X1, X2); // the old alarm cannot be used for another claim
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Junior, X1));
        _send("confirmOverdue", FUND, confirm);
        assertFalse(_verdict());
        assertEq(_outcome(_buy(X1, X2, 0, 0)), DONE);
        _fails(IVaultErrors.NoAlarm.selector, X1, confirm);
    }

    /// A friend of the borrower raises its price just before the purchase, which then moves nothing.
    function test_attack_a_failed_purchase_does_not_clear_the_alarm() public {
        _register(X1, 0, 50 * M);
        _register(X2, 0, 1 * M);
        _offer(X2, X1, 1000 * M);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Junior, X1));
        _buyFails(X1, X2);
        _withdrawalsAreLocked();
    }

    function test_attack_reselling_an_overdue_position_does_not_lose_the_lock() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 30 * M);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Junior, X1));
        _buyFails(X2, X1);
        _withdrawalsAreLocked();
    }

    function _withdrawalsAreLocked() internal {
        assertEq(_claim(Rank.Junior, X1), 40 * M);
        (externalEuint64 h, bytes memory p) = _enc(FUND, M);
        _fails(IVaultErrors.AlarmActive.selector, FUND, abi.encodeCall(vault.withdraw, (0, h, p)));
    }

    /// A friendly senior loan, or a fee paid to friendly seniors, would take the value ahead of the unpaid lender.
    function test_attack_no_new_senior_debt_after_a_missed_due_date() public {
        uint40 later = due + 30 days;
        address[4] memory friends = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _lendAt(friends[i], 10 * M, 0, later);
        }
        uint256 senior = _propose(Rank.Senior, L4, 0, later, 2000);
        uint256 junior = _propose(Rank.Junior, X2, 0, later, 2000);
        _register(X1, 0, 50 * M);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Junior, X1));
        (externalEuint64 h, bytes memory p) = _enc(L4, 100 * M);
        _fails(IVaultErrors.AlarmActive.selector, L4, abi.encodeCall(vault.lend, (senior, h, p)));
        (h, p) = _enc(X2, 100 * M);
        _fails(IVaultErrors.AlarmActive.selector, X2, abi.encodeCall(vault.register, (junior, h, p)));
        (h, p) = _enc(FUND, 1000);
        _fails(IVaultErrors.AlarmActive.selector, FUND, abi.encodeCall(vault.requestException, (10, later, h, p)));
    }

    function test_attack_an_outsider_cannot_stop_a_position_from_closing() public {
        _register(X1, 0, 50 * M);
        _repay(Rank.Junior, X1, ALL);
        _release(X1);
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Junior, X1).closeCheck);
        _release(X1); // sent by an outsider before the proof arrives
        _send("closePosition", X1, abi.encodeCall(vault.closePosition, (Rank.Junior, X1, empty, proof)));
        assertFalse(vault.position(Rank.Junior, X1).admitted);
    }

    function test_attack_borrower_cannot_empty_the_vault_after_a_missed_due_date() public {
        _addCash(5 * M);
        _register(X1, 0, 50 * M);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Junior, X1));
        (externalEuint64 h, bytes memory p) = _enc(FUND, M);
        _fails(IVaultErrors.AlarmActive.selector, FUND, abi.encodeCall(vault.withdraw, (0, h, p)));
        _fails(IVaultErrors.AlarmActive.selector, FUND, abi.encodeCall(vault.withdrawCash, (h, p)));

        // Once it has paid, the borrower clears the alarm itself. The lender cannot keep the collateral locked.
        _repay(Rank.Junior, X1, ALL);
        vm.warp(block.timestamp + 1 days);
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Junior, X1));
        _fails(IVaultErrors.NotAllowed.selector, OUTSIDER, confirm);
        _send("confirmOverdue", FUND, confirm);
        assertFalse(_verdict());
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE);
        assertEq(_outcome(_withdrawCash(5 * M)), DONE);
    }

    /// Closing an alarmed position must clear its alarm, or withdrawals would stay blocked forever.
    function test_closing_a_position_clears_its_alarm() public {
        _lend(L1, 10 * M);
        vm.warp(due);
        assertTrue(_reportOverdue(Rank.Senior, L1));
        _repay(Rank.Senior, L1, ALL);
        _close(Rank.Senior, L1);
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE);
    }

    function test_attack_an_old_offer_does_not_sell_a_larger_position() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 45 * M);
        _register(X1, 0, 500 * M);
        assertEq(vault.offerOf(X1).buyer, address(0));

        _offer(X1, X2, 500 * M);
        _register(X3, 0, 50 * M);
        _offer(X3, X1, 45 * M);
        assertEq(_outcome(_buy(X1, X3, 45 * M, 0)), DONE); // buying also makes the position larger
        assertEq(vault.offerOf(X1).buyer, address(0));
    }

    function test_attack_no_default_while_fees_are_credited() public {
        for (uint256 i; i < 8; i++) {
            address lender = address(uint160(0x4001 + i));
            if (i > 3) _fund(lender, 1000 * M);
            _lendAt(lender, 12 * M, 0, i == 7 ? uint40(block.timestamp + 2 days) : due);
        }
        address last = address(0x4008);
        _request(10, 1000); // before the alarm: afterwards it is refused
        for (uint256 i; i < 8; i++) {
            _vote(address(uint160(0x4001 + i)), 1000);
        }
        vm.warp(block.timestamp + 2 days);
        assertTrue(_reportOverdue(Rank.Senior, last));
        vm.warp(block.timestamp + 1 days);
        _send("tallyVote", last, abi.encodeCall(vault.tallyVote, ()));
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        _send("resolveVote", last, abi.encodeCall(vault.resolveVote, (ok, proof)));
        _send("creditFees", last, abi.encodeCall(vault.creditFees, ()));
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Senior, last));
        _fails(IVaultErrors.ExceptionInProgress.selector, last, confirm);
        _send("creditFees", OUTSIDER, abi.encodeCall(vault.creditFees, ())); // anyone finishes
        _send("confirmOverdue", last, confirm);
        assertTrue(_verdict());
        assertEq(_claim(Rank.Senior, last), _claim(Rank.Senior, L1));
    }

    function test_attack_a_late_feed_does_not_bring_the_minimum_to_zero() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        for (uint256 i; i < 16; i++) {
            _tallyBids(); // live prices
        }
        feeds[0].freeze(block.timestamp);
        vm.warp(block.timestamp + 1 days + 1);
        (,,, uint256 minimum,,,,) = vault.sale();
        assertEq(minimum, 2000);
        _tallyBids(); // the feed is still stopped when the round ends
        (,,, minimum,,,,) = vault.sale();
        assertEq(minimum, 1000);
    }

    function test_attack_junior_cannot_compare_two_coverage_tests() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        assertEq(_outcome(_release(X1)), UNAVAILABLE); // covered
        _setPrice(20);
        assertEq(_outcome(_release(X1)), UNAVAILABLE); // short, and the answer is the same
    }

    function test_borrower_clears_a_cured_shortfall_alarm() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_report());
        _setPrice(100);
        vm.warp(block.timestamp + 1 days);
        _send("confirmShortfall", FUND, abi.encodeCall(vault.confirmShortfall, ()));
        assertFalse(_verdict());
        _setPrice(45); // a new fall needs a new proof and a new grace period
        _fails(IVaultErrors.NoAlarm.selector, L1, abi.encodeCall(vault.confirmShortfall, ()));
    }

    function test_a_price_too_low_for_the_conversion_is_refused() public {
        feeds[0].set(1000); // 0.00001
        uint256 id = _propose(Rank.Junior, X1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(X1, M);
        _fails(IVaultErrors.PriceTooLow.selector, X1, abi.encodeCall(vault.register, (id, h, p)));
    }

    function test_sale_totals_have_distinct_handles_without_any_junior_loan() public {
        _twoLoans();
        (,, euint64[3] memory debt,) = vault.books();
        assertTrue(euint64.unwrap(debt[0]) != euint64.unwrap(debt[1]));
        assertTrue(euint64.unwrap(debt[1]) != euint64.unwrap(debt[2]));
        assertEq(_debt(Rank.Reserve) + _debt(Rank.Junior), 0);
    }
}

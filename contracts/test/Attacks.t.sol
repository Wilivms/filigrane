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
        _repay(Rank.Senior, L2, 1);
        vm.warp(block.timestamp + 1 days);
        _repay(Rank.Senior, L2, 1);
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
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

    /// @dev A missed payment that ends with the sale of everything.
    function _default(Rank r, address who) internal {
        assertTrue(_declareOverdue(r, who));
        _toFullSale();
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

    /// The due date follows the claim, so the grace period of a late claim that changes hands neither restarts nor ends.
    function test_attack_resale_does_not_change_the_grace_period() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 0);
        vm.warp(due + 1 hours);
        assertEq(_outcome(_buy(X2, X1, 0, 0)), DONE);
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Junior));
        _fails(IVaultErrors.TooEarly.selector, X2, confirm);
        vm.warp(due + 1 days);
        assertFalse(_confirmOverdue(Rank.Junior, X1)); // sold, nothing owed to it
        assertTrue(_confirmOverdue(Rank.Junior, X2));
    }

    function test_attack_reselling_an_overdue_claim_does_not_free_the_collateral() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 30 * M);
        vm.warp(due);
        _buy(X2, X1, 30 * M, 0);
        _withdraw(1, 100 * M);
        assertEq(_outcome(_withdraw(2, 100 * M)), DONE); // the asset left is worth 65 against 40
        assertEq(_outcome(_withdraw(0, 60 * M)), NOT_COVERED);
    }

    /// A friendly senior loan, or a fee paid to friendly seniors, would take the value ahead of the unpaid lender.
    function test_attack_no_new_senior_debt_ahead_of_a_late_junior() public {
        uint40 later = due + 30 days;
        address[4] memory friends = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _lendAt(friends[i], 10 * M, 0, later);
        }
        uint256 senior = _propose(Rank.Senior, L4, 0, later, 0);
        uint256 junior = _propose(Rank.Junior, X2, 2, later, 0);
        _register(X1, 0, 50 * M); // 225 of value, 40 owed to seniors, 40 to X1
        (externalEuint64 h, bytes memory p) = _enc(L4, 160 * M);
        uint256 snapshot = vm.snapshotState();
        assertEq(_outcome(_id(_send("lend", L4, abi.encodeCall(vault.lend, (senior, h, p))))), DONE);
        vm.revertToState(snapshot);
        vm.warp(due);
        assertEq(_outcome(_id(_send("lend", L4, abi.encodeCall(vault.lend, (senior, h, p))))), NOT_COVERED);
        uint256 beforeVote = vm.snapshotState();
        _request(10, 1000);
        for (uint256 i; i < 4; i++) {
            _vote(friends[i], 0);
        }
        assertFalse(_endVote()); // everyone said yes, and the unpaid junior claim made it a no
        vm.revertToState(beforeVote);
        _setPrice(40); // 90 of value, and the loan below would lower it
        (h, p) = _enc(X2, 200 * M);
        assertEq(_outcome(_id(_send("register", X2, abi.encodeCall(vault.register, (junior, h, p))))), NOT_COVERED);
    }

    function test_attack_an_outsider_cannot_stop_a_position_from_closing() public {
        _register(X1, 0, 50 * M);
        _repay(Rank.Junior, X1, ALL);
        _release(X1);
        vm.warp(block.timestamp + vault.delays().proofWindow);
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Junior, X1).closeCheck);
        _send("releaseReserve", OUTSIDER, abi.encodeCall(vault.releaseReserve, (X1))); // before the proof arrives
        _send("closePosition", X1, abi.encodeCall(vault.closePosition, (Rank.Junior, X1, empty, proof)));
        assertFalse(vault.position(Rank.Junior, X1).admitted);
    }

    function test_attack_borrower_cannot_empty_the_vault_after_a_missed_due_date() public {
        _addCash(5 * M);
        _register(X1, 0, 50 * M);
        _withdraw(1, 100 * M);
        uint256 snapshot = vm.snapshotState();
        _withdraw(2, 100 * M);
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE); // before the due date, only seniors hold the collateral
        vm.revertToState(snapshot);

        vm.warp(due);
        _withdraw(2, 100 * M);
        assertEq(_outcome(_withdraw(0, 100 * M)), NOT_COVERED);
        _setPrice(60); // 39 of value and 5 of cash, for 40 owed
        assertEq(_outcome(_withdrawCash(5 * M)), NOT_COVERED);

        _repay(Rank.Junior, X1, ALL); // once it has paid, nothing is locked
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE);
        assertEq(_outcome(_withdrawCash(5 * M)), DONE);
    }

    function test_the_borrower_closes_a_paid_late_position() public {
        _fourLoans();
        _register(X1, 0, 50 * M);
        vm.warp(due);
        _repay(Rank.Junior, X1, ALL);
        _release(X1);
        _send("requestClose", FUND, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Junior, X1).closeCheck);
        _send("closePosition", FUND, abi.encodeCall(vault.closePosition, (Rank.Junior, X1, empty, proof)));
        _request(5, 100);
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
        _request(10, 1000);
        for (uint256 i; i < 8; i++) {
            _vote(address(uint160(0x4001 + i)), 1000);
        }
        vm.warp(block.timestamp + 3 days);
        _send("tallyVote", last, abi.encodeCall(vault.tallyVote, ()));
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        _send("resolveVote", last, abi.encodeCall(vault.resolveVote, (ok, proof)));
        _send("creditFees", last, abi.encodeCall(vault.creditFees, ()));
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Senior));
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

    /// The same attack from a seat without a loan, which owes nothing and is therefore "repaid".
    function test_attack_an_empty_junior_seat_reads_no_coverage() public {
        _twoLoans();
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Junior, X2)));
        assertEq(_outcome(_release(X2)), UNAVAILABLE); // covered
        _setPrice(40);
        assertEq(_outcome(_release(X2)), UNAVAILABLE); // short, and the answer is the same
    }

    /// Anyone may give a reserve back, but not fill the history of a vault in the name of a lender.
    function test_attack_a_stranger_fills_the_history() public {
        _register(X1, 0, 10 * M);
        bytes memory call = abi.encodeCall(vault.releaseReserve, (X1));
        _send("releaseReserve", OUTSIDER, call);
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, call);
        _release(X1); // its lender, and the fund, at any time
        _send("releaseReserve", FUND, call);
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, call);
        vm.warp(block.timestamp + vault.delays().proofWindow);
        _send("releaseReserve", OUTSIDER, call);
    }

    /// The creation is dropped with its block, and another fund creates its vault first. What a lender signed for the
    /// first one must not find the second one at the same address.
    function test_attack_a_dropped_creation_gives_its_address_to_nobody() public {
        address other = address(0xBAD2);
        uint256 before = vm.snapshotState();
        vm.prank(OUTSIDER);
        address honest = factory.createVault(true);
        vm.revertToState(before);
        vm.prank(other);
        assertNotEq(factory.createVault(true), honest);
        vm.prank(OUTSIDER);
        assertEq(factory.createVault(true), honest);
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

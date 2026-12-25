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
        assertEq(_outcome(_bid(B1, 26 * M)), NOT_COVERED); // 20% of 135 is 27
    }

    function test_attack_fake_bidders_fill_every_seat() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, address(0x8001));
        _invite(L1, address(0x8002));
        bytes memory third = abi.encodeCall(vault.inviteBidder, (address(0x8003)));
        _fails(IVaultErrors.NoInviteLeft.selector, L1, third);
        _invite(L2, B1); // the other lender keeps its own seats
        assertEq(_outcome(_bid(B1, 110 * M)), DONE);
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
}

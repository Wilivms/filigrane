// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "./utils/VaultTest.sol";

import {console2} from "forge-std/console2.sol";

/// @dev HCU limits with every seat taken, contract sizes, the clock, and the README example.
contract LimitsTest is VaultTest {
    function _senior(uint256 i) internal pure returns (address) {
        return address(uint160(0x4001 + i));
    }

    function _junior(uint256 i) internal pure returns (address) {
        return address(uint160(0x5001 + i));
    }

    /// `_send` checks 20M HCU and 5M depth on each call. This runs every function with 8 lenders per rank.
    function test_limits_with_full_ranks_and_sixteen_bids() public {
        for (uint256 i; i < 8; i++) {
            if (i > 3) _fund(_senior(i), 1000 * M);
            if (i > 2) _fund(_junior(i), 1000 * M);
            assertEq(_outcome(_lendAt(_senior(i), 12 * M, 200, due)), DONE);
            assertEq(_outcome(_registerAt(_junior(i), uint8(i % 3), 10 * M, 200, due)), DONE);
        }
        _request(10, 100);
        for (uint256 i; i < 8; i++) {
            _vote(_senior(i), 90);
        }
        assertTrue(_endVote());
        for (uint256 i; i < 8; i++) {
            assertEq(_claim(Rank.Senior, _senior(i)), 12_362_400);
        }
        assertTrue(_holds());

        _addCash(3 * M);
        _withdrawCash(1 * M);
        _withdraw(1, 5 * M);
        _repay(Rank.Senior, _senior(7), M);
        _repay(Rank.Junior, _junior(7), ALL);
        _release(_junior(7));
        _close(Rank.Junior, _junior(7));
        _registerAt(_junior(7), 1, 10 * M, 0, due);
        _repay(Rank.Junior, _junior(1), ALL);
        _release(_junior(1));
        _close(Rank.Junior, _junior(1));
        _offer(_junior(4), _junior(1), 9 * M);
        assertEq(_outcome(_buy(_junior(1), _junior(4), 9 * M, 9 * M)), DONE);

        vm.warp(due); // the exception has ended
        _setPrice(30);
        assertTrue(_declareShortfall());
        for (uint256 i; i < 16; i++) {
            address b = address(uint160(0x9000 + i));
            _fund(b, 1000 * M);
            _invite(i < 8 ? _senior(i) : _junior(i - 8), b);
            assertEq(_outcome(_bid(b, uint64(75 + i) * M)), DONE);
        }
        _tallyBids();
        _settle();
        for (uint256 i; i < 16; i++) {
            _settleBid(1, address(uint160(0x9000 + i)));
        }
        for (uint256 i; i < 8; i++) {
            _collect(Rank.Senior, _senior(i));
            if (i != 4) _collect(Rank.Reserve, _junior(i));
        }
        assertEq(_cashOf(address(uint160(0x900F))), 910 * M); // the best bid, 90
        assertLe(_cashOf(address(vault)), 20);
        _printCosts();
    }

    /// The heaviest case of the rules on missed payments: sixteen lenders with a declaration, seven second-rank claims
    /// past their date, then a partial sale with every seat of the bidders taken.
    function test_limits_with_late_claims_declarations_and_a_partial_sale() public {
        uint40 later = due + 60 days;
        for (uint256 i; i < 8; i++) {
            if (i > 3) _fund(_senior(i), 1000 * M);
            if (i > 2) _fund(_junior(i), 1000 * M);
            _lendAt(_senior(i), 5 * M, 200, i == 0 ? due : later);
            _registerAt(_junior(i), uint8(i % 3), 5 * M, 200, i == 7 ? later : due);
            _declare(_senior(i), M, 1000 * M);
            _declare(_junior(i), M, 1000 * M);
        }
        _addCash(3 * M);
        vm.warp(due - 2 days);
        _request(10, 100); // an exception in force makes each test of coverage a little longer
        for (uint256 i; i < 8; i++) {
            _vote(_senior(i), 90);
        }
        assertTrue(_endVote());
        for (uint256 i; i < 8; i++) {
            _declare(_senior(i), 2 * M, 1000 * M);
            _declare(_junior(i), 2 * M, 1000 * M);
        }
        vm.warp(due);
        assertEq(_outcome(_lendAt(_senior(7), 5 * M, 200, later)), DONE);
        assertEq(_outcome(_registerAt(_junior(7), 1, 5 * M, 200, later)), DONE);
        assertEq(_outcome(_withdraw(1, 5 * M)), DONE);
        assertEq(_outcome(_withdrawCash(1 * M)), DONE);
        for (uint256 i; i < WATCHES + 2; i++) {
            vm.warp(block.timestamp + 8 hours);
            _holds();
        }
        assertFalse(_confirmShortfall(_senior(3)));

        address late = _junior(0);
        assertTrue(_declareOverdue(Rank.Junior, late));
        assertTrue(_inPart());
        assertEq(vault.invitesPerLender(), 1);
        for (uint256 i; i < 17; i++) {
            address b = address(uint160(0x9000 + i));
            _fund(b, 1000 * M);
            _invite(i < 8 ? _senior(i) : i < 16 ? _junior(i - 8) : FUND, b);
            assertEq(_outcome(_bid(b, uint64(40 + i) * M)), DONE);
        }
        _tallyBids();
        assertTrue(_settlePart());
        assertEq(_claim(Rank.Junior, late), 0);
        for (uint256 i; i < 17; i++) {
            _settleBid(1, address(uint160(0x9000 + i)));
        }
        assertEq(_cashOf(address(uint160(0x9010))), 944 * M);
        _printCosts();
    }

    /// Eight offers with a declaration each, seven second-rank claims past their date and an exception in force.
    function test_limits_of_a_tender_with_every_seat_taken() public {
        uint32 round = _fullTender(8);
        for (uint256 i; i < 4; i++) {
            _send(string.concat("countTender ", vm.toString(i)), OUTSIDER, abi.encodeCall(vault.countTender, ()));
        }
        vm.warp(due);
        uint256 id = _countTender();
        assertEq(_amount(id), 60 * M);
        assertEq(_amount(id + 1), 0); // the two most expensive get nothing
        assertEq(_amount(id + 2), 0);
        assertEq(_amount(id + 8), 10 * M);
        _refundTender(round);
        assertEq(_cashOf(_senior(0)), 995 * M);
        _printCosts();
    }

    /// The same with four offers: two transactions then do everything.
    function test_limits_of_a_tender_counted_in_two_calls() public {
        uint32 round = _fullTender(4);
        _send("countTender, all the places", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        vm.warp(due);
        uint256 id = _countTender();
        assertEq(_amount(id), 40 * M);
        _refundTender(round);
        _printCosts();
    }

    /// One offer more than the places of one transaction: the count is cut again in small steps.
    function test_limits_of_a_tender_with_five_offers() public {
        uint32 round = _fullTender(5);
        _send("countTender, five offers", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        assertEq(uint256(vault.tender(round).step), uint256(CountStep.Serve));
        vm.warp(due);
        uint256 id = _countTender();
        assertEq(_amount(id), 50 * M);
        _refundTender(round);
    }

    /// @dev Every seat and every declaration taken, and `offers` offers whose closing time has come.
    function _fullTender(uint256 offers) internal returns (uint32 round) {
        uint40 later = due + 60 days;
        for (uint256 i; i < 8; i++) {
            if (i > 3) _fund(_senior(i), 1000 * M);
            if (i > 2) _fund(_junior(i), 1000 * M);
            _lendAt(_senior(i), 5 * M, 200, later);
            _registerAt(_junior(i), uint8(i % 3), 5 * M, 200, due);
        }
        _addCash(3 * M);
        vm.warp(due - 2 days);
        _request(10, 100);
        for (uint256 i; i < 8; i++) {
            _vote(_senior(i), 90);
        }
        assertTrue(_endVote());
        // With every lender in, the count starts at once. It must still be open when the second-rank claims fall due.
        vm.warp(due - (offers == 8 ? 30 minutes : 90 minutes));
        round = _openTender(60 * M, 1500, later + 1);
        for (uint256 i; i < 8; i++) {
            _declare(_senior(i), M, 1000 * M);
            _declare(_junior(i), M, 1000 * M);
            if (i < offers) _offerMoving(_senior(i), 10 * M, uint64(100 * (8 - i)), M);
        }
        if (block.timestamp < vault.tender(round).closesAt) vm.warp(vault.tender(round).closesAt);
    }

    /// @dev Highest cost of each function in this test, for the table of docs/SPEC.md.
    function _printCosts() internal view {
        for (uint256 i; i < names.length; i++) {
            console2.log(names[i], costs[names[i]][0], costs[names[i]][1], costs[names[i]][2]);
        }
    }

    function test_ninth_lender_is_refused() public {
        for (uint256 i; i < 8; i++) {
            _propose(Rank.Senior, _senior(i), 0, due, 0);
        }
        vm.prank(FUND);
        vm.expectRevert();
        vault.admitLender(Rank.Senior, _senior(8));
    }

    /// The whole flow, for each day from today to 31 days ahead.
    function test_clock_from_today_to_31_days_ahead() public {
        uint256 start = block.timestamp;
        for (uint256 day; day <= 31; day++) {
            uint256 snapshot = vm.snapshotState();
            vm.warp(start + day * 1 days);
            due = uint40(block.timestamp + 40 days);
            _lendAt(L1, 100 * M, 100, due);
            _lendAt(L2, 50 * M, 100, due);
            _registerAt(X1, 0, 50 * M, 100, due);
            _repay(Rank.Senior, L1, 11 * M);
            assertEq(_claim(Rank.Senior, L1), 90 * M);
            uint256 middle = vm.snapshotState();
            // Ending 1: the price falls.
            _setPrice(40);
            assertTrue(_declareShortfall());
            _sell(115 * M, 110 * M);
            assertEq(uint256(vault.state()), uint256(State.Settled));
            vm.revertToState(middle);
            // Ending 2: the due date is missed.
            assertTrue(_declareOverdue(Rank.Senior, L2));
            assertTrue(_inPart());
            _invite(L1, B1);
            assertEq(_outcome(_bid(B1, 65 * M)), DONE);
            _tallyBids();
            assertTrue(_settlePart());
            assertEq(uint256(vault.state()), uint256(State.Open));
            // Ending 3: nobody wants a part, so everything is sold.
            assertTrue(_declareOverdue(Rank.Senior, L1));
            _toFullSale();
            _sell(200 * M, 190 * M);
            assertEq(uint256(vault.state()), uint256(State.Settled));
            vm.revertToState(snapshot);
        }
    }

    /// A tender from its opening to the repayment of its loans, for each day from today to 31 days ahead.
    function test_clock_of_a_tender_from_today_to_31_days_ahead() public {
        uint256 start = block.timestamp;
        for (uint256 i; i < 4; i++) {
            _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, _senior(i))));
        }
        for (uint256 day; day <= 31; day++) {
            uint256 snapshot = vm.snapshotState();
            vm.warp(start + day * 1 days);
            uint32 round = _openTender(60 * M, 500, uint40(block.timestamp + 40 days));
            _offerLoan(L1, 40 * M, 300, 0);
            _offerLoan(L2, 40 * M, 200, 0);
            _offerLoan(L3, 40 * M, 600, 0);
            assertEq(_amount(_countTender()), 60 * M);
            _refundTender(round);
            _repay(Rank.Senior, L1, ALL);
            _repay(Rank.Senior, L2, ALL);
            assertEq(_cashOf(L1), 1000 * M + 600_000);
            assertEq(_cashOf(L2), 1000 * M + 800_000);
            vm.revertToState(snapshot);
        }
    }

    /// The secret steps too, for each day from today to 31 days ahead: declaration, private check, vote, resale, release.
    function test_clock_of_the_secret_steps_from_today_to_31_days_ahead() public {
        uint256 start = block.timestamp;
        for (uint256 day; day <= 31; day++) {
            uint256 snapshot = vm.snapshotState();
            vm.warp(start + day * 1 days);
            due = uint40(block.timestamp + 40 days);
            _fourLoans();
            _declare(L1, 20 * M, 40 * M);
            assertEq(_outcome(_lend(L1, 30 * M)), NOT_COVERED); // above its own maximum
            _send("removeDeclaration", L1, abi.encodeCall(vault.removeDeclaration, (L1)));
            _send("checkCoverage", L2, abi.encodeCall(vault.checkCoverage, ()));
            assertTrue(_holds());
            _register(X1, 0, 50 * M);
            _registerAt(X2, 0, 10 * M, 0, due);
            _offer(X1, X2, 40 * M);
            assertEq(_outcome(_buy(X2, X1, 40 * M, 40 * M)), DONE);
            assertEq(_claim(Rank.Junior, X1), 0);
            _request(5, 100);
            _vote(L1, 50);
            _vote(L2, 50);
            _vote(L3, 50);
            _vote(L4, 50);
            assertTrue(_endVote());
            assertEq(vault.coverageThreshold(), 95);
            _repay(Rank.Senior, L1, ALL);
            _close(Rank.Senior, L1);
            assertEq(vault.lenders(Rank.Senior).length, 3);
            vm.revertToState(snapshot);
        }
    }

    /// README example: five lenders, a 35% fall held by the reserve, then a 50% fall and a sale.
    function test_readme_example() public {
        address[5] memory l = [L1, L2, L3, L4, address(0x4005)];
        _fund(l[4], 1000 * M);
        for (uint256 i; i < 5; i++) {
            _lend(l[i], 30 * M);
        }
        _register(X1, 0, 50 * M);
        _setPrice(65);
        assertEq(_outcome(_lend(L1, 1)), NOT_COVERED); // short without the reserve
        assertFalse(_declareShortfall());
        assertEq(uint256(vault.state()), uint256(State.Open));
        _setPrice(50);
        assertTrue(_declareShortfall());
        _sell(145 * M, 140 * M);
        for (uint256 i; i < 5; i++) {
            _collect(Rank.Senior, l[i]);
            assertEq(_cashOf(l[i]), 1000 * M);
        }
        _collect(Rank.Reserve, X1);
        assertEq(_cashOf(X1), 955 * M);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint16, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Vm} from "forge-std/Vm.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../src/interfaces/IVaultEvents.sol";
import "./utils/VaultTest.sol";

/// @dev Blind tender: the rules, each attack listed in docs/DESIGN.md, and a plain copy that computes every result.
contract TenderTest is VaultTest {
    function setUp() public override {
        super.setUp();
        _admit(L1);
        _admit(L2);
        _admit(L3);
        _admit(L4);
    }

    function _admit(address who) internal {
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, who)));
    }

    function _seat(uint256 i) internal pure returns (address) {
        return address(uint160(0x4001 + i));
    }

    /// @dev The faucet gives little at a time.
    function _rich(address who, uint64 amount) internal {
        uint64 most = cash.FAUCET_LIMIT();
        for (uint64 got; got < amount; got += most) {
            cash.mint(who, most);
        }
    }

    function _count(bytes4 selector) internal {
        _fails(selector, OUTSIDER, abi.encodeCall(vault.countTender, ()));
    }

    // ---------------------------------------------------------------- the rule

    /// 60 wanted: 40 at 3%, then 20 of the 50 offered at 5%. The offer at 7% gets nothing.
    function test_the_lowest_rates_are_served_first_each_at_its_own_rate() public {
        uint32 round = _openTender(60 * M, 1000, due);
        _offerLoan(L1, 50 * M, 500, 0);
        _offerLoan(L2, 30 * M, 700, 0);
        _offerLoan(L3, 40 * M, 300, 0);
        assertEq(_cashOf(address(vault)), 120 * M, "locked");
        uint256 id = _countTender();
        assertEq(_amount(id), 60 * M);
        assertEq(_outcome(id), DONE);
        assertEq(_cashOf(FUND), 1060 * M);
        assertEq(_claim(Rank.Senior, L1), 21 * M);
        assertEq(_claim(Rank.Senior, L2), 0);
        assertEq(_claim(Rank.Senior, L3), 41_200_000);
        assertEq(_debt(Rank.Senior), 62_200_000);
        assertEq(_outcome(id + 1), DONE);
        assertEq(_outcome(id + 2), UNAVAILABLE);
        _refundTender(round);
        assertEq(_cashOf(L1), 980 * M);
        assertEq(_cashOf(L2), 1000 * M);
        assertEq(_cashOf(L3), 960 * M);
        assertEq(_cashOf(address(vault)), 0);
        // The loans are ordinary ones from there.
        _repay(Rank.Senior, L1, ALL);
        assertEq(_cashOf(L1), 1001 * M);
    }

    function test_the_first_of_equal_rates_goes_first() public {
        _openTender(50 * M, 1000, due);
        _offerLoan(L2, 40 * M, 300, 0);
        _offerLoan(L1, 40 * M, 300, 0);
        uint256 id = _countTender();
        assertEq(_amount(id + 1), 40 * M);
        assertEq(_amount(id + 2), 10 * M);
    }

    /// Headroom is 240 here. All or nothing, and everyone reads the same "not lent".
    function test_a_tender_that_is_not_covered_lends_nothing() public {
        _openTender(260 * M, 1000, due);
        _offerLoan(L1, 200 * M, 100, 0);
        _offerLoan(L2, 60 * M, 200, 0);
        _offerLoan(L3, 60 * M, 900, 0); // too expensive
        uint256 id = _countTender();
        for (uint256 i; i < 4; i++) {
            assertEq(_outcome(id + i), UNAVAILABLE);
            assertEq(_amount(id + i), 0);
        }
        assertEq(_debt(Rank.Senior), 0);
        _refundTender(1);
        for (uint256 i; i < 3; i++) {
            assertEq(_cashOf(_seat(i)), 1000 * M);
        }
    }

    /// What must be covered is the whole sum at the limit rate, not at the rates of the offers.
    function test_the_interest_counts_in_coverage() public {
        uint256 snapshot = vm.snapshotState();
        _openTender(230 * M, 400, due); // 239.2
        _offerLoan(L1, 230 * M, 300, 0);
        assertEq(_amount(_countTender()), 230 * M);
        vm.revertToState(snapshot);
        _openTender(230 * M, 500, due); // 241.5
        _offerLoan(L1, 230 * M, 300, 0);
        assertEq(_amount(_countTender()), 0);
    }

    /// A fund could ask for a tiny sum and read the lowest rate for the price of its interest.
    function test_an_offer_is_not_served_under_its_least_amount() public {
        _openTender(1 * M, 2000, due);
        _offerLoan(L1, 50 * M, 300, 10 * M);
        _offerLoan(L2, 50 * M, 400, 10 * M);
        uint256 id = _countTender();
        assertEq(_amount(id), 0);
        assertEq(_outcome(id), UNAVAILABLE);
        // Exactly that amount is served.
        _refundTender(1);
        uint256 snapshot = vm.snapshotState();
        _openTender(10 * M, 2000, due);
        _offerLoan(L1, 50 * M, 300, 10 * M);
        assertEq(_amount(_countTender()), 10 * M);
        vm.revertToState(snapshot);
        // Nor when a friend of the fund takes nearly all the sum first: what remains stays unlent.
        _openTender(51 * M, 2000, due);
        _offerLoan(L3, 50 * M, 0, 0);
        _offerLoan(L1, 50 * M, 300, 10 * M);
        id = _countTender();
        assertEq(_amount(id), 50 * M);
        assertEq(_amount(id + 2), 0);
        assertEq(_claim(Rank.Senior, L1), 0);
    }

    /// The last lender that could answer closes the tender, a few seconds later. Until then, nobody can count, and the
    /// fund can cancel. A later closing time never comes back.
    function test_the_tender_closes_when_every_lender_has_answered() public {
        _openTender(60 * M, 1000, due);
        uint256 closes = vault.tender(1).closesAt;
        for (uint256 i; i < 3; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        assertFalse(vault.tender(1).complete);
        _count(IVaultErrors.NoTender.selector);
        bytes memory last = _offerData(_seat(3), 30 * M, 100, 0);
        vm.expectEmit(address(vault)); // the page and the service that counts wait for this
        emit IVaultEvents.TenderCounted(1, CountStep.Rank);
        vm.prank(_seat(3));
        (bool ok,) = address(vault).call(last);
        assertTrue(ok);
        assertTrue(vault.tender(1).complete);
        assertEq(vault.tender(1).closesAt, block.timestamp + 3);
        assertLt(vault.tender(1).closesAt, closes);
        closes = vault.tender(1).closesAt;
        _count(IVaultErrors.NoTender.selector);
        vm.warp(closes);
        // Someone who arrives now is too late, and the count has one proof window.
        address late = _seat(6);
        _fund(late, 100 * M);
        _admit(late);
        _fails(IVaultErrors.TooLate.selector, late, _offerData(late, M, 0, 0));
        uint256 snapshot = vm.snapshotState();
        vm.warp(closes + 1 hours - 1);
        _fails(IVaultErrors.TenderInProgress.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        assertEq(_amount(_countTender()), 60 * M);
        vm.revertToState(snapshot);
        vm.warp(closes + 1 hours);
        _count(IVaultErrors.NoTender.selector);
        _refundTender(1);
        vm.revertToState(snapshot);
        uint256 id = _countTender(); // at once
        assertEq(block.timestamp, closes);
        assertEq(_amount(id), 60 * M);
    }

    /// A lender that joins in the last seconds can still answer, and does not move the closing time further.
    function test_a_lender_that_joins_in_the_last_seconds() public {
        _openTender(60 * M, 1000, due);
        for (uint256 i; i < 4; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        uint256 closes = vault.tender(1).closesAt;
        vm.warp(closes - 1);
        address late = _seat(6);
        _fund(late, 100 * M);
        _admit(late);
        _offerLoan(late, 60 * M, 50, 0);
        assertEq(vault.tender(1).closesAt, closes);
        uint256 id = _countTender();
        assertEq(_amount(id), 60 * M);
        assertEq(_amount(id + 5), 60 * M); // the lowest rate takes everything
    }

    /// When the last answer comes just before the closing time, that time stays.
    function test_the_last_answer_never_moves_the_closing_time_further() public {
        _openTender(60 * M, 1000, due);
        uint256 closes = vault.tender(1).closesAt;
        for (uint256 i; i < 3; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        vm.warp(closes - 2);
        _offerLoan(_seat(3), 30 * M, 100, 0);
        assertEq(vault.tender(1).closesAt, closes);
    }

    /// All the lenders have answered and a price stops: the decision cannot come. The fund cannot leave, as it could have
    /// read the rates in a block that was dropped. One proof window later, everyone gets its money back.
    function test_a_complete_tender_that_cannot_be_decided_ends_by_itself() public {
        _openTender(60 * M, 1000, due);
        uint64 before = _cashOf(L1);
        for (uint256 i; i < 4; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        vm.warp(vault.tender(1).closesAt);
        feeds[1].setBroken(true);
        vault.countTender();
        _count(IVaultErrors.StalePrice.selector);
        _fails(IVaultErrors.TooLate.selector, FUND, abi.encodeCall(vault.cancelTender, ()));
        vm.warp(block.timestamp + 1 hours);
        _refundTender(1);
        assertEq(_cashOf(L1), before);
        feeds[1].setBroken(false);
        _openTender(60 * M, 1000, due);
        for (uint256 i; i < 4; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        assertEq(_amount(_countTender()), 60 * M);
    }

    /// An offer that is not served takes the place of nobody. Otherwise one lender could void every tender for free: the
    /// whole sum at rate zero, with a least amount that can never be reached.
    function test_an_offer_that_is_not_served_blocks_nobody() public {
        _openTender(60 * M, 1000, due);
        _offerLoan(L1, 60 * M, 0, ALL);
        _offerLoan(L2, 40 * M, 100, 0);
        _offerLoan(L3, 40 * M, 200, 0);
        uint256 id = _countTender();
        assertEq(_amount(id), 60 * M);
        assertEq(_amount(id + 1), 0);
        assertEq(_amount(id + 2), 40 * M);
        assertEq(_amount(id + 3), 20 * M);
    }

    /// The fund asks for less than the least amount of a lender, and friends offer around it: whatever their rate, what
    /// they get does not depend on the rate of that lender.
    function test_friends_cannot_measure_a_rate_without_borrowing() public {
        uint256 snapshot = vm.snapshotState();
        for (uint64 rate = 700; rate <= 760; rate += 30) {
            _openTender(9 * M, 2000, due);
            _offerLoan(L1, 50 * M, 730, 10 * M);
            _offerLoan(L2, 9 * M, rate, 0);
            uint256 id = _countTender();
            assertEq(_amount(id + 1), 0);
            assertEq(_amount(id + 2), 9 * M);
            vm.revertToState(snapshot);
            _openTender(20 * M, 2000, due);
            _offerLoan(L1, 50 * M, 730, 10 * M);
            _offerLoan(L3, 19 * M, 0, 0); // one friend takes nearly everything, another one probes the rest
            _offerLoan(L2, 1 * M, rate, 0);
            id = _countTender();
            assertEq(_amount(id + 1), 0);
            assertEq(_amount(id + 3), 1 * M);
            vm.revertToState(snapshot);
        }
    }

    /// The due date is part of the price: an offer is good for the tender that its lender has read, and no other.
    function test_an_offer_does_not_land_in_another_tender() public {
        _openTender(60 * M, 1000, uint40(block.timestamp + 10 days));
        bytes memory data = _offerData(L1, 60 * M, 100, 0);
        _send("cancelTender", FUND, abi.encodeCall(vault.cancelTender, ()));
        _fails(IVaultErrors.NoTender.selector, L1, data);
        _openTender(60 * M, 1000, uint40(block.timestamp + 364 days));
        _fails(IVaultErrors.NoTender.selector, L1, data);
    }

    /// A fund could postpone the loan that it owes tomorrow with a tender for nothing.
    function test_an_old_loan_is_not_postponed_without_a_clear_yes() public {
        uint40 soon = uint40(block.timestamp + 1 days);
        _lendAt(L1, 100 * M, 100, soon);
        _openTender(0, 0, uint40(block.timestamp + 365 days));
        _fails(IVaultErrors.DifferentTerms.selector, L1, _offerData(L1, 50 * M, 500, 0));
        _offerLoan(L2, 50 * M, 500, 0);
        _countTender();
        assertEq(vault.position(Rank.Senior, L1).due, soon);
    }

    // ---------------------------------------------------------------- odd offers

    function test_a_rate_above_the_limit_is_locked_and_not_served() public {
        _openTender(100 * M, 500, due);
        uint256 a = _offerLoan(L1, 40 * M, 501, 0);
        uint256 b = _offerLoan(L2, 40 * M, 500, 0);
        assertEq(_outcome(a), DONE); // nothing tells its lender yet
        assertEq(_amount(a), 40 * M);
        assertEq(_outcome(b), DONE);
        uint256 id = _countTender();
        assertEq(_amount(id + 1), 0);
        assertEq(_amount(id + 2), 40 * M);
    }

    /// The highest rate of a vault is 20%. Brought down to it, an offer at 30% would lend below its rate.
    function test_a_rate_above_the_maximum_is_never_brought_down() public {
        _openTender(100 * M, 5000, due);
        _offerLoan(L1, 40 * M, 3000, 0);
        _offerLoan(L2, 40 * M, ALL, 0);
        _offerLoan(L3, 40 * M, 65_536 + 100, 0); // 1% once cut to 16 bits
        _offerLoan(L4, 40 * M, 2000, 0);
        uint256 id = _countTender();
        assertEq(_amount(id), 40 * M);
        assertEq(_amount(id + 4), 40 * M);
    }

    function test_offers_of_zero_or_without_the_money_count_for_nothing() public {
        _openTender(100 * M, 500, due);
        assertEq(_amount(_offerLoan(L1, 0, 0, 0)), 0);
        uint256 a = _offerLoan(L2, 1001 * M, 0, 0);
        assertEq(_amount(a), 0);
        assertEq(_outcome(a), UNAVAILABLE);
        _rich(L3, MAX_LOAN + 1);
        assertEq(_outcome(_offerLoan(L3, MAX_LOAN + 1, 0, 0)), UNAVAILABLE);
        _offerLoan(L4, 30 * M, 500, 0);
        uint256 id = _countTender();
        assertEq(_amount(id), 30 * M);
        assertEq(_amount(id + 4), 30 * M);
        _refundTender(1);
        assertEq(_cashOf(L2), 1000 * M);
    }

    function test_the_largest_tender_does_not_overflow() public {
        for (uint8 i; i < 3; i++) {
            tokens[i].mint(FUND, 1000 * M);
            _deposit(i, 500 * M);
        }
        for (uint256 i; i < 8; i++) {
            if (i > 3) {
                _fund(_seat(i), 1);
                _admit(_seat(i));
            }
            _rich(_seat(i), MAX_LOAN);
        }
        _addCash(1000 * M);
        _openTender(ALL, ALL, due);
        for (uint256 i; i < 8; i++) {
            assertEq(_outcome(_offerLoan(_seat(i), MAX_LOAN, 2000, MAX_LOAN)), DONE); // the largest offer is accepted
        }
        _countTender();
        assertEq(_debt(Rank.Senior), 0); // far from covered, and no sum wrapped around
        _refundTender(1);
        for (uint256 i; i < 8; i++) {
            assertGe(_cashOf(_seat(i)), MAX_LOAN);
        }
    }

    function test_who_can_do_what() public {
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        bytes memory open = abi.encodeCall(vault.openTender, (due, uint40(block.timestamp + 1 hours), h, h, p));
        _fails(IVaultErrors.NotBorrower.selector, L1, open);
        _fails(IVaultErrors.NoTender.selector, L1, _offerData(L1, M, 0, 0));
        _fails(IVaultErrors.NoTender.selector, FUND, abi.encodeCall(vault.cancelTender, ()));
        _count(IVaultErrors.NoTender.selector);
        _openTender(10 * M, 500, due);
        _fails(IVaultErrors.NotLender.selector, X1, _offerData(X1, M, 0, 0));
        _fails(IVaultErrors.NotBorrower.selector, L1, abi.encodeCall(vault.cancelTender, ()));
        _offerLoan(L1, M, 0, 0);
        _fails(IVaultErrors.AlreadyBid.selector, L1, _offerData(L1, M, 0, 0));
        _count(IVaultErrors.NoTender.selector); // not closed yet
        _fails(IVaultErrors.TenderInProgress.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        _fails(IVaultErrors.NoTender.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (2)));
        _fails(IVaultErrors.NoTender.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (0)));
        vm.warp(block.timestamp + 1 hours);
        _fails(IVaultErrors.TooLate.selector, L2, _offerData(L2, M, 0, 0));
        _fails(IVaultErrors.TooLate.selector, FUND, abi.encodeCall(vault.cancelTender, ()));
    }

    function test_the_dates_of_a_tender() public {
        (externalEuint64 h, bytes memory p) = _enc(FUND, M);
        uint40 now_ = uint40(block.timestamp);
        uint40[2][5] memory bad = [
            [due, now_],
            [due, now_ + 7 days + 1],
            [now_ + 2 hours, now_ + 1 hours], // could be decided on its due date
            [now_ + 365 days + 1, now_ + 1 hours],
            [now_, now_ + 1 hours]
        ];
        for (uint256 i; i < 5; i++) {
            _fails(
                IVaultErrors.InvalidDate.selector,
                FUND,
                abi.encodeCall(vault.openTender, (bad[i][0], bad[i][1], h, h, p))
            );
        }
        uint256 snapshot = vm.snapshotState();
        _send("openTender", FUND, abi.encodeCall(vault.openTender, (due, now_ + 7 days, h, h, p))); // the longest
        vm.revertToState(snapshot);
        _openTender(M, 0, now_ + 2 hours + 1);
        _fails(
            IVaultErrors.TenderInProgress.selector,
            FUND,
            abi.encodeCall(vault.openTender, (due, now_ + 1 hours, h, h, p))
        );
    }

    // ---------------------------------------------------------------- nobody finishes, or it is cut

    function test_if_nobody_finishes_everyone_gets_its_money_back() public {
        _openTender(60 * M, 500, due);
        for (uint256 i; i < 4; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        uint256 closes = vault.tender(1).closesAt;
        vm.warp(closes);
        _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ())); // all are served, nothing is decided
        assertEq(uint256(vault.tender(1).step), uint256(CountStep.Price));
        uint256 snapshot = vm.snapshotState();

        // The last second of the count: no refund yet.
        vm.warp(closes + 1 hours - 1);
        _fails(IVaultErrors.TenderInProgress.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        _countTender();
        assertEq(_debt(Rank.Senior), 60_600_000);
        vm.revertToState(snapshot);

        // One second later: no count any more, refunds only.
        vm.warp(closes + 1 hours);
        _count(IVaultErrors.NoTender.selector);
        _refundTender(1);
        _count(IVaultErrors.NoTender.selector);
        for (uint256 i; i < 4; i++) {
            assertEq(_cashOf(_seat(i)), 1000 * M);
            assertEq(vault.position(Rank.Senior, _seat(i)).due, 0); // no date was taken
        }
        _fails(IVaultErrors.NothingToCollect.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        _openTender(60 * M, 500, due); // and the next one can start
    }

    /// @dev A refund that runs out of gas is skipped and stays due. A wallet that gives the least gas "that works" pays one lender only.
    function test_a_refund_short_of_gas_pays_fewer_lenders_and_loses_nothing() public {
        _openTender(60 * M, 500, due);
        for (uint256 i; i < 4; i++) {
            _offerLoan(_seat(i), 30 * M, 100, 0);
        }
        _send("cancelTender", FUND, abi.encodeCall(vault.cancelTender, ()));
        uint256 state = vm.snapshotState();
        bool partly;
        for (uint256 gas = 200_000; gas < 4_000_000; gas += 200_000) {
            vm.revertToState(state);
            vm.prank(OUTSIDER);
            (bool ok,) = address(vault).call{gas: gas}(abi.encodeCall(vault.refundTender, (1)));
            uint256 paid;
            for (uint256 i; i < 4; i++) {
                bool refunded = vault.tenderOffer(1, _seat(i)).refunded;
                assertEq(_cashOf(_seat(i)), refunded ? 1000 * M : 970 * M); // the mark always says the truth
                if (refunded) paid++;
            }
            assertEq(ok, paid > 0);
            if (paid > 0 && paid < 4) {
                partly = true;
                _refundTender(1); // anyone pays the others
                for (uint256 i; i < 4; i++) {
                    assertEq(_cashOf(_seat(i)), 1000 * M);
                }
            }
        }
        assertTrue(partly);
    }

    function test_the_fund_cancels_before_the_closing_time() public {
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 30 * M, 100, 0);
        _send("cancelTender", FUND, abi.encodeCall(vault.cancelTender, ()));
        _count(IVaultErrors.NoTender.selector);
        // The refund of an old tender stays possible during a new one, and never touches the new one.
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 40 * M, 100, 0);
        _refundTender(1);
        assertEq(_cashOf(L1), 960 * M);
        assertEq(_cashOf(address(vault)), 40 * M);
        _countTender();
        _refundTender(2);
        assertEq(_claim(Rank.Senior, L1), 40_400_000);
        assertEq(_cashOf(address(vault)), 0);
    }

    function test_a_tender_without_offers_ends() public {
        _openTender(60 * M, 500, due);
        _countTender();
        assertEq(uint256(vault.tender(1).phase), uint256(TenderPhase.Ended));
        _fails(IVaultErrors.NothingToCollect.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        _openTender(60 * M, 500, due);
    }

    /// A sale ends it at once, and the return to normal life after a partial sale does not bring it back.
    function test_a_sale_ends_the_tender_for_good() public {
        uint40 soon = uint40(block.timestamp + 1 days);
        _lendAt(L1, 20 * M, 0, soon);
        vm.warp(uint256(soon) + 1 days);
        _openTender(60 * M, 500, due);
        _offerLoan(L2, 30 * M, 100, 0);
        _send("confirmOverdue", L1, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        _fails(IVaultErrors.WrongState.selector, L3, _offerData(L3, M, 0, 0)); // frozen while the proof is awaited
        _count(IVaultErrors.WrongState.selector);
        assertTrue(_verdict());
        assertTrue(_inPart());
        _refundTender(1);
        assertEq(_cashOf(L2), 1000 * M);
        _invite(L1, B1);
        _bid(B1, 35 * M);
        vm.warp(block.timestamp + 6 hours);
        _tallyBids();
        assertTrue(_settlePart());
        assertEq(uint256(vault.state()), uint256(State.Open));
        assertEq(uint256(vault.tender(1).phase), uint256(TenderPhase.Ended));
        _count(IVaultErrors.NoTender.selector);
        assertEq(_cashOf(L1), 1000 * M);
        // Paid by the partial sale, L1 left the queue of the late lenders. A new loan brings it back.
        assertTrue(vault.position(Rank.Senior, L1).served);
        _openTender(20 * M, 500, due);
        _offerMoving(L1, 20 * M, 100, 0);
        _countTender();
        assertEq(_claim(Rank.Senior, L1), 20_200_000);
        assertFalse(vault.position(Rank.Senior, L1).served);
    }

    /// Each offer counts as a loan, so that no sum of claims can overflow.
    function test_offers_count_in_the_most_loans_of_a_vault() public {
        bytes32 slot = _loanCountSlot();
        uint256 word = uint256(vm.load(address(vault), slot));
        uint256 at = _loanCountOffset;
        word = (word & ~(uint256(type(uint32).max) << at)) | (uint256(MAX_LOANS - 1) << at);
        vm.store(address(vault), slot, bytes32(word));
        _openTender(20 * M, 500, due);
        _offerLoan(L1, M, 0, 0);
        _fails(IVaultErrors.TooManyLoans.selector, L2, _offerData(L2, M, 0, 0));
    }

    uint256 private _loanCountOffset;

    /// @dev Found by watching what a loan changes: the only 32 bits of the vault that go up by one with each one.
    function _loanCountSlot() private returns (bytes32 slot) {
        uint256 id = _propose(Rank.Senior, L3, 0, due, 0);
        bytes32[8] memory before;
        for (uint256 i; i < 8; i++) {
            before[i] = vm.load(address(vault), bytes32(i));
        }
        (externalEuint64 h, bytes memory p) = _enc(L3, M);
        _send("lend", L3, abi.encodeCall(vault.lend, (id, h, p)));
        uint256 found;
        for (uint256 i; i < 8; i++) {
            uint256 change = uint256(vm.load(address(vault), bytes32(i))) ^ uint256(before[i]);
            for (uint256 at; at < 256; at += 8) {
                if (change != uint256(1) << at) continue;
                (slot, _loanCountOffset) = (bytes32(i), at);
                found++;
            }
        }
        assertEq(found, 1);
    }

    /// Money of a tender is not money of the vault: a full sale pays without it.
    function test_a_full_sale_does_not_spend_the_offers() public {
        _lend(L1, 100 * M);
        _setPrice(30);
        _holds();
        vm.warp(block.timestamp + 1 days);
        _openTender(60 * M, 500, due);
        _offerLoan(L2, 500 * M, 0, 0);
        assertTrue(_confirmShortfall(L1));
        _sell(75 * M, 74 * M);
        _collect(Rank.Senior, L1);
        assertEq(_cashOf(L1), 975 * M);
        for (uint256 i; i < 2; i++) {
            _settleBid(1, i == 0 ? B1 : B2);
        }
        assertEq(_cashOf(address(vault)), 500 * M);
        _refundTender(1);
        assertEq(_cashOf(L2), 1000 * M);
    }

    /// A token may refuse one address. The others are paid, and that one can be tried again.
    function test_a_refused_refund_blocks_nobody() public {
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 30 * M, 600, 0);
        _offerLoan(L2, 30 * M, 600, 0);
        _countTender();
        bytes memory refused = abi.encodeWithSignature(
            "confidentialTransfer(address,bytes32)", L1, euint64.unwrap(vault.tenderOffer(1, L1).locked)
        );
        vm.mockCallRevert(address(cash), refused, "refused");
        _refundTender(1);
        assertEq(_cashOf(L1), 970 * M);
        assertEq(_cashOf(L2), 1000 * M);
        _fails(IVaultErrors.NothingToCollect.selector, OUTSIDER, abi.encodeCall(vault.refundTender, (1)));
        vm.clearMockedCalls();
        _refundTender(1);
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cashOf(L2), 1000 * M);
    }

    // ---------------------------------------------------------------- with the rest of the vault

    function test_no_vote_during_a_tender_and_no_tender_during_a_vote() public {
        _fourLoans();
        uint256 snapshot = vm.snapshotState();
        _openTender(60 * M, 500, due);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 100);
        uint40 until = uint40(block.timestamp + 60 days);
        bytes memory request = abi.encodeCall(vault.requestException, (5, until, h, p));
        _fails(IVaultErrors.TenderInProgress.selector, FUND, request);
        vm.warp(block.timestamp + 2 hours); // nobody counted: it blocks nothing any more
        _send("requestException", FUND, request);
        vm.revertToState(snapshot);
        _request(5, 100);
        bytes memory open = abi.encodeCall(vault.openTender, (due, uint40(block.timestamp + 1 hours), h, h, p));
        _fails(IVaultErrors.ExceptionInProgress.selector, FUND, open);
    }

    /// The maximums are tested at the start of the count: no other debt can come in before the decision.
    function test_no_other_debt_during_the_count() public {
        uint256 senior = _propose(Rank.Senior, L4, 0, due, 0);
        uint256 junior = _propose(Rank.Junior, X1, 0, due, 0);
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 30 * M, 100, 0);
        uint256 own = _propose(Rank.Senior, L1, 0, due, 0);
        _declare(L2, M, 1000 * M); // still possible while offers come in
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _fails(IVaultErrors.TenderInProgress.selector, L1, abi.encodeCall(vault.lend, (own, h, p))); // has an offer
        vm.warp(block.timestamp + 1 hours);
        (h, p) = _enc(L4, M);
        _fails(IVaultErrors.TenderInProgress.selector, L4, abi.encodeCall(vault.lend, (senior, h, p)));
        (h, p) = _enc(X1, M);
        _fails(IVaultErrors.TenderInProgress.selector, X1, abi.encodeCall(vault.register, (junior, h, p)));
        _fails(IVaultErrors.TenderInProgress.selector, L2, _declareData(L2, 5 * M, 1000 * M));
        _countTender();
        (h, p) = _enc(L4, M);
        _send("lend", L4, abi.encodeCall(vault.lend, (senior, h, p)));
    }

    /// An own maximum leaves out one offer, and never cancels the tender of the others.
    function test_a_low_maximum_only_leaves_out_its_own_offer() public {
        _openTender(100 * M, 1000, due);
        _offerLoan(L1, 50 * M, 0, 0);
        _offerLoan(L2, 60 * M, 100, 0);
        _offerLoan(L3, 60 * M, 200, 0);
        _declare(L1, 0, 0);
        _declare(L2, 5 * M, 115 * M); // the tender filled at its limit: 110, and 5 declared
        uint256 id = _countTender();
        assertEq(_amount(id + 1), 0);
        assertEq(_amount(id + 2), 60 * M);
        assertEq(_amount(id + 3), 40 * M);
    }

    /// The debt is counted when it is decided, with the claims that fell late meanwhile.
    function test_a_junior_claim_that_falls_late_counts_in_the_decision() public {
        uint40 soon = uint40(block.timestamp + 90 minutes);
        _registerAt(X1, 0, 50 * M, 0, soon); // claim of 40
        _openTender(190 * M, 0, due); // the vault covers 225
        _offerLoan(L1, 190 * M, 0, 0);
        vm.warp(block.timestamp + 1 hours);
        _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        uint256 snapshot = vm.snapshotState();
        assertEq(_amount(_countTender()), 190 * M);
        vm.revertToState(snapshot);
        vm.warp(soon);
        assertEq(_amount(_countTender()), 0);
    }

    /// During the count nothing leaves the vault, so the fund cannot make it fail. Before and after, it can take out what
    /// is not needed.
    function test_the_fund_cannot_make_it_fail_by_taking_collateral_out() public {
        _openTender(200 * M, 0, due);
        _offerLoan(L1, 200 * M, 0, 0);
        vm.warp(block.timestamp + 1 hours);
        _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        (externalEuint64 h, bytes memory p) = _enc(FUND, 100 * M);
        _fails(IVaultErrors.TenderInProgress.selector, FUND, abi.encodeCall(vault.withdraw, (0, h, p)));
        uint256 id = _countTender();
        assertEq(_amount(id), 200 * M);
        _refundTender(1);
        assertEq(_cashOf(L1), 800 * M);
        assertEq(_outcome(_withdraw(0, 100 * M)), NOT_COVERED);
    }

    function test_the_decision_waits_for_a_stopped_feed() public {
        _openTender(60 * M, 0, due);
        _offerLoan(L1, 60 * M, 0, 0);
        vm.warp(block.timestamp + 1 hours);
        _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        uint256 snapshot = vm.snapshotState();
        feeds[1].setBroken(true);
        _count(IVaultErrors.StalePrice.selector);
        vm.warp(block.timestamp + 1 hours);
        _refundTender(1);
        assertEq(_cashOf(L1), 1000 * M);
        vm.revertToState(snapshot);
        assertEq(_amount(_countTender()), 60 * M);
    }

    // ---------------------------------------------------------------- dates and seats

    /// Everyone that took part gets the date, served or not. The next tender may only move it later.
    function test_the_date_moves_for_everyone_and_only_later() public {
        _openTender(30 * M, 500, due);
        _offerLoan(L1, 30 * M, 100, 0);
        _offerLoan(L2, 30 * M, 200, 0);
        assertEq(vault.position(Rank.Senior, L2).due, 0);
        _countTender();
        assertEq(vault.position(Rank.Senior, L1).due, due);
        assertEq(vault.position(Rank.Senior, L2).due, due);
        assertEq(vault.position(Rank.Senior, L3).due, 0);
        _openTender(30 * M, 500, due - 1);
        bytes memory earlier = _offerData(L2, 30 * M, 0, 0, vault.tenderRound(), true);
        _fails(IVaultErrors.DifferentTerms.selector, L2, earlier); // never to an earlier date
        _offerLoan(L3, M, 0, 0);
        _countTender();
        _openTender(30 * M, 500, due + 1);
        _fails(IVaultErrors.DifferentTerms.selector, L2, _offerData(L2, 30 * M, 0, 0)); // only with a clear yes
        _offerMoving(L2, 30 * M, 0, 0); // without closing its empty position, which would say that it was not served
        _countTender();
        assertEq(_claim(Rank.Senior, L2), 30 * M);
        assertEq(vault.position(Rank.Senior, L2).due, due + 1);
    }

    function test_a_seat_with_an_offer_cannot_be_closed() public {
        _send("requestClose", L1, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L1).closeCheck);
        _openTender(30 * M, 500, due);
        _offerLoan(L1, 30 * M, 100, 0);
        bytes memory close = abi.encodeCall(vault.closePosition, (Rank.Senior, L1, empty, proof));
        _fails(IVaultErrors.TenderInProgress.selector, OUTSIDER, close);
        _countTender();
        _fails(IVaultErrors.NothingToProve.selector, OUTSIDER, close); // the claim has changed since
        _close(Rank.Senior, L2); // a seat without an offer closes as usual
    }

    function test_a_loan_of_a_tender_can_default() public {
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 60 * M, 500, 0);
        _countTender();
        assertTrue(_declareOverdue(Rank.Senior, L1));
        assertTrue(_inPart());
        _invite(L1, B1);
        _bid(B1, 130 * M);
        _tallyBids();
        assertTrue(_settlePart());
        assertEq(_cashOf(L1), 940 * M + 63 * M);
    }

    // ---------------------------------------------------------------- who reads what

    function _readers(bytes32 h, address a, address b, string memory what) internal view {
        address[7] memory people = [FUND, L1, L2, L3, L4, X1, OUTSIDER];
        assertTrue(h != 0, what);
        assertFalse(_acl().isAllowedForDecryption(h), what);
        for (uint256 i; i < people.length; i++) {
            assertEq(_acl().persistAllowed(h, people[i]), people[i] == a || people[i] == b, what);
        }
    }

    function _checkReaders() internal view {
        Tender memory t = vault.tender(1);
        _readers(euint64.unwrap(t.asked), FUND, FUND, "sum");
        _readers(euint16.unwrap(t.rate), FUND, FUND, "limit rate");
        _readers(euint64.unwrap(t.most), address(0), address(0), "most");
        if (euint64.unwrap(t.lent) != 0) {
            _readers(euint64.unwrap(t.lent), address(0), address(0), "lent, before coverage");
            _readers(euint64.unwrap(t.owed), address(0), address(0), "owed, before coverage");
        }
        for (uint256 i; i < t.lenders.length; i++) {
            address who = t.lenders[i];
            TenderOffer memory o = vault.tenderOffer(1, who);
            _readers(euint64.unwrap(o.locked), who, who, "locked");
            _readers(euint16.unwrap(o.rate), who, who, "rate"); // not even the fund
            _readers(euint64.unwrap(o.least), who, who, "least");
            if (euint64.unwrap(o.claim) == 0) continue;
            _readers(euint64.unwrap(o.wanted), address(0), address(0), "wanted");
            _readers(euint8.unwrap(o.place), address(0), address(0), "place");
            _readers(euint64.unwrap(o.part), address(0), address(0), "part, before coverage");
            _readers(euint64.unwrap(o.claim), address(0), address(0), "claim, before coverage");
        }
        for (uint256 i; i < vault.operationsCount(); i++) {
            Operation memory op = vault.operation(i);
            if (op.kind != Kind.TenderLoan && op.kind != Kind.TenderOffer) continue;
            address other = op.counterparty == address(0) ? op.actor : op.counterparty;
            _readers(euint64.unwrap(op.amount), op.actor, other, "amount");
            _readers(euint8.unwrap(op.outcome), op.actor, other, "outcome");
        }
    }

    function test_who_can_read_a_tender() public {
        _openTender(60 * M, 500, due);
        _offerLoan(L1, 50 * M, 100, M);
        _offerLoan(L2, 50 * M, 200, M);
        _offerLoan(L3, 50 * M, 900, M);
        _checkReaders();
        vm.warp(block.timestamp + 1 hours);
        _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ()));
        _checkReaders();
        _countTender();
        _checkReaders();
        _refundTender(1);
        _checkReaders();
    }

    /// Filled, half filled, not covered, too expensive: same gas, same events, same public state.
    function test_a_tender_looks_the_same_whatever_its_result() public {
        uint64[4] memory asked = [80 * M, 40 * M, 300 * M, 80 * M];
        uint64[4] memory limit = [uint64(500), 500, 500, 10];
        uint256 snapshot = vm.snapshotState();
        bytes32[4] memory seen;
        for (uint256 i; i < 4; i++) {
            vm.recordLogs();
            _openTender(asked[i], limit[i], due);
            _offerLoan(L1, i == 2 ? 250 * M : 40 * M, 100, 0);
            _offerLoan(L2, 40 * M, 200, 0);
            vm.warp(block.timestamp + 1 hours);
            for (uint256 k; k < 3; k++) {
                vm.prank(OUTSIDER);
                uint256 before = gasleft();
                if (k < 2) vault.countTender();
                else vault.refundTender(1);
                seen[i] = keccak256(abi.encode(seen[i], before - gasleft()));
            }
            Vm.Log[] memory l = vm.getRecordedLogs();
            for (uint256 k; k < l.length; k++) {
                if (l[k].emitter != address(vault) && l[k].emitter != address(cash)) continue;
                seen[i] = keccak256(abi.encode(seen[i], l[k].topics.length, l[k].topics[0], l[k].data.length));
            }
            Tender memory t = vault.tender(1);
            seen[i] = keccak256(abi.encode(seen[i], t.phase, t.step, t.due, t.closesAt, vault.state()));
            for (uint256 k; k < 4; k++) {
                seen[i] = keccak256(abi.encode(seen[i], vault.position(Rank.Senior, _seat(k)).due));
            }
            uint64 lent = _debt(Rank.Senior);
            assertEq(lent > 0, i < 2, "the four cases differ in secret");
            vm.revertToState(snapshot);
            assertEq(seen[i], seen[0], "and not in public");
        }
    }

    /// The fund without headroom, raising its limit tender after tender, always reads the same answer.
    function test_a_fund_without_headroom_cannot_find_the_lowest_rate() public {
        _withdraw(0, 100 * M);
        _withdraw(1, 100 * M);
        _withdraw(2, 100 * M);
        for (uint64 limit = 100; limit <= 500; limit += 200) {
            uint32 round = _openTender(50 * M, limit, due);
            _offerLoan(L1, 50 * M, 300, 0);
            uint256 id = _countTender();
            assertEq(_outcome(id), UNAVAILABLE);
            assertEq(_amount(id), 0);
            assertEq(_outcome(id + 1), UNAVAILABLE);
            _refundTender(round);
        }
    }

    /// The fund keeps the headroom it wants, and a friend offers around the lender it wants to measure. If the answer
    /// depended on who was served, a fund could find a rate exactly and never borrow from that lender.
    function test_the_answer_does_not_depend_on_who_is_served() public {
        _withdraw(0, 100 * M);
        _withdraw(1, 100 * M);
        _withdraw(2, 81_250_000); // 15 left
        for (uint64 friend = 700; friend <= 760; friend += 30) {
            uint32 round = _openTender(20 * M, 2000, due);
            _offerLoan(L1, 50 * M, 730, 11 * M);
            _offerLoan(L2, 10 * M, friend, 0); // 10 lent if it comes first, 20 if it does not
            assertEq(_amount(_countTender()), 0);
            _refundTender(round);
        }
    }

    // ---------------------------------------------------------------- random tenders against a plain copy

    struct Plain {
        uint256 x;
        uint256 rate;
        uint256 least;
        uint256 part;
        uint256 claim;
        bool out;
    }

    /// Two to eight lenders, any order, ties, zeros, maximums, late claims and an exception in force.
    /// forge-config: default.fuzz.runs = 128
    function testFuzz_a_tender_matches_the_plain_copy(uint256 seed) public {
        uint256 n = 2 + seed % 7;
        uint256 old = (seed >> 8) % 100 * M;
        if (old > 0) _lend(L1, uint64(old));
        for (uint256 i = 4; i < n; i++) {
            _fund(_seat(i), 1000 * M);
            _admit(_seat(i));
        }
        uint256 asked = (seed >> 16) % (260 * M);
        uint256 limit = (seed >> 48) % 24 * 100;
        _openTender(uint64(asked), uint64(limit), due);
        limit = limit > 2000 ? 2000 : limit;
        uint256 most = old + asked + asked * limit / 10_000;
        Plain[] memory o = new Plain[](n);
        for (uint256 i; i < n; i++) {
            uint256 g = uint256(keccak256(abi.encode(seed, i)));
            o[i].x = g % 5 == 0 ? 0 : (g >> 8) % (120 * M);
            o[i].rate = (g >> 40) % 12 * 200; // often equal, sometimes above 20%
            o[i].least = (g >> 60) % 3 == 0 ? (g >> 64) % (60 * M) : 0;
            if ((g >> 100) % 4 == 0) {
                uint256 maximum = (g >> 104) % 2 == 0 ? most : most == 0 ? 0 : most - 1;
                _declare(_seat(i), 0, uint64(maximum));
                o[i].out = maximum < most;
            }
            _offerLoan(_seat(i), uint64(o[i].x), uint64(o[i].rate), uint64(o[i].least));
        }
        _setPrice(int256(60 + (seed >> 80) % 60));
        (uint256 lent, uint256 owed) = _plain(o, asked, limit);
        bool covered = most * 100 <= 240 * M * (60 + (seed >> 80) % 60);
        uint256 id = _countTender();
        _refundTender(1);
        assertEq(_amount(id), covered ? lent : 0, "lent");
        assertEq(_debt(Rank.Senior), old + (covered ? owed : 0), "debt");
        for (uint256 i; i < n; i++) {
            uint256 part = covered ? o[i].part : 0;
            assertEq(_amount(id + 1 + i), part, "part");
            assertEq(_outcome(id + 1 + i), part > 0 ? DONE : UNAVAILABLE);
            assertEq(_claim(Rank.Senior, _seat(i)), (i == 0 ? old : 0) + (covered ? o[i].claim : 0), "claim");
            assertEq(_cashOf(_seat(i)), 1000 * M - part - (i == 0 ? old : 0), "cash");
        }
        assertEq(_cashOf(address(vault)), 0);
    }

    /// @dev Lowest rate first, then first come. An offer that would get less than its least amount is passed over.
    function _plain(Plain[] memory o, uint256 asked, uint256 limit) internal pure returns (uint256 lent, uint256 owed) {
        bool[] memory seen = new bool[](o.length);
        for (uint256 turn; turn < o.length; turn++) {
            uint256 best = o.length;
            for (uint256 i; i < o.length; i++) {
                if (!seen[i] && (best == o.length || o[i].rate < o[best].rate)) best = i;
            }
            seen[best] = true;
            Plain memory p = o[best];
            uint256 part = p.x < asked - lent ? p.x : asked - lent;
            if (_out(p, limit) || part < p.least) continue;
            p.part = part;
            p.claim = part + part * p.rate / 10_000;
            lent += part;
            owed += p.claim;
        }
    }

    /// The fund chooses when a tender closes. It must not outlive the maximum of a lender that has made its offer.
    function test_attack_a_tender_outlives_a_maximum() public {
        _lend(L1, 0);
        _lend(L2, 0);
        _declare(L1, 0, 10 * M); // under the tender
        vm.warp(block.timestamp + 30 days - 30 minutes);
        _openTender(100 * M, 1000, due);
        _offerLoan(L1, 100 * M, 100, 0);
        vm.warp(block.timestamp + 31 minutes);
        _fails(IVaultErrors.TenderInProgress.selector, OUTSIDER, abi.encodeCall(vault.removeDeclaration, (L1)));
        _countTender();
        assertEq(_claim(Rank.Senior, L1), 0);
        _refundTender(vault.tenderRound());
        assertEq(_cashOf(L1), 1000 * M);
        _send("removeDeclaration", OUTSIDER, abi.encodeCall(vault.removeDeclaration, (L1)));
    }

    function _out(Plain memory p, uint256 limit) private pure returns (bool) {
        return p.out || p.rate > limit;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev One late loan must not sell a solvent fund. The attacks listed in docs/DESIGN.md, section 1.
contract PartialSaleTest is VaultTest {
    /// @dev Invites and bids for one bidder, then ends the round and brings the proof.
    function _partRound(address by, address bidder, uint64 x) internal returns (bool sold) {
        _invite(by, bidder);
        _bid(bidder, x);
        _tallyBids();
        return _settlePart();
    }

    function test_one_late_loan_sells_only_a_quarter() public {
        _twoLoans(); // 300 of collateral, 100 and 50 owed
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertTrue(_inPart());
        for (uint8 i; i < 3; i++) {
            assertEq(_lot(i), 25 * M); // worth 75, at least 60 at the minimum bid
        }
        _invite(L1, B1);
        _invite(L2, B2);
        _bid(B1, 62 * M);
        _bid(B2, 65 * M);
        _tallyBids();
        assertTrue(_settlePart());

        assertEq(uint256(vault.state()), uint256(State.Open));
        assertEq(_cashOf(L2), 1000 * M); // paid in full
        assertEq(_claim(Rank.Senior, L2), 0);
        assertEq(_debt(Rank.Senior), 100 * M);
        assertEq(_claim(Rank.Senior, L1), 100 * M);
        assertEq(_cure(), 15 * M); // the surplus is the fund's
        _settleBid(1, B1);
        _settleBid(1, B2);
        assertEq(_cashOf(B1), 1000 * M);
        assertEq(_cashOf(B2), 935 * M);
        for (uint8 i; i < 3; i++) {
            assertEq(_held(i), 75 * M);
            assertEq(_clear(tokens[i].confidentialBalanceOf(B2)), 25 * M);
            assertEq(_clear(tokens[i].confidentialBalanceOf(address(vault))), 75 * M);
        }
        assertEq(_cashOf(address(vault)), 15 * M);
        assertEq(_outcome(_withdrawCash(15 * M)), DONE);
        _close(Rank.Senior, L2);
    }

    /// The smallest lot of the ladder that pays the claim: 1/8 up to 30, 1/4 up to 60, 1/2 up to 120, then everything.
    function test_the_ladder() public {
        uint64[7] memory claim = [30 * M, 30 * M + 1, 60 * M, 60 * M + 1, 120 * M, 120 * M + 1, 0];
        uint64[6] memory lot = [uint64(12_500_000), 25 * M, 25 * M, 50 * M, 50 * M, 100 * M];
        uint256 snapshot = vm.snapshotState();
        for (uint256 i; i < 6; i++) {
            _lend(L1, claim[i]);
            assertTrue(_declareOverdue(Rank.Senior, L1));
            assertEq(_inPart(), i < 5);
            assertEq(_lot(0), lot[i]);
            vm.revertToState(snapshot);
        }
    }

    function test_a_junior_is_late_while_the_seniors_are_not() public {
        _lendAt(L1, 100 * M, 0, due + 60 days);
        _register(X1, 0, 50 * M);
        assertTrue(_declareOverdue(Rank.Junior, X1));
        assertTrue(_inPart());
        assertTrue(_partRound(L1, B1, 65 * M));
        assertEq(_cashOf(X1), 990 * M); // its claim. The reserve comes back by the usual way
        _release(X1);
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_claim(Rank.Senior, L1), 100 * M);
        assertTrue(_holds());
    }

    /// A junior must not be paid with collateral the seniors need, even if they are not late.
    function test_attack_a_late_junior_is_paid_before_uncovered_seniors() public {
        _lendAt(L1, 100 * M, 0, due + 60 days);
        _lendAt(L2, 50 * M, 0, due + 60 days);
        _register(X1, 0, 50 * M);
        _setPrice(75); // seniors alone are covered, not with 40 more
        assertTrue(_holds());
        assertTrue(_declareOverdue(Rank.Junior, X1));
        assertFalse(_inPart());
    }

    /// An eighth is sold, so an eighth is what the others lose: 240 of weight less 30, plus 30 of cash, for 210 owed and 30
    /// late. Exactly enough. Counted as a quarter, a solvent fund would be sold whole.
    function test_the_smallest_lot_leaves_exactly_enough() public {
        _lendAt(L1, 210 * M, 0, due + 60 days);
        _lend(L2, 30 * M);
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertTrue(_inPart());
        assertEq(_lot(0), 12_500_000);
        assertTrue(_partRound(L1, B1, 30 * M));
        assertEq(_cashOf(L2), 1000 * M);
        assertTrue(_holds());
    }

    /// An exception lowers what the seniors need, not what a late junior needs. Once that junior is paid, it needs nothing.
    /// The 50 it holds elsewhere bring the weight to 225. A quarter less and 60 of cash make 228.75, for 90% of 208 and the
    /// 40 of the junior: 227.2. Counted once more, the junior would ask for 4 more, and the fund would be sold whole.
    function test_a_late_junior_that_is_paid_no_longer_counts_under_an_exception() public {
        address[4] memory four = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _lendAt(four[i], 52 * M, 0, due + 60 days);
        }
        _register(X1, 0, 50 * M);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        _send("requestException", FUND, abi.encodeCall(vault.requestException, (10, due + 30 days, h, p)));
        for (uint256 i; i < 4; i++) {
            _vote(four[i], 0);
        }
        assertTrue(_endVote());
        assertTrue(_declareOverdue(Rank.Junior, X1));
        assertTrue(_inPart());
        assertEq(_lot(0), 25 * M);
    }

    /// The friend is late at the same time as an honest lender of the same rank, and there is not enough for both.
    function test_attack_a_friend_is_paid_before_another_late_lender() public {
        _register(X1, 0, 120 * M); // honest, 96 owed
        _register(X2, 1, 50 * M); // friend, 40 owed
        _setPrice(60);
        assertTrue(_declareOverdue(Rank.Junior, X2));
        assertFalse(_inPart()); // covered alone, not with the other one
        _invite(X1, B1);
        _bid(B1, 150 * M);
        _tallyBids();
        _settle();
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    function test_two_lenders_late_at_once() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertTrue(_partRound(L1, B1, 60 * M));
        vm.warp(vault.overdueFrom(Rank.Senior, L1));
        // 225 of collateral and 10 of cash are left. Half of it cannot pay 100.
        assertTrue(_confirmOverdue(Rank.Senior, L1));
        assertFalse(_inPart());
        _sell(200 * M, 190 * M);
        _collect(Rank.Senior, L1);
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cashOf(L2), 1000 * M);
        _settleBid(1, B1); // the winner of the partial sale still gets its own lot
        _settleBid(2, B1);
        assertEq(_clear(tokens[0].confidentialBalanceOf(B1)), 100 * M);
        assertEq(_cashOf(B1), 740 * M);
    }

    /// The bidder is not told: see test_attack_a_rival_measures_a_late_claim_with_free_bids.
    function test_a_bid_too_low_for_the_claim_sells_nothing() public {
        _lend(L1, 60 * M);
        assertTrue(_declareOverdue(Rank.Senior, L1));
        _tallyBids(); // second round: 60% of 75 is 45, but the claim is 60
        uint256 snapshot = vm.snapshotState();
        _invite(L1, B1);
        assertEq(_outcome(_bid(B1, 59 * M)), DONE);
        _tallyBids();
        assertFalse(_settlePart());
        assertFalse(_inPart()); // it was the last round of the partial sale
        _settleBid(2, B1);
        assertEq(_cashOf(B1), 1000 * M);
        vm.revertToState(snapshot);
        _invite(L1, B1);
        _invite(L1, B2);
        _bid(B1, 59 * M);
        _bid(B2, 60 * M);
        _tallyBids();
        assertTrue(_settlePart());
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cure(), 0);
    }

    function test_no_bidder_leads_to_the_full_sale() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _tallyBids();
        assertTrue(_inPart());
        _tallyBids();
        assertFalse(_inPart());
        (,,, uint256 minimum,,,,) = vault.sale();
        assertEq(minimum, 8000); // it starts like any full sale
        assertEq(_lot(0), 100 * M);
        _invite(L1, B1);
        assertEq(_outcome(_bid(B1, 239 * M)), NOT_COVERED);
    }

    function test_the_price_falls_during_the_sale() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _setPrice(45); // the others would now be short
        assertFalse(_partRound(L1, B1, 60 * M));
        assertEq(uint256(vault.state()), uint256(State.ForSale));
        assertEq(_claim(Rank.Senior, L2), 50 * M);
        assertEq(_cashOf(L2), 950 * M);
        _settleBid(1, B1);
        assertEq(_cashOf(B1), 1000 * M); // everybody gets the money back
        _tallyBids();
        assertFalse(_inPart());
        _sell(115 * M, 110 * M);
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    function test_attack_a_late_lender_starves_the_partial_sale() public {
        _lend(L1, 50 * M);
        assertTrue(_declareOverdue(Rank.Senior, L1));
        assertTrue(_partRound(FUND, B1, 60 * M)); // the fund brings a buyer itself
        assertEq(uint256(vault.state()), uint256(State.Open));
    }

    function test_the_fund_invites_nobody_to_a_full_sale() public {
        _lend(L1, 50 * M);
        assertTrue(_declareOverdue(Rank.Senior, L1));
        _toFullSale();
        _fails(IVaultErrors.NotLender.selector, FUND, abi.encodeCall(vault.inviteBidder, (B1)));
    }

    function test_attack_a_partial_sale_delays_a_shortfall() public {
        _twoLoans();
        _setPrice(60); // 144 for 150
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertFalse(_inPart());
    }

    /// The surplus counts as coverage and leaves only if the others stay covered.
    function test_attack_the_surplus_leaves_the_vault_short() public {
        _twoLoans();
        _setPrice(65); // 156 for 150
        assertTrue(_declareOverdue(Rank.Senior, L2)); // half: 97.5 on the market, 78 at least
        assertTrue(_inPart());
        assertTrue(_partRound(L1, B1, 80 * M));
        assertEq(_cure(), 30 * M); // with 78 of collateral, for 100
        assertTrue(_holds());
        assertEq(_outcome(_withdrawCash(30 * M)), NOT_COVERED);
        assertEq(_outcome(_withdrawCash(8 * M)), DONE);
    }

    function test_each_kind_of_sale_has_its_own_proof() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _invite(L1, B1);
        _bid(B1, 60 * M);
        _tallyBids();
        uint64[3] memory owed;
        bytes memory full = abi.encodeCall(vault.settleSale, (0, owed, ""));
        _fails(IVaultErrors.NothingToProve.selector, OUTSIDER, full);
        assertTrue(_settlePart());
        vm.warp(vault.overdueFrom(Rank.Senior, L1));
        assertTrue(_confirmOverdue(Rank.Senior, L1));
        _invite(L1, B1);
        _bid(B1, 200 * M);
        _tallyBids();
        bytes memory part = abi.encodeCall(vault.settlePartialSale, (true, ""));
        _fails(IVaultErrors.NothingToProve.selector, OUTSIDER, part);
    }

    function test_a_partial_result_that_never_arrives() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _invite(L1, B1);
        _bid(B1, 60 * M);
        _tallyBids();
        vm.warp(block.timestamp + 1 hours + 1);
        _send("restartSale", OUTSIDER, abi.encodeCall(vault.restartSale, ()));
        assertTrue(_inPart());
        _settleBid(1, B1);
        assertEq(_cashOf(B1), 1000 * M);
        assertTrue(_partRound(L1, B1, 60 * M));
    }

    /// The alarm of a fall seen before the sale must not survive it: the vault has just been found covered.
    function test_a_partial_sale_forgets_the_old_checks() public {
        _twoLoans();
        vm.warp(due);
        _setPrice(45);
        assertFalse(_holds());
        vm.warp(due + 1 days);
        _setPrice(100);
        assertTrue(_confirmOverdue(Rank.Senior, L2));
        assertTrue(_partRound(L1, B1, 60 * M));
        _fails(IVaultErrors.NoAlarm.selector, L1, abi.encodeCall(vault.confirmShortfall, ()));
    }

    function test_the_seats_are_shared_with_the_fund() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertEq(vault.invitesPerLender(), 5); // 16 seats for two lenders and the fund
        for (uint160 i; i < 5; i++) {
            _invite(FUND, address(0x8001 + i));
        }
        bytes memory more = abi.encodeCall(vault.inviteBidder, (address(0x8100)));
        _fails(IVaultErrors.NoInviteLeft.selector, FUND, more);
        assertTrue(_partRound(L1, B1, 60 * M));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../src/interfaces/IVaultEvents.sol";
import "./utils/VaultTest.sol";

/// @dev Sealed bids, payout by rank, and the resale of a junior position.
contract SaleTest is VaultTest {
    function test_full_waterfall() public {
        _twoLoans();
        _register(X1, 0, 60 * M);
        _register(X2, 1, 30 * M);
        _setPrice(40);
        assertTrue(_declareShortfall());
        _sell(115 * M, 120 * M);
        assertEq(uint256(vault.state()), uint256(State.Settled));
        _settleBid(1, B1);
        _settleBid(1, B2);
        _collect(Rank.Senior, L1);
        _collect(Rank.Senior, L2);
        _fails(IVaultErrors.NothingToCollect.selector, L1, abi.encodeCall(vault.collect, (Rank.Senior)));
        _fails(IVaultErrors.NothingToCollect.selector, X1, abi.encodeCall(vault.collect, (Rank.Junior)));
        assertEq(_cashOf(L1) + _cashOf(L2), 2000 * M - 150 * M + 138 * M); // bid 120 + reserve 18
        assertEq(_cashOf(B1), 1000 * M);
        assertEq(_cashOf(B2), 880 * M);
        for (uint256 i; i < 3; i++) {
            assertEq(_clear(tokens[i].confidentialBalanceOf(B2)), 100 * M);
        }
        assertLe(_cashOf(address(vault)), 5);
        _fails(IVaultErrors.NothingToCollect.selector, FUND, abi.encodeCall(vault.collectSurplus, ()));
    }

    function test_surplus_goes_to_juniors_then_to_the_borrower() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _setPrice(55);
        assertTrue(_declareShortfall());
        uint64 before = _cashOf(FUND);
        _sell(230 * M, 200 * M);
        _settleBid(1, B1);
        _settleBid(1, B2);
        _collect(Rank.Senior, L1);
        _collect(Rank.Senior, L2);
        _collect(Rank.Junior, X1);
        _collect(Rank.Reserve, X1);
        _send("collectSurplus", FUND, abi.encodeCall(vault.collectSurplus, ()));
        _fails(IVaultErrors.NothingToCollect.selector, FUND, abi.encodeCall(vault.collectSurplus, ()));
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_cashOf(FUND) - before, 40 * M);
        assertEq(_cashOf(address(vault)), 0);
    }

    function test_low_bids_are_refused_and_a_new_round_opens() public {
        _twoLoans();
        _setPrice(45); // market value 135, minimum 108
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        assertEq(_outcome(_bid(B1, 50 * M)), NOT_COVERED);
        _tallyBids();
        _settle();
        assertEq(uint256(vault.state()), uint256(State.ForSale));
        assertEq(_round(), 2);
        assertEq(_cashOf(B1), 1000 * M);
        _sell(90 * M, 85 * M); // minimum now 81
        assertEq(uint256(vault.state()), uint256(State.Settled));
        _settleBid(2, B1);
        assertEq(_cashOf(B1), 910 * M);
    }

    function test_bid_without_the_money_is_reported() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        assertEq(_outcome(_bid(B1, 1001 * M)), UNAVAILABLE);
        (externalEuint64 h, bytes memory p) = _enc(B1, 110 * M);
        _fails(IVaultErrors.AlreadyBid.selector, B1, abi.encodeCall(vault.bid, (h, p)));
    }

    function test_first_of_equal_bids_wins() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _sell(120 * M, 120 * M);
        _settleBid(1, B1);
        _settleBid(1, B2);
        assertEq(_cashOf(B1), 880 * M);
        assertEq(_cashOf(B2), 1000 * M);
    }

    function test_only_invited_bidders_before_the_end() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        (externalEuint64 h, bytes memory p) = _enc(B1, 110 * M);
        _fails(IVaultErrors.NotInvited.selector, B1, abi.encodeCall(vault.bid, (h, p)));
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, abi.encodeCall(vault.inviteBidder, (OUTSIDER)));
        address[2] memory nobody = [address(0), address(vault)];
        for (uint256 i; i < 2; i++) {
            _fails(IVaultErrors.InvalidAddress.selector, L1, abi.encodeCall(vault.inviteBidder, (nobody[i])));
        }
        _invite(L1, B1);
        _fails(IVaultErrors.TooEarly.selector, OUTSIDER, abi.encodeCall(vault.tallyBids, ()));
        vm.warp(block.timestamp + 6 hours);
        _fails(IVaultErrors.TooLate.selector, B1, abi.encodeCall(vault.bid, (h, p)));
    }

    function test_bids_come_back_if_the_result_never_arrives() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _bid(B1, 120 * M);
        _tallyBids();
        uint256 until = block.timestamp + 1 hours;
        vm.warp(until); // the last second of the proof
        vm.prank(OUTSIDER);
        (bool ok, bytes memory out) = address(vault).call(abi.encodeCall(vault.restartSale, ()));
        assertFalse(ok);
        assertEq(out, abi.encodeWithSelector(IVaultErrors.TooEarly.selector, until + 1));
        vm.warp(until + 1);
        _send("restartSale", OUTSIDER, abi.encodeCall(vault.restartSale, ()));
        (,,, uint256 minimum,,,,) = vault.sale();
        assertEq(minimum, 8000); // same minimum
        _settleBid(1, B1);
        assertEq(_cashOf(B1), 1000 * M);
        _fails(IVaultErrors.NothingToCollect.selector, B1, abi.encodeCall(vault.settleBid, (1, B1)));
        _invite(L1, B1); // an invitation is for one round
        _bid(B1, 120 * M);
        _tallyBids();
        _settle();
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    /// @dev Two bids are in the vault. The first refund must not take the money of the second.
    function test_a_cancelled_bid_is_refunded_once_and_says_so() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _invite(L1, B2);
        _bid(B1, 120 * M);
        _bid(B2, 130 * M);
        _tallyBids();
        vm.warp(block.timestamp + 1 hours + 1);
        _send("restartSale", OUTSIDER, abi.encodeCall(vault.restartSale, ()));
        vm.expectEmit(address(vault));
        emit IVaultEvents.BidSettled(1, B1, ebool.wrap(0));
        vault.settleBid(1, B1);
        assertEq(_cashOf(B1), 1000 * M);
        assertEq(_cashOf(address(vault)), 130 * M);
        _settleBid(1, B2);
        assertEq(_cashOf(B2), 1000 * M);
    }

    function test_an_outsider_collects_nothing() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _sell(120 * M, 125 * M);
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, abi.encodeCall(vault.collect, (Rank.Senior)));
    }

    function test_running_bid_cannot_be_refunded_early() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _bid(B1, 120 * M);
        _fails(IVaultErrors.WrongState.selector, B1, abi.encodeCall(vault.settleBid, (1, B1)));
    }

    // ---------------------------------------------------------------- resale

    function test_resale_carries_the_reserve_and_the_outside_position() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 45 * M);
        assertEq(_outcome(_buy(X2, X1, 45 * M, 50 * M)), DONE);
        assertEq(_claim(Rank.Junior, X2) + _reserveOf(X2), 50 * M);
        assertEq(_claim(Rank.Junior, X1) + _reserveOf(X1), 0);
        assertEq(vault.position(Rank.Junior, X2).due, due);
        assertEq(_cashOf(X1), 995 * M);
        _close(Rank.Junior, X1); // nothing left behind, outside position included
        _repay(Rank.Junior, X2, ALL);
        _release(X2);
        assertEq(_cashOf(X2), 1005 * M);
        assertEq(_outcome(_lend(L1, 90 * M)), DONE); // full capacity again
    }

    function test_buyer_without_the_money_gets_nothing() public {
        address poor = address(0x5100);
        _fund(poor, M);
        _register(X1, 0, 50 * M);
        _offer(X1, poor, 45 * M);
        assertEq(_outcome(_buy(poor, X1, 45 * M, 50 * M)), UNAVAILABLE);
        assertEq(_claim(Rank.Junior, X1), 40 * M);
        assertEq(_claim(Rank.Junior, poor), 0);
    }

    function test_offer_is_for_one_buyer_and_can_be_cancelled() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, 45 * M);
        vm.expectRevert();
        this.buyAs(X3);
        _send("cancelOffer", X1, abi.encodeCall(vault.cancelOffer, ()));
        vm.expectRevert();
        this.buyAs(X2);
    }

    function buyAs(address who) external {
        _buy(who, X1, 45 * M, 0);
    }
}

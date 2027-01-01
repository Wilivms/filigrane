// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import {Risk} from "../src/lib/Risk.sol";
import "./utils/VaultTest.sol";

/// @dev Small rules, each with the exact limit where it starts. Found by changing the contracts on purpose, one change at a
///      time: these are the changes that no other test saw.
contract RulesTest is VaultTest {
    function _seat(Rank r, address who) private {
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (r, who)));
    }

    function test_who_can_have_a_seat() public {
        address[3] memory nobody = [address(0), FUND, address(vault)];
        for (uint256 i; i < 3; i++) {
            bytes memory admit = abi.encodeCall(vault.admitLender, (Rank.Senior, nobody[i]));
            _fails(IVaultErrors.InvalidAddress.selector, FUND, admit);
        }
        bytes memory reserve = abi.encodeCall(vault.admitLender, (Rank.Reserve, X1));
        _fails(IVaultErrors.InvalidRank.selector, FUND, reserve);
        _seat(Rank.Senior, X1);
        bytes memory again = abi.encodeCall(vault.admitLender, (Rank.Senior, X1));
        _fails(IVaultErrors.AlreadyAdmitted.selector, FUND, again);
        assertEq(vault.lenders(Rank.Senior).length, 1);
    }

    function test_a_new_seat_reads_zero() public {
        _seat(Rank.Junior, X1);
        Position memory p = vault.position(Rank.Junior, X1);
        assertTrue(euint64.unwrap(p.claim) != 0 && euint64.unwrap(p.reserve) != 0 && euint64.unwrap(p.outside) != 0);
        assertEq(plaintextOf(p.claim), 0);
        assertEq(plaintextOf(p.reserve), 0);
    }

    function test_terms_name_an_asset_of_the_vault() public {
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        bytes memory terms = abi.encodeCall(vault.proposeTerms, (Rank.Junior, X1, 3, due, h, p));
        _fails(IVaultErrors.InvalidAsset.selector, FUND, terms);
        _fails(IVaultErrors.InvalidAsset.selector, FUND, abi.encodeCall(vault.deposit, (3, h, p)));
        _fails(IVaultErrors.InvalidAsset.selector, FUND, abi.encodeCall(vault.withdraw, (3, h, p)));
    }

    function test_terms_are_cancelled_once_and_never_after_use() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        bytes memory cancel = abi.encodeCall(vault.cancelTerms, (id));
        bytes memory unknown = abi.encodeCall(vault.cancelTerms, (id + 1));
        _fails(IVaultErrors.TermsUnavailable.selector, FUND, unknown);
        _send("cancelTerms", FUND, cancel);
        _fails(IVaultErrors.TermsUnavailable.selector, FUND, cancel);
    }

    /// @dev Two offers with two dates are fine until one of them is used.
    function test_the_first_loan_fixes_the_date_of_the_others() public {
        uint256 one = _propose(Rank.Senior, L1, 0, due, 0);
        uint256 two = _propose(Rank.Senior, L1, 0, due + 1, 0);
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _send("lend", L1, abi.encodeCall(vault.lend, (one, h, p)));
        _fails(IVaultErrors.DifferentTerms.selector, L1, abi.encodeCall(vault.lend, (two, h, p)));
    }

    function test_an_offer_dies_with_the_seat() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        _close(Rank.Senior, L1);
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _fails(IVaultErrors.NotLender.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
    }

    /// @dev The count is not readable, so it is set where the contract keeps it: found by what one loan writes.
    function test_a_vault_makes_4096_loans() public {
        _lend(L1, M);
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        bytes memory lend = abi.encodeCall(vault.lend, (id, h, p));
        uint256 found;
        for (uint256 slot; slot < 16; slot++) {
            bytes32 word = vm.load(address(vault), bytes32(slot));
            for (uint256 at; at <= 224; at += 8) {
                if (uint32(uint256(word) >> at) != 1) continue;
                uint256 rest = uint256(word) & ~(uint256(type(uint32).max) << at);
                vm.store(address(vault), bytes32(slot), bytes32(rest | (uint256(4096) << at)));
                (bool ok, bytes memory out) = _tryLend(lend);
                if (!ok && bytes4(out) == IVaultErrors.TooManyLoans.selector) {
                    vm.store(address(vault), bytes32(slot), bytes32(rest | (uint256(4095) << at)));
                    (ok,) = _tryLend(lend);
                    assertTrue(ok, "4,095 loans leave room for one");
                    found++;
                }
                vm.store(address(vault), bytes32(slot), word);
            }
        }
        assertEq(found, 1);
    }

    function _tryLend(bytes memory data) private returns (bool ok, bytes memory out) {
        uint256 snapshot = vm.snapshotState();
        vm.prank(L1);
        (ok, out) = address(vault).call(data);
        vm.revertToState(snapshot);
    }

    /// @dev Below this price a unit would be worth less than the smallest step of the count.
    function test_the_lowest_price_that_counts() public {
        feeds[0].set(1);
        (uint128 price,) = vault.priceOf(0);
        assertLt(price, Risk.MIN_UNIT_PRICE);
        // 1e9 is one cash unit for one unit of the asset, and the feeds have 8 decimals.
        int256 answer = int256(Risk.MIN_UNIT_PRICE / 10);
        while (true) {
            feeds[0].set(answer);
            (price,) = vault.priceOf(0);
            if (price >= Risk.MIN_UNIT_PRICE) break;
            answer++;
        }
        uint256 id = _propose(Rank.Junior, X1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(X1, M);
        bytes memory register = abi.encodeCall(vault.register, (id, h, p));
        feeds[0].set(answer - 1);
        _fails(IVaultErrors.PriceTooLow.selector, X1, register);
        feeds[0].set(answer);
        _send("register", X1, register);
    }

    function test_a_reserve_is_given_back_to_a_lender_only() public {
        bytes memory release = abi.encodeCall(vault.releaseReserve, (OUTSIDER));
        _fails(IVaultErrors.NotLender.selector, OUTSIDER, release);
        _fails(IVaultErrors.NotLender.selector, FUND, release);
    }

    /// @dev Repaid, but its reserve is still in the vault: closing the seat would lose it.
    function test_a_seat_with_a_reserve_is_not_empty() public {
        _register(X1, 0, 20 * M);
        _offer(X1, X2, 10 * M);
        _repay(Rank.Junior, X1, ALL);
        assertGt(_clear(vault.position(Rank.Junior, X1).reserve), 0);
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Junior, X1).closeCheck);
        assertFalse(empty);
        bytes memory close = abi.encodeCall(vault.closePosition, (Rank.Junior, X1, false, proof));
        _fails(IVaultErrors.NotEmpty.selector, X1, close);

        _release(X1);
        vm.warp(block.timestamp + 2 hours);
        _close(Rank.Junior, X1);
        assertEq(vault.offerOf(X1).buyer, address(0), "its offer leaves with the seat");
        assertFalse(vault.position(Rank.Junior, X1).served);
    }

    /// @dev At this price, the amount of the reserve and the amount of asset it covers are the same number. One does not hide the other.
    function test_a_seat_with_a_reserve_equal_to_its_asset_is_not_empty() public {
        _setPrice(500);
        _register(X1, 0, 50_000);
        _repay(Rank.Junior, X1, ALL);
        Position memory seat = vault.position(Rank.Junior, X1);
        assertEq(_clear(seat.reserve), 10_000);
        assertEq(_clear(seat.outside), 10_000);
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        assertFalse(plaintextOf(vault.position(Rank.Junior, X1).closeCheck));
    }

    /// @dev The seat of second rank closes. An offer of resale only exists there, so closing a first-rank seat keeps it.
    function test_closing_a_senior_seat_keeps_the_junior_offer() public {
        _seat(Rank.Senior, X1);
        _register(X1, 0, 20 * M);
        _offer(X1, X2, 10 * M);
        _close(Rank.Senior, X1);
        assertEq(vault.offerOf(X1).buyer, X2);
        assertFalse(vault.position(Rank.Senior, X1).served);
    }

    function test_nothing_to_remove() public {
        bytes memory remove = abi.encodeCall(vault.removeDeclaration, (L1));
        _fails(IVaultErrors.NothingToProve.selector, L1, remove);
        _fails(IVaultErrors.NothingToProve.selector, OUTSIDER, remove);
    }

    // ---------------------------------------------------------------- votes

    function _voteAll(uint64 minimum) private {
        address[4] memory l = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(l[i], minimum);
        }
    }

    function test_an_exception_can_last_a_year_to_the_second() public {
        _fourLoans();
        (externalEuint64 h, bytes memory p) = _enc(FUND, 1);
        uint40 last = uint40(block.timestamp + MAX_TERM);
        bytes memory over = abi.encodeCall(vault.requestException, (1, last + 1, h, p));
        _fails(IVaultErrors.InvalidDate.selector, FUND, over);
        _send("requestException", FUND, abi.encodeCall(vault.requestException, (1, last, h, p)));
    }

    /// @dev Everyone has voted, so the result came early. A lender who takes a seat after that has nothing to vote on.
    function test_no_vote_after_an_early_result() public {
        _fourLoans();
        _request(5, 100);
        _voteAll(101);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        assertFalse(yes);
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (yes, proof)));
        _seat(Rank.Senior, X1);
        (externalEuint64 h, bytes memory p) = _enc(X1, 0);
        _fails(IVaultErrors.NoVoteInProgress.selector, X1, abi.encodeCall(vault.voteOnException, (h, p)));
    }

    /// @dev A repaid outside loan that falls due at the very second of the tally was counted there. It does not undo a yes.
    function test_a_date_at_the_second_of_the_tally_was_already_counted() public {
        _fourLoans();
        uint40 soon = uint40(block.timestamp + 1 days);
        _registerAt(X1, 0, M, 0, soon);
        _repay(Rank.Junior, X1, ALL);
        _request(5, 100);
        _voteAll(0);
        vm.warp(soon);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        vm.warp(soon + 1);
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        assertTrue(yes);
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (yes, proof)));
        assertEq(uint256(vault.exception().phase), uint256(VotePhase.Crediting));
    }

    function test_a_vote_is_dropped_one_second_after_its_window() public {
        _fourLoans();
        _request(5, 100);
        _voteAll(0);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        bytes memory drop = abi.encodeCall(vault.abandonVote, ());
        uint256 from = block.timestamp + 1 hours;
        vm.warp(from);
        _failsUntil(from + 1, drop);
        vm.warp(from + 1);
        _send("abandonVote", OUTSIDER, drop);
    }

    function test_a_vault_thaws_one_second_after_its_window() public {
        _twoLoans();
        vm.warp(vault.overdueFrom(Rank.Senior, L2));
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        bytes memory thaw = abi.encodeCall(vault.unfreeze, ());
        uint256 from = block.timestamp + 1 hours;
        vm.warp(from);
        _failsUntil(from + 1, thaw);
        vm.warp(from + 1);
        _send("unfreeze", OUTSIDER, thaw);
    }

    /// @dev The page tells people the date that the error gives.
    function _failsUntil(uint256 date, bytes memory data) private {
        vm.prank(OUTSIDER);
        (bool ok, bytes memory out) = address(vault).call(data);
        assertFalse(ok);
        assertEq(out, abi.encodeWithSelector(IVaultErrors.TooEarly.selector, date));
    }

    // ---------------------------------------------------------------- resale of a second-rank loan

    function _offerBytes(address seller, address buyer) private returns (bytes memory) {
        (externalEuint64 h, bytes memory p) = _enc(seller, M);
        return abi.encodeCall(vault.offerPosition, (buyer, h, p));
    }

    function test_only_two_different_lenders_trade_a_loan() public {
        _register(X1, 0, 50 * M);
        _fails(IVaultErrors.NotLender.selector, X1, _offerBytes(X1, X2));
        _fails(IVaultErrors.NotLender.selector, X2, _offerBytes(X2, X1));
        _fails(IVaultErrors.InvalidAddress.selector, X1, _offerBytes(X1, X1));
    }

    /// @dev The buyer pays for the claim and for its reserve: it reads both before it accepts. Nobody else does.
    function test_the_buyer_reads_what_it_buys() public {
        _register(X1, 0, 50 * M);
        _seat(Rank.Junior, X2);
        Position memory p = vault.position(Rank.Junior, X1);
        assertFalse(_acl().persistAllowed(euint64.unwrap(p.reserve), X2));
        _offer(X1, X2, 40 * M);
        assertTrue(_acl().persistAllowed(euint64.unwrap(p.claim), X2));
        assertTrue(_acl().persistAllowed(euint64.unwrap(p.reserve), X2));
        assertFalse(_acl().persistAllowed(euint64.unwrap(p.claim), L1));
        assertFalse(_acl().persistAllowed(euint64.unwrap(p.reserve), L1));
    }

    function test_an_offer_of_a_loan_is_cancelled_once_and_used_once() public {
        bytes memory cancel = abi.encodeCall(vault.cancelOffer, ());
        _register(X1, 0, 50 * M);
        _fails(IVaultErrors.NoOffer.selector, X1, cancel);
        _offer(X1, X2, 40 * M);
        _send("cancelOffer", X1, cancel);
        _fails(IVaultErrors.NoOffer.selector, X1, cancel);
        _offer(X1, X2, 40 * M);
        assertEq(_outcome(_buy(X2, X1, 40 * M, 0)), DONE);
        // Without this, the seller would be paid again with what it lends next.
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(40 * M), tvUint64(0));
        EncryptedInput memory e = encryptValues(v, address(vault), X2);
        _fails(
            IVaultErrors.NoOffer.selector,
            X2,
            abi.encodeCall(vault.buyPosition, (X1, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()))
        );
    }

    /// @dev The buyer takes the date and the asset of the loan: it has no loan here, or one with both the same.
    function test_a_loan_is_bought_with_the_same_date_and_the_same_asset() public {
        _register(X1, 0, 50 * M);
        uint256 snapshot = vm.snapshotState();
        _registerAt(X2, 1, M, 0, due);
        _offer(X1, X2, M);
        _fails(IVaultErrors.DifferentTerms.selector, X2, _purchase(X2, X1));
        vm.revertToState(snapshot);
        _registerAt(X2, 0, M, 0, due + 1);
        _offer(X1, X2, M);
        _fails(IVaultErrors.DifferentTerms.selector, X2, _purchase(X2, X1));
        vm.revertToState(snapshot);
        _register(X2, 0, M);
        _offer(X1, X2, M);
        _send("buyPosition", X2, _purchase(X2, X1));
    }

    function _purchase(address buyer, address seller) private returns (bytes memory) {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(ALL), tvUint64(0));
        EncryptedInput memory e = encryptValues(v, address(vault), buyer);
        return
            abi.encodeCall(vault.buyPosition, (seller, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()));
    }

    /// @dev An offer outlives the seat of the buyer, and leaves with the one of the seller.
    function test_nobody_trades_a_seat_that_was_closed() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, M);
        uint256 snapshot = vm.snapshotState();
        _close(Rank.Junior, X2);
        _fails(IVaultErrors.NotLender.selector, X2, _purchase(X2, X1));
        vm.revertToState(snapshot);
        _repay(Rank.Junior, X1, ALL);
        _release(X1);
        _close(Rank.Junior, X1);
        _fails(IVaultErrors.NoOffer.selector, X2, _purchase(X2, X1));
    }

    /// @dev While the chain waits for the proof that the seat of the buyer is empty, it cannot fill it. To the second.
    function test_a_seat_that_is_closing_buys_nothing() public {
        _register(X1, 0, 50 * M);
        _offer(X1, X2, M);
        _send("requestClose", FUND, abi.encodeCall(vault.requestClose, (Rank.Junior, X2)));
        uint256 until = block.timestamp + vault.delays().proofWindow;
        bytes memory buy = _purchase(X2, X1);
        vm.warp(until);
        vm.prank(X2);
        (bool ok, bytes memory out) = address(vault).call(buy);
        assertFalse(ok);
        assertEq(out, abi.encodeWithSelector(IVaultErrors.TooEarly.selector, until + 1));
        vm.warp(until + 1);
        _send("buyPosition", X2, buy);
    }

    /// @dev A lender paid by a partial sale leaves the line of the late ones. Whoever buys what is left of its loan stays out of
    ///      the line only if it has nothing of its own in it.
    function test_the_turn_of_a_late_lender_follows_its_own_loan() public {
        _lendAt(L1, 100 * M, 0, due + 60 days);
        _register(X1, 0, 50 * M);
        _register(X2, 0, 5 * M);
        _seat(Rank.Junior, X3);
        assertTrue(_declareOverdue(Rank.Junior, X1));
        _invite(L1, B1);
        _bid(B1, 65 * M);
        _tallyBids();
        assertTrue(_settlePart());
        assertTrue(vault.position(Rank.Junior, X1).served);
        uint256 snapshot = vm.snapshotState();
        _offer(X1, X3, M);
        _send("buyPosition", X3, _purchase(X3, X1));
        assertTrue(vault.position(Rank.Junior, X3).served);
        assertEq(vault.position(Rank.Junior, X3).due, due);
        vm.revertToState(snapshot);
        _offer(X1, X2, M);
        _send("buyPosition", X2, _purchase(X2, X1));
        assertFalse(vault.position(Rank.Junior, X2).served);
    }

    // ---------------------------------------------------------------- prices

    /// @dev Under this price, one unit of cash is more units of the asset than the 16 bits of the factor can say.
    function test_the_lowest_price_is_the_first_one_that_fits() public {
        assertLe(Math.ceilDiv(Risk.PRICE_UNIT, Risk.MIN_UNIT_PRICE), 1 << 16);
        assertGt(Math.ceilDiv(Risk.PRICE_UNIT, Risk.MIN_UNIT_PRICE - 1), 1 << 16);
        AssetConfig[3] memory a = _assets();
        MockFeed feed = new MockFeed(9, int256(Risk.MIN_UNIT_PRICE)); // with 9 decimals the answer is the price itself
        a[0].feed = feed;
        FiligraneFactory f = new FiligraneFactory(cash, a, _delays());
        vm.prank(FUND);
        vault = FiligraneVault(f.createVault(false));
        (uint128 price,) = vault.priceOf(0);
        assertEq(price, Risk.MIN_UNIT_PRICE);
        vm.prank(X1);
        cash.setOperator(address(vault), type(uint48).max);
        _register(X1, 0, M);
        feed.set(int256(Risk.MIN_UNIT_PRICE) - 1);
        uint256 id = _propose(Rank.Junior, X1, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(X1, M);
        _fails(IVaultErrors.PriceTooLow.selector, X1, abi.encodeCall(vault.register, (id, h, p)));
    }
}

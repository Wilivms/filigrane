// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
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
}

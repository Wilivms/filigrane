// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// Zama's network reads the access rights in the last block, not in the last final one. If that block is dropped, whoever
/// read an amount in it still knows it. Here a snapshot is the chain before the dropped blocks: what was read stays read.
contract ReorgTest is VaultTest {
    uint64 constant RATE = 730;

    /// Every lender has answered, the count is over, and the fund reads the rate of the lender it owes money to.
    function _readTheRate() private returns (uint256 rate) {
        _countTender();
        rate = (uint256(_claim(Rank.Senior, L1)) * 10_000) / (50 * M) - 10_000;
        assertEq(rate, RATE);
    }

    function _asked() private {
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, L1)));
        _openTender(50 * M, 2000, due);
        _offerLoan(L1, 50 * M, RATE, 0);
        assertTrue(vault.tender(1).complete);
    }

    /// The fund reads the rates, the blocks of the count are dropped, and the fund leaves before the count comes back:
    /// it knows what its lenders ask and has borrowed nothing.
    function test_a_dropped_count_does_not_let_the_fund_leave() public {
        _asked();
        vm.warp(block.timestamp + 3);
        uint256 dropped = vm.snapshotState();
        _readTheRate();
        vm.revertToState(dropped);
        vm.warp(block.timestamp + 20);
        _fails(IVaultErrors.TooLate.selector, FUND, abi.encodeCall(vault.cancelTender, ()));
        _readTheRate(); // the same count comes back, and the fund pays for what it read
    }

    /// The same, with the other way out: with less collateral, the decision would lend nothing.
    function test_a_dropped_count_does_not_let_the_fund_take_its_collateral() public {
        _asked();
        vm.warp(block.timestamp + 3);
        uint256 dropped = vm.snapshotState();
        _readTheRate();
        vm.revertToState(dropped);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 100 * M);
        _fails(IVaultErrors.TenderInProgress.selector, FUND, abi.encodeCall(vault.withdraw, (0, h, p)));
        (h, p) = _enc(FUND, M);
        _fails(IVaultErrors.TenderInProgress.selector, FUND, abi.encodeCall(vault.withdrawCash, (h, p)));
        _readTheRate();
    }

    /// If the last offer were dropped with the count, the fund could leave: the tender would wait for an offer again. So
    /// the count starts once that offer is final.
    function test_the_count_waits_until_the_last_offer_is_final() public {
        _asked();
        _fails(IVaultErrors.NoTender.selector, OUTSIDER, abi.encodeCall(vault.countTender, ()));
        vm.warp(block.timestamp + 2);
        _fails(IVaultErrors.NoTender.selector, OUTSIDER, abi.encodeCall(vault.countTender, ()));
        vm.warp(block.timestamp + 1);
        _readTheRate();
    }

    /// A sale publishes the best bid. If those blocks are dropped, nobody can bid again with that in mind: the clock of
    /// the chain does not go back.
    function test_a_dropped_result_of_a_sale_does_not_let_anyone_bid_again() public {
        _twoLoans();
        _setPrice(40);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _invite(L1, B2);
        _bid(B1, 200 * M);
        vm.warp(block.timestamp + 6 hours);
        uint256 dropped = vm.snapshotState();
        _send("tallyBids", OUTSIDER, abi.encodeCall(vault.tallyBids, ()));
        vm.revertToState(dropped);
        (externalEuint64 h, bytes memory p) = _enc(B2, 201 * M);
        _fails(IVaultErrors.TooLate.selector, B2, abi.encodeCall(vault.bid, (h, p)));
    }

    /// The verdict is public, the vault is not frozen any more: the same lender asks again and gets the same answer.
    function test_a_dropped_verdict_gives_the_same_answer_again() public {
        _lendAt(L1, 100 * M, 0, uint40(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        uint256 dropped = vm.snapshotState();
        _send("confirmOverdue", L1, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        (ebool first,,,,) = vault.verdict();
        bool said = plaintextOf(first);
        vm.revertToState(dropped);
        assertEq(uint8(vault.state()), uint8(State.Open));
        _send("confirmOverdue", L1, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        (ebool second,,,,) = vault.verdict();
        assertEq(plaintextOf(second), said);
    }

    /// Accepted, see SECURITY.md. The same bits of the masks hide the two answers of a check whose block was dropped: whoever
    /// decrypted both learns that the vault changed side between them, and nothing if it did not. Never which side.
    function test_a_dropped_check_only_says_if_the_answer_changed() public {
        _twoLoans();
        uint256 dropped = vm.snapshotState();
        uint256 first = _published();
        vm.revertToState(dropped);
        assertEq(_published(), first, "the same answer: the same number");
        vm.revertToState(dropped);
        _setPrice(40);
        uint256 places;
        uint256 other = _published();
        (uint40 count,,,,, Reader[] memory r) = vault.publishedAnswer();
        for (uint256 i; i < r.length; i++) {
            places |= 1 << ((count - 1 + 28 * uint256(r[i].seat)) % 256);
        }
        assertEq(first ^ other, places, "another answer: every place turned, in both directions alike");
    }

    function _published() internal returns (uint256) {
        _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
        (,,, euint256 word,,) = vault.publishedAnswer();
        return plaintextOf(word);
    }
}

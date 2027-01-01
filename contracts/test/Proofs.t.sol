// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Anyone brings the answers of Zama's KMS. Here each one comes with its true proof and another answer: it must be refused,
///      and the true answer must still pass after. Without this, an outsider decides a vote, a default or a payout.
contract ProofsTest is VaultTest {
    bytes4 private immutable FORGED = FHE.KMSInvalidSigner.selector;

    function test_an_outsider_cannot_change_a_vote() public {
        _fourLoans();
        _request(5, 0);
        address[4] memory four = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(four[i], i == 0 ? ALL : 0); // one refuses
        }
        vm.warp(vault.exception().voteEnds);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        assertFalse(yes);
        _fails(FORGED, FUND, abi.encodeCall(vault.resolveVote, (true, proof)));
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (false, proof)));
    }

    /// @dev The same true answer again: the fees would be paid twice, or the exception would start again after its end.
    function test_the_answer_of_a_vote_is_used_once() public {
        _fourLoans();
        _request(5, 50);
        address[4] memory four = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(four[i], 0);
        }
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        (bool yes, bytes memory proof) = decryptPublicWithSignatures(vault.exception().consent);
        assertTrue(yes);
        bytes memory answer = abi.encodeCall(vault.resolveVote, (true, proof));
        _send("resolveVote", OUTSIDER, answer);
        _fails(IVaultErrors.NoVoteInProgress.selector, FUND, answer);
        while (vault.exception().phase == VotePhase.Crediting) {
            _send("creditFees", OUTSIDER, abi.encodeCall(vault.creditFees, ()));
        }
        uint64 owed = _debt(Rank.Senior);
        _fails(IVaultErrors.NoVoteInProgress.selector, FUND, answer);
        vm.warp(vault.exception().grantedUntil);
        _fails(IVaultErrors.NoVoteInProgress.selector, FUND, answer);
        assertEq(vault.coverageThreshold(), 100);
        assertEq(_debt(Rank.Senior), owed);
    }

    function test_a_fund_cannot_deny_a_default_nor_a_lender_invent_one() public {
        _twoLoans();
        vm.warp(vault.overdueFrom(Rank.Senior, L2));
        _send("confirmOverdue", L2, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
        (ebool a, ebool b,,,) = vault.verdict();
        bytes32[] memory h = new bytes32[](2);
        (h[0], h[1]) = (ebool.unwrap(a), ebool.unwrap(b));
        (, bytes memory proof) = decryptPublicWithSignatures(h);
        assertTrue(plaintextOf(a) && plaintextOf(b)); // late, and a part is enough
        _fails(FORGED, FUND, abi.encodeCall(vault.resolveVerdict, (false, false, proof)));
        _fails(FORGED, FUND, abi.encodeCall(vault.resolveVerdict, (false, true, proof)));
        _fails(FORGED, L2, abi.encodeCall(vault.resolveVerdict, (true, false, proof))); // the whole vault for one loan
        _send("resolveVerdict", OUTSIDER, abi.encodeCall(vault.resolveVerdict, (true, true, proof)));
    }

    function test_nobody_changes_the_result_of_a_partial_sale() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        uint256 snapshot = vm.snapshotState();
        uint64[2] memory bids = [70 * M, 0]; // enough, then nothing
        for (uint256 i; i < 2; i++) {
            _invite(L1, B1);
            _bid(B1, bids[i]);
            _tallyBids();
            (, ebool sold,) = vault.lot();
            (bool yes, bytes memory proof) = decryptPublicWithSignatures(sold);
            assertEq(yes, i == 0);
            _fails(FORGED, B1, abi.encodeCall(vault.settlePartialSale, (!yes, proof)));
            _send("settlePartialSale", OUTSIDER, abi.encodeCall(vault.settlePartialSale, (yes, proof)));
            vm.revertToState(snapshot);
        }
    }

    function test_nobody_changes_a_figure_of_the_payout() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _setPrice(45);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _bid(B1, 120 * M);
        _tallyBids();
        (,,,, euint64 proceeds,,,) = vault.sale();
        (,, euint64[3] memory debt,) = vault.books();
        bytes32[] memory h = new bytes32[](4);
        h[0] = euint64.unwrap(proceeds);
        for (uint256 r; r < 3; r++) {
            h[r + 1] = euint64.unwrap(debt[r]);
        }
        (, bytes memory proof) = decryptPublicWithSignatures(h);
        uint64 total = plaintextOf(proceeds);
        uint64[3] memory owed = [plaintextOf(debt[0]), plaintextOf(debt[1]), plaintextOf(debt[2])];
        _fails(FORGED, L1, abi.encodeCall(vault.settleSale, (total + 1, owed, proof)));
        for (uint256 r; r < 3; r++) {
            owed[r]++;
            _fails(FORGED, L1, abi.encodeCall(vault.settleSale, (total, owed, proof)));
            owed[r]--;
        }
        _send("settleSale", OUTSIDER, abi.encodeCall(vault.settleSale, (total, owed, proof)));
    }

    function test_a_fund_cannot_close_a_loan_that_is_owed() public {
        _lend(L1, 10 * M);
        _send("requestClose", FUND, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L1).closeCheck);
        assertFalse(empty);
        _fails(FORGED, FUND, abi.encodeCall(vault.closePosition, (Rank.Senior, L1, true, proof)));
        _fails(
            IVaultErrors.NotEmpty.selector, FUND, abi.encodeCall(vault.closePosition, (Rank.Senior, L1, false, proof))
        );
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Secret declarations of outside debt. The attacks listed in docs/DESIGN.md, section 3.
contract DeclarationsTest is VaultTest {
    /// @dev A lender must have a seat before it can declare.
    function _seat(Rank r, address who) internal {
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (r, who)));
    }

    function test_a_loan_passes_only_under_the_maximum() public {
        _lend(L2, 50 * M);
        _seat(Rank.Senior, L1);
        _seat(Rank.Junior, X1);
        _declare(X1, 30 * M, 0);
        _declare(L1, 20 * M, 150 * M); // 50 in the vault, 50 outside
        assertEq(_outcome(_lend(L1, 50 * M + 1)), NOT_COVERED);
        assertEq(_cashOf(L1), 1000 * M);
        assertEq(_outcome(_lend(L1, 50 * M)), DONE);
        assertEq(_outcome(_lend(L1, 1)), NOT_COVERED);
        assertEq(_outcome(_lend(L2, 40 * M)), DONE); // no declaration, no test
    }

    function test_an_outside_loan_counts_too() public {
        _seat(Rank.Junior, X1);
        _declare(X1, 0, 50 * M);
        assertEq(_outcome(_register(X1, 0, 51 * M)), NOT_COVERED);
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_outcome(_register(X1, 0, 50 * M)), DONE);
        _declare(X1, 0, 89 * M); // 40 owed: a new loan of 50 makes 90
        assertEq(_outcome(_register(X1, 0, 50 * M)), NOT_COVERED);
    }

    function test_interest_counts() public {
        _seat(Rank.Senior, L1);
        _declare(L1, 0, 109 * M);
        assertEq(_outcome(_lendAt(L1, 100 * M, 1000, due)), NOT_COVERED);
        _declare(L1, 0, 110 * M);
        assertEq(_outcome(_lendAt(L1, 100 * M, 1000, due)), DONE);
    }

    function test_the_collateral_still_decides() public {
        _seat(Rank.Senior, L1);
        _declare(L1, 0, ALL);
        assertEq(_outcome(_lend(L1, 241 * M)), NOT_COVERED);
        assertEq(_outcome(_lend(L1, 240 * M)), DONE);
    }

    /// Asking for the test means declaring first, and again after 30 days.
    function test_attack_a_maximum_without_a_live_declaration() public {
        _fails(IVaultErrors.NotLender.selector, L1, _declareData(L1, 0, 10 * M));
        _seat(Rank.Senior, L1);
        _declare(L1, 5 * M, 10 * M);
        assertEq(_outcome(_lend(L1, 6 * M)), NOT_COVERED);
        vm.warp(block.timestamp + 30 days);
        assertEq(_outcome(_lend(L1, 6 * M)), DONE); // expired: no test
        _send("removeDeclaration", L1, abi.encodeCall(vault.removeDeclaration, (L1)));
        assertEq(vault.declarationOf(L1).until, 0);
    }

    /// X1 inflates to block L1. The fund sees it, L1 only sees a refusal. Once it expires anyone can remove it.
    function test_attack_an_inflated_declaration_blocks_a_rival() public {
        _seat(Rank.Senior, L1);
        _seat(Rank.Junior, X1);
        _declare(X1, ALL, 0); // cut to the largest amount, so that nothing overflows
        assertEq(plaintextOf(vault.declarationOf(X1).debt), MAX_DECLARED);
        _declare(L1, 0, 100 * M);
        assertEq(_outcome(_lend(L1, 10 * M)), NOT_COVERED);
        bytes memory remove = abi.encodeCall(vault.removeDeclaration, (X1));
        _fails(IVaultErrors.TooEarly.selector, FUND, remove);
        uint256 snapshot = vm.snapshotState();
        _close(Rank.Junior, X1); // the fund can close an empty seat, and the declaration goes with it
        assertEq(vault.declarationOf(X1).until, 0);
        assertEq(_outcome(_lend(L1, 10 * M)), DONE);
        vm.revertToState(snapshot);
        vm.warp(block.timestamp + 30 days);
        _send("removeDeclaration", OUTSIDER, remove);
        _declare(L1, 0, 100 * M);
        assertEq(_outcome(_lend(L1, 10 * M)), DONE);
    }

    /// Changing the maximum gives nothing by itself. One answer costs one proposal of the fund, and it does not say
    /// which of the two tests refused.
    function test_attack_probing_the_total() public {
        _lend(L2, 50 * M);
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        uint256 count = vault.operationsCount();
        for (uint64 i = 1; i < 6; i++) {
            _declare(L1, 0, i * 20 * M);
        }
        assertEq(vault.operationsCount(), count); // no answer yet
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _send("lend", L1, abi.encodeCall(vault.lend, (id, h, p)));
        _declare(L1, 0, 30 * M);
        (h, p) = _enc(L1, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
        uint8 total = _outcome(_lend(L1, M));
        _declare(L1, 0, ALL);
        assertEq(total, _outcome(_lend(L1, 500 * M))); // same answer as a lack of collateral
    }

    /// The worst lie still gives no alarm, no sale and no refused repayment.
    function test_attack_a_declaration_starts_a_sale() public {
        _twoLoans();
        _seat(Rank.Junior, X1);
        _declare(X1, ALL, 0);
        assertFalse(_declareShortfall());
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE);
        assertEq(_outcome(_repay(Rank.Senior, L2, ALL)), DONE);
    }

    function test_replacing_does_not_count_twice() public {
        _seat(Rank.Senior, L1);
        for (uint256 i; i < 3; i++) {
            _declare(L1, 40 * M, 100 * M);
        }
        assertEq(_outcome(_lend(L1, 60 * M)), DONE);
    }

    function test_the_declaration_leaves_with_the_last_seat() public {
        _seat(Rank.Senior, L1);
        _seat(Rank.Junior, L1);
        _declare(L1, 40 * M, 100 * M);
        _close(Rank.Junior, L1);
        assertGt(vault.declarationOf(L1).until, 0);
        _close(Rank.Senior, L1);
        assertEq(vault.declarationOf(L1).until, 0);
        _seat(Rank.Senior, L2);
        _declare(L2, 0, 10 * M);
        assertEq(_outcome(_lend(L2, 10 * M)), DONE);
    }

    function test_the_fund_decides_at_creation() public {
        assertTrue(vault.acceptsDeclarations());
        vm.prank(OUTSIDER);
        vault = FiligraneVault(factory.createVault(false));
        assertFalse(vault.acceptsDeclarations());
        _send("admitLender", OUTSIDER, abi.encodeCall(vault.admitLender, (Rank.Senior, L1)));
        _fails(IVaultErrors.NotAccepted.selector, L1, _declareData(L1, 0, 0));
    }

    /// The payout only knows the claims of the vault.
    function test_a_declaration_changes_no_payout() public {
        _twoLoans();
        _declare(L2, 900 * M, 0);
        _setPrice(45);
        assertTrue(_declareShortfall());
        _sell(120 * M, 110 * M);
        _collect(Rank.Senior, L1);
        _collect(Rank.Senior, L2);
        assertEq(_cashOf(L1), 980 * M);
        assertEq(_cashOf(L2), 990 * M);
    }
}

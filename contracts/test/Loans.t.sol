// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../src/interfaces/IVaultEvents.sol";
import {Vm} from "forge-std/Vm.sol";
import "./utils/VaultTest.sol";

/// @dev Loans, terms, interest, repayments, reserve, collateral and cash.
contract LoansTest is VaultTest {
    // Collateral: 300 units at 1.00, counted at 80% = 240.

    function test_senior_loan_moves_money_and_creates_the_claim() public {
        uint256 id = _lend(L1, 100 * M);
        assertEq(_outcome(id), DONE);
        assertEq(_amount(id), 100 * M);
        assertEq(_claim(Rank.Senior, L1), 100 * M);
        assertEq(_debt(Rank.Senior), 100 * M);
        assertEq(_cashOf(L1), 900 * M);
        assertEq(_cashOf(FUND), 1100 * M);
    }

    function test_senior_loan_refused_when_not_covered_moves_nothing() public {
        assertEq(_outcome(_lend(L1, 240 * M)), DONE);
        uint256 id = _lend(L2, 1);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_amount(id), 0);
        assertEq(_claim(Rank.Senior, L2), 0);
        assertEq(_cashOf(L2), 1000 * M);
    }

    function test_loan_without_the_money_creates_no_claim() public {
        address poor = address(0x4100);
        _fund(poor, 5 * M);
        uint256 id = _lendAt(poor, 50 * M, 1000, due);
        assertEq(_outcome(id), UNAVAILABLE);
        assertEq(_claim(Rank.Senior, poor), 0);
        assertEq(_debt(Rank.Senior), 0);
        assertEq(_cashOf(poor), 5 * M);
        id = _registerAt(poor, 0, 50 * M, 1000, due);
        assertEq(_outcome(id), UNAVAILABLE);
        assertEq(_claim(Rank.Junior, poor) + _reserveOf(poor), 0);
        assertEq(_cashOf(poor), 5 * M);
    }

    function test_loan_above_the_limit_is_refused() public {
        uint256 id = _lend(L1, MAX_LOAN + 1);
        assertEq(_outcome(id), UNAVAILABLE);
        assertEq(_amount(id), 0);
    }

    /// @dev The largest loan is judged like any other: here, by its coverage.
    function test_the_largest_loan_passes_the_limit() public {
        for (uint64 got; got < MAX_LOAN + 1; got += cash.FAUCET_LIMIT()) {
            cash.mint(L1, cash.FAUCET_LIMIT());
        }
        assertEq(_outcome(_lend(L1, MAX_LOAN)), NOT_COVERED);
        assertEq(_outcome(_lend(L1, MAX_LOAN + 1)), UNAVAILABLE);
    }

    // ---------------------------------------------------------------- interest and due date

    function test_interest_is_owed_from_day_one_and_counts_in_coverage() public {
        // 200 at 20% = 240 owed, exactly the capacity.
        uint256 id = _lendAt(L1, 200 * M, 2000, due);
        assertEq(_outcome(id), DONE);
        assertEq(_claim(Rank.Senior, L1), 240 * M);
        assertEq(_cashOf(FUND), 1200 * M);
        assertEq(_outcome(_lend(L2, 1)), NOT_COVERED);
    }

    function test_interest_makes_a_loan_refused() public {
        assertEq(_outcome(_lendAt(L1, 201 * M, 2000, due)), NOT_COVERED);
        assertEq(_claim(Rank.Senior, L1), 0);
    }

    function test_interest_is_capped() public {
        _lendAt(L1, 100 * M, 60_000, due);
        assertEq(_claim(Rank.Senior, L1), 120 * M);
    }

    function test_junior_interest_only_on_the_cash_received() public {
        _registerAt(X1, 0, 50 * M, 1000, due);
        assertEq(_claim(Rank.Junior, X1), 44 * M); // 40 received + 10%
        assertEq(_reserveOf(X1), 10 * M);
    }

    function test_terms_are_used_once_by_their_lender_only() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 100);
        (externalEuint64 h, bytes memory p) = _enc(L2, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L2, abi.encodeCall(vault.lend, (id, h, p)));
        (h, p) = _enc(L1, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.register, (id, h, p)));
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (id + 1, h, p)));
        _send("lend", L1, abi.encodeCall(vault.lend, (id, h, p)));
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
    }

    function test_cancelled_or_expired_terms_cannot_be_used() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 100);
        _send("cancelTerms", FUND, abi.encodeCall(vault.cancelTerms, (id)));
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        _fails(IVaultErrors.TermsUnavailable.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
        id = _propose(Rank.Senior, L1, 0, due, 100);
        vm.warp(due);
        _fails(IVaultErrors.TooLate.selector, L1, abi.encodeCall(vault.lend, (id, h, p)));
    }

    function test_a_position_keeps_one_due_date() public {
        _lend(L1, 10 * M);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        _fails(
            IVaultErrors.DifferentTerms.selector,
            FUND,
            abi.encodeCall(vault.proposeTerms, (Rank.Senior, L1, 0, due + 1, h, p))
        );
        _lend(L1, 5 * M); // same date: adds up
        assertEq(_claim(Rank.Senior, L1), 15 * M);
        _repay(Rank.Senior, L1, ALL);
        _close(Rank.Senior, L1);
        assertEq(_outcome(_lendAt(L1, 7 * M, 0, due + 1)), DONE); // new date once closed
        assertEq(_claim(Rank.Senior, L1), 7 * M);
    }

    function test_dates_are_bounded() public {
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        uint40[2] memory bad = [uint40(block.timestamp), uint40(block.timestamp + 366 days)];
        for (uint256 i; i < 2; i++) {
            bytes memory data = abi.encodeCall(vault.proposeTerms, (Rank.Senior, L1, 0, bad[i], h, p));
            _fails(IVaultErrors.InvalidDate.selector, FUND, data);
        }
        assertEq(_outcome(_lendAt(L1, 10 * M, 0, uint40(block.timestamp + 365 days))), DONE); // a year, to the second
    }

    /// @dev An outside lender has a lien on one asset. A second loan at the same date cannot move it to another.
    function test_an_outside_loan_keeps_its_asset() public {
        _register(X1, 0, 10 * M);
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        bytes memory other = abi.encodeCall(vault.proposeTerms, (Rank.Junior, X1, 1, due, h, p));
        _fails(IVaultErrors.DifferentTerms.selector, FUND, other);
        _register(X1, 0, M); // the same asset and date: allowed
        assertEq(vault.position(Rank.Junior, X1).asset, 0);
    }

    // ---------------------------------------------------------------- outside loans and the reserve

    function test_reserve_is_born_with_the_loan() public {
        _twoLoans();
        uint256 id = _register(X1, 0, 50 * M);
        assertEq(_outcome(id), DONE);
        assertEq(_claim(Rank.Junior, X1), 40 * M);
        assertEq(_reserveOf(X1), 10 * M);
        assertEq(_cashOf(FUND), 1190 * M);
        assertEq(_cashOf(address(vault)), 10 * M);
    }

    function test_refused_registration_takes_nothing() public {
        _lend(L1, 200 * M);
        uint256 id = _register(X1, 0, 280 * M);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_claim(Rank.Junior, X1) + _reserveOf(X1), 0);
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_cashOf(address(vault)), 0);
        (, euint64[3] memory outside,,) = vault.books();
        assertEq(_clear(outside[0]), 0);
    }

    function test_reserve_goes_back_only_after_repayment() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        assertEq(_outcome(_release(X1)), UNAVAILABLE);
        assertEq(_cashOf(X1), 950 * M);
        _repay(Rank.Junior, X1, 40 * M);
        assertEq(_outcome(_release(X1)), DONE);
        assertEq(_cashOf(X1), 1000 * M);
        assertEq(_debt(Rank.Reserve), 0);
    }

    function test_reserve_stays_while_senior_claims_need_it() public {
        _twoLoans();
        _register(X1, 0, 50 * M);
        _repay(Rank.Junior, X1, ALL);
        _setPrice(62);
        assertEq(_outcome(_release(X1)), UNAVAILABLE);
        assertEq(_reserveOf(X1), 10 * M);
        _setPrice(63); // the outside position no longer counts: 0.8 x 300 x 0.63 = 151.2
        assertEq(_outcome(_release(X1)), DONE);
        assertEq(_reserveOf(X1), 0);
    }

    function test_repaid_outside_loans_free_the_capacity() public {
        for (uint256 i; i < 4; i++) {
            _register(X1, 0, 100 * M);
            _repay(Rank.Junior, X1, ALL);
            _release(X1);
        }
        assertEq(_outcome(_lend(L1, 240 * M)), DONE);
    }

    // ---------------------------------------------------------------- repayment

    function test_repayment_is_cut_to_the_claim() public {
        _lendAt(L1, 100 * M, 500, due);
        uint256 id = _repay(Rank.Senior, L1, ALL);
        assertEq(_outcome(id), DONE);
        assertEq(_amount(id), 105 * M);
        assertEq(_claim(Rank.Senior, L1), 0);
        assertEq(_cashOf(L1), 1005 * M);
    }

    function test_repayment_without_the_money_changes_nothing() public {
        _lend(L1, 100 * M);
        (externalEuint64 h, bytes memory p) = encryptUint64(1100 * M, address(cash), FUND);
        vm.prank(FUND);
        cash.confidentialTransfer(OUTSIDER, h, p);
        assertEq(_outcome(_repay(Rank.Senior, L1, 1)), UNAVAILABLE);
        assertEq(_claim(Rank.Senior, L1), 100 * M);
    }

    /// The prototype refused every repayment during a shortfall. A borrower with cash then had to miss its due date.
    function test_borrower_can_pay_a_due_loan_when_the_others_stay_covered() public {
        _twoLoans();
        _setPrice(60); // 144 for 150 owed
        assertEq(_outcome(_repay(Rank.Senior, L1, 100 * M)), DONE);
        assertEq(_claim(Rank.Senior, L1), 0);
    }

    function test_closing_frees_the_seat() public {
        _lend(L1, 10 * M);
        _repay(Rank.Senior, L1, ALL);
        _close(Rank.Senior, L1);
        assertEq(vault.lenders(Rank.Senior).length, 0);
        assertFalse(vault.position(Rank.Senior, L1).admitted);
    }

    function test_the_proof_of_a_closed_seat_cannot_close_the_next_one() public {
        _propose(Rank.Senior, L1, 0, due, 0);
        _send("requestClose", L1, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L1).closeCheck);
        bytes memory close = abi.encodeCall(vault.closePosition, (Rank.Senior, L1, empty, proof));
        _send("closePosition", OUTSIDER, close);
        _propose(Rank.Senior, L1, 0, due, 0);
        _fails(IVaultErrors.NothingToProve.selector, OUTSIDER, close);
    }

    /// @dev The voters of an exception stay the same until its result.
    function test_no_senior_seat_closes_during_a_vote() public {
        _fourLoans();
        _propose(Rank.Senior, X1, 0, due, 0);
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Senior, X1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, X1).closeCheck);
        _request(5, 100);
        bytes memory close = abi.encodeCall(vault.closePosition, (Rank.Senior, X1, empty, proof));
        _fails(IVaultErrors.ExceptionInProgress.selector, OUTSIDER, close);
    }

    function test_who_never_had_a_seat_is_not_repaid_and_closes_nothing() public {
        (externalEuint64 h, bytes memory p) = _enc(FUND, 0);
        _fails(IVaultErrors.NotLender.selector, FUND, abi.encodeCall(vault.repay, (Rank.Senior, L1, h, p)));
        _fails(IVaultErrors.NotLender.selector, FUND, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
    }

    function test_a_live_position_cannot_be_closed() public {
        _lend(L1, 10 * M);
        _send("requestClose", L1, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L1).closeCheck);
        assertFalse(empty);
        _fails(IVaultErrors.NotEmpty.selector, L1, abi.encodeCall(vault.closePosition, (Rank.Senior, L1, empty, proof)));
        vm.expectRevert();
        vault.closePosition(Rank.Senior, L1, true, proof);
    }

    function test_an_old_empty_proof_cannot_close_a_new_loan() public {
        _propose(Rank.Senior, L1, 0, due, 0);
        _send("requestClose", FUND, abi.encodeCall(vault.requestClose, (Rank.Senior, L1)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(Rank.Senior, L1).closeCheck);
        assertTrue(empty);
        _lend(L1, 10 * M);
        _fails(
            IVaultErrors.NothingToProve.selector,
            FUND,
            abi.encodeCall(vault.closePosition, (Rank.Senior, L1, empty, proof))
        );
    }

    function test_only_the_lender_or_the_borrower_can_ask_to_close() public {
        _lend(L1, 10 * M);
        bytes memory data = abi.encodeCall(vault.requestClose, (Rank.Senior, L1));
        _fails(IVaultErrors.NotAllowed.selector, OUTSIDER, data);
        _lend(L2, 10 * M);
        _fails(IVaultErrors.NotAllowed.selector, L2, data);
    }

    // ---------------------------------------------------------------- collateral and cash

    function test_withdrawal_is_all_or_nothing() public {
        _lend(L1, 160 * M);
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE);
        uint256 id = _withdraw(1, 1);
        assertEq(_outcome(id), NOT_COVERED);
        assertEq(_amount(id), 0);
        assertEq(_held(1), 100 * M);
        assertEq(_outcome(_withdraw(0, 1)), UNAVAILABLE);
    }

    /// The asset is public anyway: it is in the call and in the transfer of its token.
    function test_an_operation_names_its_collateral_asset() public {
        for (uint8 i; i < 3; i++) {
            vm.recordLogs();
            _checkAsset(_deposit(i, M), i);
            _checkAsset(_withdraw(i, M), i);
            _checkAsset(_withdraw(i, 1000 * M), i); // refused, and named the same way
        }
        vm.recordLogs();
        _checkAsset(_lend(L1, 10 * M), NO_ASSET);
        _checkAsset(_register(X1, 2, 10 * M), NO_ASSET);
        _checkAsset(_addCash(M), NO_ASSET);
        _checkAsset(_withdrawCash(M), NO_ASSET);
        _checkAsset(_repay(Rank.Senior, L1, M), NO_ASSET);
    }

    /// @dev The stored operation and its event say the same asset.
    function _checkAsset(uint256 id, uint8 asset) private {
        assertEq(vault.operation(id).asset, asset, "stored asset");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != IVaultEvents.OperationRecorded.selector) continue;
            assertEq(uint256(logs[i].topics[1]), id, "event id");
            (, uint8 emitted,,) = abi.decode(logs[i].data, (address, uint8, bytes32, bytes32));
            assertEq(emitted, asset, "event asset");
            return;
        }
        fail("no event");
    }

    function test_everything_comes_back_without_debt() public {
        for (uint8 i; i < 3; i++) {
            assertEq(_outcome(_withdraw(i, 100 * M)), DONE);
        }
        assertEq(_clear(tokens[0].confidentialBalanceOf(FUND)), 1000 * M);
    }

    function test_deposit_without_the_tokens_is_reported() public {
        uint256 id = _deposit(0, 901 * M);
        assertEq(_outcome(id), UNAVAILABLE);
        assertEq(_held(0), 100 * M);
        assertEq(_outcome(_deposit(0, 900 * M)), DONE);
        assertEq(_held(0), 1000 * M);
    }

    function test_cash_counts_as_coverage() public {
        _lend(L1, 240 * M);
        _addCash(10 * M);
        assertEq(_outcome(_lend(L2, 10 * M)), DONE);
        assertEq(_outcome(_withdrawCash(1)), NOT_COVERED);
        _repay(Rank.Senior, L2, ALL);
        assertEq(_outcome(_withdrawCash(11 * M)), UNAVAILABLE);
        assertEq(_outcome(_withdrawCash(10 * M)), DONE);
        assertEq(_cure(), 0);
    }

    function test_larger_positions_count_for_less() public {
        // 100 at 80%, 100 at 50%, 600 at 20%, nothing above 800.
        _deposit(0, 900 * M); // 1000 units of asset 0: 80 + 50 + 120 = 250, plus 160 for the others
        assertEq(_outcome(_lend(L1, 410 * M)), DONE);
        assertEq(_outcome(_lend(L2, 1)), NOT_COVERED);
    }

    function test_borrower_only_functions() public {
        (externalEuint64 h, bytes memory p) = _enc(L1, M);
        bytes[11] memory calls = [
            abi.encodeCall(vault.admitLender, (Rank.Senior, L2)),
            abi.encodeCall(vault.cancelTerms, (0)),
            abi.encodeCall(vault.cancelTender, ()),
            abi.encodeCall(vault.collectSurplus, ()),
            abi.encodeCall(vault.deposit, (0, h, p)),
            abi.encodeCall(vault.withdraw, (0, h, p)),
            abi.encodeCall(vault.addCash, (h, p)),
            abi.encodeCall(vault.withdrawCash, (h, p)),
            abi.encodeCall(vault.proposeTerms, (Rank.Senior, L1, 0, due, h, p)),
            abi.encodeCall(vault.repay, (Rank.Senior, L1, h, p)),
            abi.encodeCall(vault.requestException, (1, due, h, p))
        ];
        for (uint256 i; i < calls.length; i++) {
            _fails(IVaultErrors.NotBorrower.selector, L1, calls[i]);
        }
    }

    function test_a_new_vault_is_announced_and_has_invited_nobody() public {
        uint256 before = vm.snapshotState();
        vm.prank(OUTSIDER);
        address next = factory.createVault(true);
        vm.revertToState(before);
        vm.expectEmit(address(factory));
        emit FiligraneFactory.VaultCreated(OUTSIDER, next);
        vm.prank(OUTSIDER);
        factory.createVault(true);
        assertFalse(FiligraneVault(next).isInvited(B1));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import {Vm} from "forge-std/Vm.sol";
import "./utils/VaultTest.sol";

/// @dev Who can decrypt what, read from the ACL contract and not from the code.
contract PrivacyTest is VaultTest {
    address[] internal people;
    bytes32 internal publicZero;

    function setUp() public override {
        super.setUp();
        // Never written: no outside loan yet.
        (, euint64[3] memory untouched,,) = vault.books();
        publicZero = euint64.unwrap(untouched[2]);
        assertEq(plaintextOf(untouched[2]), 0);
        people = [FUND, L1, L2, X1, X2, B1, OUTSIDER];
        _lendAt(L1, 60 * M, 300, due);
        _lendAt(L2, 50 * M, 500, due);
        _registerAt(X1, 0, 50 * M, 400, due);
        _registerAt(X2, 1, 20 * M, 600, due);
        _addCash(5 * M);
    }

    /// @dev Exactly `readers` can decrypt this handle, among everyone, and it is not public.
    /// @dev An amount never touched is the public constant zero. Zama gives that constant one shared handle, so it
    ///      has every reader of every zero, and hides nothing. Any amount that has moved has its own handle.
    function _onlyReaders(bytes32 handle, address[2] memory readers, string memory what) internal view {
        assertTrue(handle != 0, what);
        if (handle == publicZero) return;
        assertFalse(_acl().isAllowedForDecryption(handle), what);
        for (uint256 i; i < people.length; i++) {
            bool expected = people[i] == readers[0] || people[i] == readers[1];
            assertEq(_acl().persistAllowed(handle, people[i]), expected, what);
        }
        assertTrue(_acl().persistAllowed(handle, address(vault)), what); // needed to decrypt through the vault
    }

    function test_a_position_is_read_by_its_lender_and_the_borrower() public view {
        address[4] memory who = [L1, L2, X1, X2];
        for (uint256 i; i < 4; i++) {
            Position memory p = vault.position(i < 2 ? Rank.Senior : Rank.Junior, who[i]);
            assertTrue(euint64.unwrap(p.claim) != publicZero, "claims have moved");
            _onlyReaders(euint64.unwrap(p.claim), [who[i], FUND], "claim");
            if (i > 1) assertTrue(euint64.unwrap(p.reserve) != publicZero, "reserves have moved");
            _onlyReaders(euint64.unwrap(p.reserve), [who[i], FUND], "reserve");
            _onlyReaders(euint64.unwrap(p.outside), [address(0), address(0)], "outside");
        }
    }

    function test_terms_are_read_by_their_lender_and_the_borrower() public view {
        for (uint256 i; i < vault.termsCount(); i++) {
            Terms memory t = vault.terms(i);
            _onlyReaders(euint64.unwrap(t.interestBps), [t.lender, FUND], "interest");
        }
    }

    function test_totals_are_read_by_the_borrower_only() public view {
        (euint64[3] memory held, euint64[3] memory outside, euint64[3] memory debt, euint64 cure) = vault.books();
        for (uint256 i; i < 3; i++) {
            _onlyReaders(euint64.unwrap(held[i]), [FUND, address(0)], "collateral");
            _onlyReaders(euint64.unwrap(outside[i]), [FUND, address(0)], "outside");
            _onlyReaders(euint64.unwrap(debt[i]), [FUND, address(0)], "debt");
        }
        _onlyReaders(euint64.unwrap(cure), [FUND, address(0)], "cure");
    }

    /// Covers every kind of operation, refusals included.
    function test_outcomes_are_read_by_the_two_sides_only() public {
        _lend(L1, 500 * M);
        _register(X1, 0, 900 * M);
        _withdraw(0, 100 * M);
        _withdrawCash(5 * M);
        _repay(Rank.Senior, L1, M);
        _repay(Rank.Junior, X1, ALL);
        _release(X1);
        _offer(X2, X3, 10 * M);
        _buy(X3, X2, M, 0);
        _setPrice(30);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _bid(B1, M);
        bool[10] memory seen;
        for (uint256 i; i < vault.operationsCount(); i++) {
            Operation memory o = vault.operation(i);
            seen[uint256(o.kind)] = true;
            _onlyReaders(euint8.unwrap(o.outcome), [o.actor, o.counterparty], "outcome");
            _onlyReaders(euint64.unwrap(o.amount), [o.actor, o.counterparty], "amount");
        }
        for (uint256 i; i < 10; i++) {
            assertTrue(seen[i], "every kind");
        }
    }

    /// A junior lender is not told: it could use it to sell its position before the others know.
    function test_coverage_is_read_by_senior_lenders_and_the_borrower() public {
        _holds();
        bytes32 h = ebool.unwrap(vault.coverage());
        assertFalse(_acl().isAllowedForDecryption(h));
        for (uint256 i; i < people.length; i++) {
            bool expected = people[i] == FUND || people[i] == L1 || people[i] == L2;
            assertEq(_acl().persistAllowed(h, people[i]), expected);
        }
    }

    /// What outsiders see of a check is the same when the vault is short and when it is not: events, gas, public data.
    function test_a_check_looks_the_same_whatever_the_answer() public {
        _holds();
        vm.warp(block.timestamp + 8 hours);
        uint256[2] memory gas;
        bytes32[2] memory logs;
        uint256 snapshot = vm.snapshotState();
        for (uint256 i; i < 2; i++) {
            _setPrice(i == 0 ? int256(101) : int256(30));
            vm.recordLogs();
            vm.prank(OUTSIDER);
            uint256 before = gasleft();
            vault.checkCoverage();
            gas[i] = before - gasleft();
            Vm.Log[] memory l = vm.getRecordedLogs();
            for (uint256 k; k < l.length; k++) {
                if (l[k].emitter != address(vault)) continue;
                logs[i] = keccak256(abi.encode(logs[i], l[k].topics.length, l[k].topics[0], l[k].data.length));
            }
            assertEq(plaintextOf(vault.coverage()), i == 0);
            (Watch[WATCHES] memory w,) = vault.watches();
            for (uint256 k; k < WATCHES; k++) {
                if (w[k].at != 0) _onlyReaders(ebool.unwrap(w[k].short), [address(0), address(0)], "watch");
            }
            vm.revertToState(snapshot);
        }
        assertEq(gas[0], gas[1]);
        assertEq(logs[0], logs[1]);
    }

    function test_a_declaration_is_read_by_its_lender_and_the_borrower() public {
        _declare(L1, 30 * M, 200 * M);
        Declaration memory d = vault.declarationOf(L1);
        _onlyReaders(euint64.unwrap(d.debt), [L1, FUND], "debt");
        _onlyReaders(euint64.unwrap(d.maximum), [L1, address(0)], "maximum"); // not even the borrower
    }

    /// Two public bits before a partial sale, one after. Nothing else, and only its bidders see the lot.
    function test_what_a_partial_sale_reveals() public {
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertTrue(_inPart());
        _invite(L1, B1);
        (,, euint64[3] memory lot) = vault.lot();
        (euint64[3] memory held,, euint64[3] memory debt,) = vault.books();
        for (uint256 i; i < 3; i++) {
            _onlyReaders(euint64.unwrap(lot[i]), [FUND, B1], "lot");
            _onlyReaders(euint64.unwrap(held[i]), [FUND, address(0)], "collateral");
        }
        _invite(L1, B2);
        _bid(B1, 90 * M);
        _bid(B2, 80 * M);
        _tallyBids();
        (,,,, euint64 best,,,) = vault.sale();
        _onlyReaders(euint64.unwrap(best), [address(0), address(0)], "best bid");
        assertTrue(_settlePart());
        (,, debt,) = vault.books();
        for (uint256 i; i < 3; i++) {
            _onlyReaders(euint64.unwrap(debt[i]), [FUND, address(0)], "debt");
        }
        _onlyReaders(euint64.unwrap(vault.position(Rank.Senior, L2).claim), [L2, FUND], "claim");
    }

    function test_votes_stay_secret_until_the_result() public {
        _lend(L3, 10 * M);
        _lend(L4, 10 * M);
        _request(6, 100);
        address[4] memory l = [L1, L2, L3, L4];
        bytes32 fee = euint64.unwrap(vault.exception().feeBps);
        for (uint256 i; i < 4; i++) {
            assertTrue(_acl().persistAllowed(fee, l[i]));
            _vote(l[i], 90);
            bytes32 consent = ebool.unwrap(vault.exception().consent);
            assertFalse(_acl().isAllowedForDecryption(consent));
            assertFalse(_acl().persistAllowed(consent, FUND));
            for (uint256 j; j < 4; j++) {
                assertFalse(_acl().persistAllowed(consent, l[j]));
            }
        }
        assertFalse(_acl().persistAllowed(fee, X1));
        assertFalse(_acl().persistAllowed(fee, OUTSIDER));
        assertTrue(_endVote());
    }

    function test_offer_is_read_by_its_two_sides() public {
        _offer(X1, X2, 45 * M);
        _onlyReaders(euint64.unwrap(vault.offerOf(X1).price), [X1, X2], "price");
        // The seller shows its claim to the buyer it chose.
        assertTrue(_acl().persistAllowed(euint64.unwrap(vault.position(Rank.Junior, X1).claim), X2));
        assertFalse(_acl().persistAllowed(euint64.unwrap(vault.position(Rank.Junior, X1).claim), L1));
    }

    /// At default: collateral for invited bidders, totals for all, never a claim nor a losing bid.
    function test_what_a_default_reveals() public {
        _setPrice(30);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _invite(L1, B2);
        (euint64[3] memory held,, euint64[3] memory debt,) = vault.books();
        for (uint256 i; i < 3; i++) {
            assertTrue(_acl().persistAllowed(euint64.unwrap(held[i]), B1));
            assertFalse(_acl().persistAllowed(euint64.unwrap(held[i]), L2));
            assertFalse(_acl().isAllowedForDecryption(euint64.unwrap(held[i])));
            assertFalse(_acl().isAllowedForDecryption(euint64.unwrap(debt[i])));
        }
        _bid(B1, 80 * M);
        _bid(B2, 85 * M);
        _tallyBids();
        for (uint256 i; i < 3; i++) {
            assertTrue(_acl().isAllowedForDecryption(euint64.unwrap(debt[i])));
        }
        Bid memory b = vault.bidOf(1, B1);
        _onlyReaders(euint64.unwrap(b.amount), [B1, address(0)], "bid");
        _onlyReaders(ebool.unwrap(b.won), [B1, address(0)], "won");
        _onlyReaders(euint64.unwrap(vault.position(Rank.Senior, L1).claim), [L1, FUND], "claim");
    }

    /// Two runs that differ only by secret amounts give the same status, the same events and the same clear data.
    function test_a_refusal_looks_like_a_success() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        uint256 snapshot = vm.snapshotState();
        (uint256 n1, bytes32 t1) = _lendAndHashLogs(id, M);
        vm.revertToState(snapshot);
        (uint256 n2, bytes32 t2) = _lendAndHashLogs(id, 900 * M);
        assertEq(n1, n2);
        assertEq(t1, t2);
    }

    /// @dev Same state: only the encrypted amount differs. The price of the call data is removed, because it depends on
    ///      how many bytes of the ciphertext happen to be zero, whatever the outcome.
    function test_a_refused_loan_costs_the_same_gas_as_an_accepted_one() public {
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        uint256 snapshot = vm.snapshotState();
        (uint256 accepted, uint256 yes) = _lendGas(id, 100 * M);
        vm.revertToState(snapshot);
        (uint256 refused, uint256 no) = _lendGas(id, 241 * M);
        assertEq(yes, DONE);
        assertEq(no, NOT_COVERED);
        assertEq(accepted, refused);
    }

    function _lendGas(uint256 id, uint64 x) internal returns (uint256 used, uint256 outcome) {
        (externalEuint64 h, bytes memory p) = _enc(L1, x);
        vm.prank(L1);
        uint256 before = gasleft();
        uint256 op = vault.lend(id, h, p);
        used = before - gasleft();
        bytes memory data = abi.encodeCall(vault.lend, (id, h, p));
        for (uint256 i; i < data.length; i++) {
            used -= data[i] == 0 ? 4 : 16;
        }
        outcome = _outcome(op);
    }

    function _lendAndHashLogs(uint256 id, uint64 x) internal returns (uint256 n, bytes32 hash) {
        (externalEuint64 h, bytes memory p) = _enc(L1, x);
        vm.recordLogs();
        vm.prank(L1);
        vault.lend(id, h, p);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) && logs[i].emitter != address(cash)) continue;
            n++;
            hash = keccak256(abi.encode(hash, logs[i].emitter, logs[i].topics[0], logs[i].data.length));
        }
    }
}

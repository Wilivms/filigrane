// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import {IVaultEvents} from "../src/interfaces/IVaultEvents.sol";
import "./utils/VaultTest.sol";

/// @dev The page, the guardian and the crank follow the vault by its events. Each one is announced, by the right step and
///      with the right content.
contract EventsTest is VaultTest {
    function setUp() public override {
        super.setUp();
        vm.recordLogs();
    }

    function _w(address a) private pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    function _w(Rank r) private pure returns (bytes32) {
        return bytes32(uint256(r));
    }

    function _w(uint256 n) private pure returns (bytes32) {
        return bytes32(n);
    }

    /// @dev The last transactions announced this, once. Forgets what they announced if `last`.
    function _said(Vm.Log[] memory logs, bytes32 event_, bytes32 a, bytes32 b, bytes memory data) private view {
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != event_) continue;
            if (logs[i].topics.length > 1 && logs[i].topics[1] != a) continue;
            if (logs[i].topics.length > 2 && logs[i].topics[2] != b) continue;
            if (keccak256(logs[i].data) == keccak256(data)) found++;
        }
        assertEq(found, 1, "announced once");
    }

    function _said(bytes32 event_, bytes32 a, bytes32 b, bytes memory data) private view {
        _said(vm.getRecordedLogs(), event_, a, b, data);
    }

    function test_seats_and_terms_are_announced() public {
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Junior, X1)));
        _said(IVaultEvents.LenderAdmitted.selector, _w(Rank.Junior), _w(X1), "");
        uint256 id = _propose(Rank.Junior, X1, 1, due, 300);
        bytes memory terms = abi.encode(Rank.Junior, uint8(1), due, vault.terms(id).interestBps);
        _said(IVaultEvents.TermsProposed.selector, _w(id), _w(X1), terms);
        _send("cancelTerms", FUND, abi.encodeCall(vault.cancelTerms, (id)));
        _said(IVaultEvents.TermsCancelled.selector, _w(id), 0, "");
        _send("requestClose", X1, abi.encodeCall(vault.requestClose, (Rank.Junior, X1)));
        ebool check = vault.position(Rank.Junior, X1).closeCheck;
        _said(IVaultEvents.CloseRequested.selector, _w(Rank.Junior), _w(X1), abi.encode(check));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(check);
        _send("closePosition", OUTSIDER, abi.encodeCall(vault.closePosition, (Rank.Junior, X1, empty, proof)));
        _said(IVaultEvents.PositionClosed.selector, _w(Rank.Junior), _w(X1), "");
    }

    function test_resale_and_declarations_are_announced() public {
        _register(X1, 0, 20 * M);
        _offer(X1, X2, 10 * M);
        _said(IVaultEvents.PositionOffered.selector, _w(X1), _w(X2), abi.encode(vault.offerOf(X1).price));
        _send("cancelOffer", X1, abi.encodeCall(vault.cancelOffer, ()));
        _said(IVaultEvents.OfferCancelled.selector, _w(X1), 0, "");
        _declare(X1, M, 500 * M);
        Declaration memory d = vault.declarationOf(X1);
        assertEq(d.until, block.timestamp + 30 days);
        _said(IVaultEvents.DebtDeclared.selector, _w(X1), 0, abi.encode(d.until, d.debt));
        _send("removeDeclaration", X1, abi.encodeCall(vault.removeDeclaration, (X1)));
        _said(IVaultEvents.DeclarationRemoved.selector, _w(X1), 0, "");
    }

    function test_a_vote_is_announced() public {
        _fourLoans();
        _request(5, 100);
        ExceptionState memory e = vault.exception();
        _said(IVaultEvents.ExceptionRequested.selector, _w(1), 0, abi.encode(uint8(5), e.voteEnds, e.until, e.feeBps));
        address[4] memory l = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            _vote(l[i], 100);
            _said(IVaultEvents.VoteCast.selector, _w(1), _w(l[i]), "");
        }
        assertTrue(_endVote());
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _said(logs, IVaultEvents.VoteTallied.selector, _w(1), 0, abi.encode(vault.exception().consent));
        _said(logs, IVaultEvents.ExceptionResolved.selector, _w(1), 0, abi.encode(true));
        _said(logs, IVaultEvents.ExceptionActivated.selector, _w(1), 0, abi.encode(uint8(5), e.until));
    }

    function test_a_vote_that_is_dropped_is_announced_as_a_no() public {
        _fourLoans();
        _request(5, 100);
        vm.warp(vault.exception().voteEnds);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        vm.warp(block.timestamp + 1 hours + 1);
        vm.getRecordedLogs();
        _send("abandonVote", OUTSIDER, abi.encodeCall(vault.abandonVote, ()));
        _said(IVaultEvents.ExceptionResolved.selector, _w(1), 0, abi.encode(false));
    }

    function test_a_tender_is_announced() public {
        _lend(L1, M);
        uint40 later = due + 1 days;
        _openTender(20 * M, 500, later);
        _said(IVaultEvents.TenderOpened.selector, _w(1), 0, abi.encode(later, uint40(block.timestamp + 1 hours)));
        _send("offerLoan", L1, _offerData(L1, 30 * M, 200, 0, 1, true));
        vm.warp(vault.tender(1).closesAt);
        vm.getRecordedLogs();
        for (uint256 n; vault.tender(1).phase == TenderPhase.Open; n++) {
            _send("countTender", OUTSIDER, abi.encodeCall(vault.countTender, ()));
            Vm.Log[] memory logs = vm.getRecordedLogs();
            if (vault.tender(1).phase == TenderPhase.Open) {
                _said(logs, IVaultEvents.TenderCounted.selector, _w(1), 0, abi.encode(vault.tender(1).step));
            } else {
                _said(logs, IVaultEvents.TenderEnded.selector, _w(1), 0, abi.encode(true));
            }
        }
        _refundTender(1);
        _said(IVaultEvents.TenderRefunded.selector, _w(1), 0, abi.encode(uint256(1)));
        _openTender(20 * M, 500, later);
        _send("cancelTender", FUND, abi.encodeCall(vault.cancelTender, ()));
        _said(IVaultEvents.TenderEnded.selector, _w(2), 0, abi.encode(false));
    }

    function test_a_refused_verdict_is_announced() public {
        _twoLoans();
        _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
        _said(IVaultEvents.CoverageChecked.selector, 0, 0, abi.encode(vault.coverage()));
        vm.warp(block.timestamp + vault.delays().grace);
        _send("confirmShortfall", L1, abi.encodeCall(vault.confirmShortfall, ()));
        (ebool a, ebool b,,,) = vault.verdict();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _said(logs, IVaultEvents.VerdictRequested.selector, _w(L1), 0, abi.encode(a, b));
        _said(logs, IVaultEvents.StateChanged.selector, 0, 0, abi.encode(State.Confirming));
        assertFalse(_verdict());
        logs = vm.getRecordedLogs();
        _said(logs, IVaultEvents.VerdictRefused.selector, _w(L1), 0, "");
        _said(logs, IVaultEvents.StateChanged.selector, 0, 0, abi.encode(State.Open));
        (a,,,,) = vault.verdict();
        assertEq(ebool.unwrap(a), 0, "an answer is used once");
    }

    /// @dev `minimumBidBps` is the third value of the sale.
    function _started(Vm.Log[] memory logs, bool part) private view {
        (uint32 round, uint40 endsAt,, uint256 least,,,,) = vault.sale();
        _said(logs, IVaultEvents.SaleRoundStarted.selector, _w(round), 0, abi.encode(least, endsAt, part));
    }

    function test_a_sale_in_part_is_announced() public {
        _lend(L1, 10 * M);
        _lendAt(L2, 10 * M, 0, due + 10 days);
        vm.warp(vault.overdueFrom(Rank.Senior, L1));
        vm.getRecordedLogs();
        assertTrue(_confirmOverdue(Rank.Senior, L1));
        assertTrue(_inPart());
        _started(vm.getRecordedLogs(), true);
        _invite(L1, B1);
        _said(IVaultEvents.BidderInvited.selector, _w(L1), _w(B1), "");
        _invite(L1, B2);
        _bid(B1, 37 * M);
        _bid(B2, 36 * M);
        vm.getRecordedLogs();
        uint32 round = _round();
        _tallyBids();
        (, ebool sold,) = vault.lot();
        _said(IVaultEvents.PartialSaleTallied.selector, _w(round), 0, abi.encode(sold));
        assertTrue(_settlePart());
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _said(logs, IVaultEvents.PartialSaleSettled.selector, _w(round), _w(L1), "");
        _said(logs, IVaultEvents.StateChanged.selector, 0, 0, abi.encode(State.Open));
        _settleBid(round, B1);
        _said(IVaultEvents.BidSettled.selector, _w(round), _w(B1), abi.encode(vault.bidOf(round, B1).won));
    }

    function test_a_full_sale_is_announced() public {
        _twoLoans();
        assertTrue(_declareOverdue(Rank.Senior, L2));
        _toFullSale();
        _started(vm.getRecordedLogs(), false);
        _invite(L1, B1);
        _bid(B1, 250 * M);
        vm.getRecordedLogs();
        _tallyBids();
        uint32 round = _round();
        (,,,, euint64 proceeds,,,) = vault.sale();
        _said(IVaultEvents.BidsTallied.selector, _w(round), 0, abi.encode(proceeds));
        _settle();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint64[3] memory owed = [150 * M, uint64(0), 0];
        _said(
            logs,
            IVaultEvents.SaleSettled.selector,
            _w(round),
            0,
            abi.encode(uint64(250 * M), owed, owed, uint64(100 * M))
        );
        _said(logs, IVaultEvents.StateChanged.selector, 0, 0, abi.encode(State.Settled));
        uint64 had = _cashOf(L1);
        _collect(Rank.Senior, L1);
        logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] != IVaultEvents.PayoutCollected.selector) continue;
            assertEq(logs[i].topics[1], _w(Rank.Senior));
            assertEq(logs[i].topics[2], _w(L1));
            assertEq(plaintextOf(abi.decode(logs[i].data, (euint64))), _cashOf(L1) - had);
            n++;
        }
        assertEq(n, 1);
        _send("collectSurplus", FUND, abi.encodeCall(vault.collectSurplus, ()));
        _said(IVaultEvents.SurplusCollected.selector, 0, 0, abi.encode(uint64(100 * M)));
    }
}

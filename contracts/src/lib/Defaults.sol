// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Risk} from "./Risk.sol";
import {Sale} from "./Sale.sol";
import {Position, Rank, ShortfallReport, State, VaultState, VotePhase} from "../VaultTypes.sol";

/// @title From a problem to a default: a first public proof, a grace period, then a second public proof.
/// @dev Two causes: a shortfall (senior claims not covered, reserve and cure cash included) and a missed due date.
library Defaults {
    // ---------------------------------------------------------------- private check

    /// @notice Tells the borrower and every lender, and nobody else, whether senior claims are covered.
    function check(VaultState storage s) external {
        ebool covered = FHE.allowThis(Risk.holds(s));
        FHE.allow(covered, s.borrower);
        for (uint256 r; r < 3; r += 2) {
            address[] storage list = s.lenders[Rank(r)];
            for (uint256 i; i < list.length; i++) {
                FHE.allow(covered, list[i]);
            }
        }
        s.coverage = covered;
        emit IVaultEvents.CoverageChecked(covered);
    }

    // ---------------------------------------------------------------- shortfall

    /// @notice A senior lender asks for a public yes or no: are senior claims short?
    /// @dev One report per lender. A friendly lender of the borrower cannot overwrite someone else's.
    function reportShortfall(VaultState storage s) external {
        require(s.positions[Rank.Senior][msg.sender].admitted, IVaultErrors.NotLender());
        require(!_alarmLive(s), IVaultErrors.AlarmActive());
        ebool short = FHE.makePubliclyDecryptable(FHE.not(Risk.holds(s)));
        s.reports[msg.sender] = ShortfallReport(uint40(block.timestamp), short);
        emit IVaultEvents.ShortfallReported(msg.sender, short);
    }

    /// @notice Starts the grace period if the KMS says yes.
    function proveShortfall(VaultState storage s, address reporter, bool short, bytes calldata proof) external {
        require(!_alarmLive(s), IVaultErrors.AlarmActive());
        ShortfallReport memory r = s.reports[reporter];
        Book.requireRecent(s, r.at);
        Book.verify(ebool.unwrap(r.short), short, proof);
        delete s.reports[reporter];
        if (short) {
            s.alarmAt = uint40(block.timestamp);
            uint40 from = s.alarmAt + s.delays.grace;
            emit IVaultEvents.ShortfallAlarm(from, from + s.delays.alarmWindow);
        }
    }

    /// @notice After the grace period, the second proof. The vault freezes until it comes.
    /// @dev Senior lenders ask for it to open the sale. The borrower asks for it to clear an alarm it has cured.
    function confirmShortfall(VaultState storage s) external {
        bool allowed = msg.sender == s.borrower || s.positions[Rank.Senior][msg.sender].admitted;
        require(allowed, IVaultErrors.NotLender());
        require(_alarmLive(s), IVaultErrors.NoAlarm());
        uint256 from = uint256(s.alarmAt) + s.delays.grace;
        require(block.timestamp >= from, IVaultErrors.TooEarly(from));
        s.confirmingLender = address(0);
        _freeze(s, FHE.not(Risk.holds(s)));
    }

    /// @dev An alarm dies after its window, so nobody can keep an old one to skip the grace period later.
    function _alarmLive(VaultState storage s) private view returns (bool) {
        return s.alarmAt != 0 && block.timestamp <= uint256(s.alarmAt) + s.delays.grace + s.delays.alarmWindow;
    }

    // ---------------------------------------------------------------- missed due date

    /// @notice A lender whose due date has passed asks for a public yes or no: is my claim unpaid?
    function reportOverdue(VaultState storage s, Rank rank) external {
        Position storage p = _due(s, rank, msg.sender);
        require(p.overdueSince == 0, IVaultErrors.AlarmActive());
        p.overdueReportedAt = uint40(block.timestamp);
        p.overdueCheck = FHE.makePubliclyDecryptable(FHE.gt(p.claim, 0));
        emit IVaultEvents.OverdueReported(rank, msg.sender, p.overdueCheck);
    }

    function proveOverdue(VaultState storage s, Rank rank, address lender, bool unpaid, bytes calldata proof) external {
        Position storage p = s.positions[rank][lender];
        require(p.overdueSince == 0, IVaultErrors.AlarmActive());
        Book.requireRecent(s, p.overdueReportedAt);
        Book.verify(ebool.unwrap(p.overdueCheck), unpaid, proof);
        p.overdueCheck = ebool.wrap(0);
        p.overdueReportedAt = 0;
        if (unpaid) {
            p.overdueSince = uint40(block.timestamp);
            s.overdueAlarms++;
            emit IVaultEvents.OverdueAlarm(rank, lender, p.overdueSince + s.delays.grace);
        }
    }

    /// @notice After the grace period, the second proof. The lender asks for it, or the borrower to clear a paid alarm.
    function confirmOverdue(VaultState storage s, Rank rank, address lender) external {
        require(msg.sender == lender || msg.sender == s.borrower, IVaultErrors.NotAllowed());
        Position storage p = _due(s, rank, lender);
        require(p.overdueSince != 0, IVaultErrors.NoAlarm());
        uint256 from = uint256(p.overdueSince) + s.delays.grace;
        require(block.timestamp >= from, IVaultErrors.TooEarly(from));
        (s.confirmingLender, s.confirmingRank) = (lender, rank);
        _freeze(s, FHE.gt(p.claim, 0));
    }

    function _due(VaultState storage s, Rank rank, address lender) private view returns (Position storage p) {
        p = s.positions[rank][lender];
        require(p.admitted, IVaultErrors.NotLender());
        require(p.due != 0 && block.timestamp >= p.due, IVaultErrors.NotDue());
    }

    // ---------------------------------------------------------------- verdict

    /// @dev Frozen while the proof is awaited: the answer must still be true when it arrives.
    ///      Not while the fees of an exception are being credited: some lenders of a rank would keep theirs and the
    ///      others would not. Anyone can finish the credits, so this delays nothing.
    function _freeze(VaultState storage s, ebool inDefault) private {
        require(s.exception.phase != VotePhase.Crediting, IVaultErrors.ExceptionInProgress());
        s.verdict = FHE.makePubliclyDecryptable(inDefault);
        s.confirmingSince = uint40(block.timestamp);
        Book.setState(s, State.Confirming);
        emit IVaultEvents.VerdictRequested(s.verdict);
    }

    function resolve(VaultState storage s, bool inDefault, bytes calldata proof) external {
        Book.verify(ebool.unwrap(s.verdict), inDefault, proof);
        s.verdict = ebool.wrap(0);
        if (inDefault) {
            Sale.open(s);
            return;
        }
        address lender = s.confirmingLender;
        if (lender == address(0)) {
            s.alarmAt = 0;
            emit IVaultEvents.ShortfallCleared();
        } else {
            Book.clearOverdue(s, s.positions[s.confirmingRank][lender]);
            emit IVaultEvents.OverdueCleared(s.confirmingRank, lender);
        }
        Book.setState(s, State.Open);
    }

    /// @notice Unfreezes the vault if the proof never came. The alarm stays, so the lender can ask again.
    function unfreeze(VaultState storage s) external {
        uint256 from = uint256(s.confirmingSince) + s.delays.proofWindow;
        require(block.timestamp > from, IVaultErrors.TooEarly(from + 1));
        s.verdict = ebool.wrap(0);
        Book.setState(s, State.Open);
    }
}

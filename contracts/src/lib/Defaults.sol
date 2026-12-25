// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Lots} from "./Lots.sol";
import {Risk} from "./Risk.sol";
import {Sale} from "./Sale.sol";
import {WATCHES, Position, Rank, State, VaultState, VotePhase, Watch} from "../VaultTypes.sol";

/// @title From a problem to a default: a silent grace period, then one public proof.
/// @dev Two causes: a shortfall (senior claims not covered, reserve and cure cash included) and a missed due date.
library Defaults {
    // ---------------------------------------------------------------- shortfall

    /// @notice Are senior claims covered? The borrower and the senior lenders can read the answer, nobody else.
    /// @dev Anyone can call it, and the transaction looks the same whatever the answer. The answer is also kept: a
    ///      default needs one that is a grace period old, and no covered answer since.
    function check(VaultState storage s) external {
        ebool covered = FHE.allowThis(Risk.holds(s));
        FHE.allow(covered, s.borrower);
        address[] storage list = s.lenders[Rank.Senior];
        for (uint256 i; i < list.length; i++) {
            FHE.allow(covered, list[i]);
        }
        s.coverage = covered;
        _remember(s, FHE.allowThis(FHE.not(covered)));
        emit IVaultEvents.CoverageChecked(covered);
    }

    function _remember(VaultState storage s, ebool short) private {
        for (uint256 i; i < WATCHES; i++) {
            Watch storage w = s.watches[i];
            if (_live(s, w.at)) w.short = FHE.allowThis(FHE.and(w.short, short));
        }
        // Kept only from time to time, so that calling again and again does not push out the old answers.
        if (block.timestamp < uint256(s.watches[s.lastWatch].at) + s.delays.grace / (WATCHES - 1)) return;
        s.lastWatch = uint8((s.lastWatch + 1) % WATCHES);
        s.watches[s.lastWatch] = Watch(uint40(block.timestamp), short);
    }

    function _live(VaultState storage s, uint256 at) private view returns (bool) {
        return at != 0 && block.timestamp <= at + s.delays.grace + s.delays.alarmWindow;
    }

    /// @notice A senior lender asks for the public verdict: short a grace period ago, at each check since, and now?
    function confirmShortfall(VaultState storage s) external {
        require(s.positions[Rank.Senior][msg.sender].admitted, IVaultErrors.NotLender());
        ebool short = _oldAnswer(s);
        s.confirmingRank = Rank.Reserve; // no late claim
        _freeze(s, FHE.and(short, FHE.not(Risk.holds(s))), FHE.asEbool(false));
    }

    /// @dev The most recent answer that is old enough. An older one would only be harder to satisfy.
    function _oldAnswer(VaultState storage s) private view returns (ebool) {
        for (uint256 k; k < WATCHES; k++) {
            Watch storage w = s.watches[(s.lastWatch + WATCHES - k) % WATCHES];
            if (!_live(s, w.at)) break;
            if (block.timestamp >= uint256(w.at) + s.delays.grace) return w.short;
        }
        revert IVaultErrors.NoAlarm();
    }

    // ---------------------------------------------------------------- missed due date

    /// @notice The caller asks for the public verdict on its own claim: is it still unpaid, a grace period after its due
    ///         date? No report is needed before: that date is public, and the grace period starts by itself.
    function confirmOverdue(VaultState storage s, Rank rank) external {
        Position storage p = s.positions[rank][msg.sender];
        require(p.admitted, IVaultErrors.NotLender());
        require(Book.pastDue(p), IVaultErrors.NotDue());
        uint256 from = uint256(p.due) + s.delays.grace;
        require(block.timestamp >= from, IVaultErrors.TooEarly(from));
        s.confirmingRank = rank;
        ebool unpaid = FHE.gt(p.claim, 0);
        _freeze(s, unpaid, FHE.and(unpaid, Lots.assess(s, p)));
    }

    // ---------------------------------------------------------------- verdict

    /// @dev Frozen while the proof is awaited: the answer must still be true when it arrives. A lender who was told no
    ///      waits for a grace period, so it cannot freeze the vault again and again.
    ///      Not while the fees of an exception are being credited: some lenders of a rank would keep theirs and the
    ///      others would not. Anyone can finish the credits, so this delays nothing.
    function _freeze(VaultState storage s, ebool inDefault, ebool inPart) private {
        require(s.exception.phase != VotePhase.Crediting, IVaultErrors.ExceptionInProgress());
        uint256 from = uint256(s.refusedAt[msg.sender]) + s.delays.grace;
        require(block.timestamp >= from, IVaultErrors.TooEarly(from));
        s.verdict = FHE.makePubliclyDecryptable(inDefault);
        s.partly = FHE.makePubliclyDecryptable(inPart);
        s.confirmingLender = msg.sender;
        s.confirmingSince = uint40(block.timestamp);
        Book.setState(s, State.Confirming);
        emit IVaultEvents.VerdictRequested(msg.sender, s.verdict, s.partly);
    }

    function resolve(VaultState storage s, bool inDefault, bool inPart, bytes calldata proof) external {
        bytes32[] memory handles = new bytes32[](2);
        (handles[0], handles[1]) = (ebool.unwrap(s.verdict), ebool.unwrap(s.partly));
        FHE.checkSignatures(handles, abi.encode(inDefault, inPart), proof);
        s.verdict = ebool.wrap(0);
        if (inDefault) {
            Sale.open(s, inPart);
            return;
        }
        s.refusedAt[s.confirmingLender] = uint40(block.timestamp);
        emit IVaultEvents.VerdictRefused(s.confirmingLender);
        Book.setState(s, State.Open);
    }

    /// @notice Unfreezes the vault if the proof never came. The lender can ask again.
    function unfreeze(VaultState storage s) external {
        uint256 from = uint256(s.confirmingSince) + s.delays.proofWindow;
        require(block.timestamp > from, IVaultErrors.TooEarly(from + 1));
        s.verdict = ebool.wrap(0);
        Book.setState(s, State.Open);
    }
}

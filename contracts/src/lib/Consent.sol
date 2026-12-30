// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {
    MAX_POINTS,
    MAX_TERM,
    MIN_VOTERS,
    ExceptionState,
    Position,
    Rank,
    VaultState,
    VotePhase
} from "../VaultTypes.sol";

/// @title Exceptions: a lower coverage threshold, for a time, if every senior lender secretly agrees.
/// @dev Unanimity, so friendly lenders added by the borrower can never force a yes. A lender whose claim is zero
///      neither blocks nor counts. Only the final yes or no is published.
library Consent {
    /// @dev One credit costs about 3.4M HCU, so four fit in a transaction.
    uint256 private constant CREDITS_PER_CALL = 4;

    /// @param points Points taken off the 100% threshold. The level is absolute: it replaces the exception in force.
    /// @param feeBps Encrypted fee, in basis points of each senior claim, at most 1% per point. The debt therefore
    ///        never grows by more than what the threshold gives.
    function request(VaultState storage s, uint8 points, uint40 until, externalEuint64 feeBps, bytes calldata proof)
        external
    {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.None, IVaultErrors.ExceptionInProgress());
        require(!Book.tenderLive(s), IVaultErrors.TenderInProgress());
        require(points > 0 && points <= MAX_POINTS, IVaultErrors.InvalidPoints());
        address[] storage voters = s.lenders[Rank.Senior];
        require(voters.length >= MIN_VOTERS, IVaultErrors.NotEnoughLenders());
        if (e.round > 0) {
            uint256 next = uint256(e.voteEnds) + s.delays.voteCooldown;
            require(block.timestamp >= next, IVaultErrors.TooEarly(next));
        }
        uint40 voteEnds = uint40(block.timestamp + s.delays.vote);
        require(until > voteEnds && until <= block.timestamp + MAX_TERM, IVaultErrors.InvalidDate());

        e.phase = VotePhase.Voting;
        e.points = points;
        e.votesCast = 0;
        e.round++;
        e.voteEnds = voteEnds;
        e.until = until;
        euint64 fee = Book.share(FHE.min(FHE.fromExternal(feeBps, proof), uint64(points) * 100), s.borrower);
        for (uint256 i; i < voters.length; i++) {
            FHE.allow(fee, voters[i]);
        }
        e.feeBps = fee;
        e.consent = FHE.allowThis(FHE.asEbool(true));
        emit IVaultEvents.ExceptionRequested(e.round, points, voteEnds, until, fee);
    }

    /// @notice A senior lender gives its secret minimum fee. Nobody can ever decrypt it.
    function vote(VaultState storage s, externalEuint64 minimumBps, bytes calldata proof) external {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.Voting, IVaultErrors.NoVoteInProgress());
        require(block.timestamp < e.voteEnds, IVaultErrors.TooLate());
        Position storage p = s.positions[Rank.Senior][msg.sender];
        require(p.admitted, IVaultErrors.NotLender());
        require(!s.voted[e.round][msg.sender], IVaultErrors.AlreadyVoted());
        s.voted[e.round][msg.sender] = true;
        e.votesCast++;
        ebool agrees = FHE.or(FHE.ge(e.feeBps, FHE.fromExternal(minimumBps, proof)), FHE.eq(p.claim, 0));
        e.consent = FHE.allowThis(FHE.and(e.consent, agrees));
        emit IVaultEvents.VoteCast(e.round, msg.sender);
    }

    /// @notice Counts the votes, once everyone has voted or time is up. A silent lender with a live loan means no, and so
    ///         does an unpaid junior claim past its due date: a fee would be paid before it.
    function tally(VaultState storage s) external {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.Voting, IVaultErrors.NoVoteInProgress());
        address[] storage voters = s.lenders[Rank.Senior];
        require(e.votesCast == voters.length || block.timestamp >= e.voteEnds, IVaultErrors.TooEarly(e.voteEnds));
        e.phase = VotePhase.Tallying;
        e.talliedAt = uint40(block.timestamp);
        ebool consent = e.consent;
        euint64 live = FHE.asEuint64(0);
        for (uint256 i; i < voters.length; i++) {
            ebool empty = FHE.eq(s.positions[Rank.Senior][voters[i]].claim, 0);
            live = FHE.add(live, FHE.select(empty, FHE.asEuint64(0), FHE.asEuint64(1)));
            if (!s.voted[e.round][voters[i]]) consent = FHE.and(consent, empty);
        }
        address[] storage juniors = s.lenders[Rank.Junior];
        for (uint256 i; i < juniors.length; i++) {
            Position storage p = s.positions[Rank.Junior][juniors[i]];
            if (Book.pastDue(p)) consent = FHE.and(consent, FHE.eq(p.claim, 0));
        }
        e.consent = FHE.makePubliclyDecryptable(FHE.and(consent, FHE.ge(live, uint64(MIN_VOTERS))));
        FHE.allowThis(e.consent);
        emit IVaultEvents.VoteTallied(e.round, e.consent);
    }

    /// @notice Brings the KMS proof of the result. A yes counts as a no if a junior claim has become late since the tally.
    function resolve(VaultState storage s, bool approved, bytes calldata proof) external {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.Tallying, IVaultErrors.NoVoteInProgress());
        Book.verify(ebool.unwrap(e.consent), approved, proof);
        approved = approved && !_juniorDueSince(s, e.talliedAt);
        if (approved) {
            e.phase = VotePhase.Crediting;
            e.creditsLeft = uint8(s.lenders[Rank.Senior].length);
        } else {
            e.phase = VotePhase.None;
        }
        emit IVaultEvents.ExceptionResolved(e.round, approved);
    }

    function _juniorDueSince(VaultState storage s, uint256 time) private view returns (bool) {
        address[] storage list = s.lenders[Rank.Junior];
        for (uint256 i; i < list.length; i++) {
            Position storage p = s.positions[Rank.Junior][list[i]];
            if (Book.pastDue(p) && p.due > time) return true;
        }
        return false;
    }

    /// @notice Adds the fee to each senior claim. The exception starts once every lender has been credited.
    function creditFees(VaultState storage s) external {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.Crediting, IVaultErrors.NoVoteInProgress());
        uint256 left = e.creditsLeft;
        euint64 debt = s.debt[uint256(Rank.Senior)];
        for (uint256 n; n < CREDITS_PER_CALL && left > 0; n++) {
            address lender = s.lenders[Rank.Senior][--left];
            Position storage p = s.positions[Rank.Senior][lender];
            euint64 fee = FHE.mulDiv(p.claim, e.feeBps, 10_000);
            Book.setClaim(s, p, lender, FHE.add(p.claim, fee));
            debt = FHE.add(debt, fee);
        }
        Book.setDebt(s, Rank.Senior, debt);
        e.creditsLeft = uint8(left);
        if (left == 0) {
            e.phase = VotePhase.None;
            e.grantedPoints = e.points;
            e.grantedUntil = e.until;
            emit IVaultEvents.ExceptionActivated(e.round, e.points, e.until);
        }
    }

    /// @notice Drops a vote whose proof never came, so that a silent KMS cannot freeze new loans.
    function abandon(VaultState storage s) external {
        ExceptionState storage e = s.exception;
        require(e.phase == VotePhase.Tallying, IVaultErrors.NoVoteInProgress());
        uint256 from = uint256(e.talliedAt) + s.delays.proofWindow;
        require(block.timestamp > from, IVaultErrors.TooEarly(from + 1));
        e.phase = VotePhase.None;
        emit IVaultEvents.ExceptionResolved(e.round, false);
    }
}

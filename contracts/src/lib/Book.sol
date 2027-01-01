// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {
    ASSETS,
    Kind,
    NO_ASSET,
    Operation,
    Position,
    Rank,
    State,
    Tender,
    TenderPhase,
    VaultState
} from "../VaultTypes.sol";

/// @title Shared bookkeeping: who can read what, transfers, and the outcome of each encrypted operation.
library Book {
    // ---------------------------------------------------------------- reading rights

    function zero() internal returns (euint64) {
        return FHE.allowThis(FHE.asEuint64(0));
    }

    /// @dev The vault and `reader` can use and decrypt `x`.
    function share(euint64 x, address reader) internal returns (euint64) {
        FHE.allowThis(x);
        return FHE.allow(x, reader);
    }

    // ---------------------------------------------------------------- writes

    /// @dev A claim is readable by its lender and by the borrower, nobody else.
    function setClaim(VaultState storage s, Position storage p, address lender, euint64 claim) internal {
        p.claim = FHE.allow(share(claim, lender), s.borrower);
        p.closeCheck = ebool.wrap(0);
    }

    /// @dev Does not void a close check: a reserve only grows together with a claim. Voiding it here would let anyone
    ///      stop a position from closing, by sending `releaseReserve` before the proof.
    function setReserve(VaultState storage s, Position storage p, address lender, euint64 reserve) internal {
        p.reserve = FHE.allow(share(reserve, lender), s.borrower);
    }

    /// @dev Totals are readable by the borrower only.
    function setDebt(VaultState storage s, Rank rank, euint64 total) internal {
        s.debt[uint256(rank)] = share(total, s.borrower);
    }

    function setCollateral(VaultState storage s, uint256 i, euint64 held, euint64 weight) internal {
        s.collateral[i] = share(held, s.borrower);
        s.weight[i] = FHE.allowThis(weight);
    }

    function setOutside(VaultState storage s, uint256 i, euint64 outside, euint64 outsideWeight, euint64 weight)
        internal
    {
        s.outside[i] = share(outside, s.borrower);
        s.outsideWeight[i] = FHE.allowThis(outsideWeight);
        s.weight[i] = FHE.allowThis(weight);
    }

    function pastDue(Position storage p) internal view returns (bool) {
        return p.due != 0 && block.timestamp >= p.due;
    }

    function setState(VaultState storage s, State state) internal {
        s.state = state;
        emit IVaultEvents.StateChanged(state);
    }

    // ---------------------------------------------------------------- tender

    /// @dev From its opening to its decision. A tender that nobody finished is over after one proof window: this follows
    ///      from the dates, so it can block nothing for ever, and never lives at the same second as its refunds.
    function tenderLive(VaultState storage s) internal view returns (bool) {
        Tender storage t = s.tenders[s.tenderRound];
        return t.phase == TenderPhase.Open && block.timestamp < uint256(t.closesAt) + s.delays.proofWindow;
    }

    /// @dev Meanwhile no other debt can be added: the maximums of the lenders have been tested, or will be. Nothing leaves the
    ///      vault either: a count that is done again after its blocks were dropped must find the same answer.
    function tenderCounting(VaultState storage s) internal view returns (bool) {
        return tenderLive(s) && block.timestamp >= s.tenders[s.tenderRound].closesAt;
    }

    function endTender(VaultState storage s) internal {
        s.tenders[s.tenderRound].phase = TenderPhase.Ended;
        emit IVaultEvents.TenderEnded(s.tenderRound, false);
    }

    /// @dev Has this lender made an offer that is not decided yet?
    function offering(VaultState storage s, address lender) internal view returns (bool) {
        return tenderLive(s) && FHE.isInitialized(s.tenderOffers[s.tenderRound][lender].locked);
    }

    // ---------------------------------------------------------------- transfers

    function pull(IERC7984 token, address from, address to, euint64 amount) internal returns (euint64) {
        FHE.allowTransient(amount, address(token));
        return token.confidentialTransferFrom(from, to, amount);
    }

    function push(IERC7984 token, address to, euint64 amount) internal returns (euint64) {
        FHE.allowTransient(amount, address(token));
        return token.confidentialTransfer(to, amount);
    }

    // ---------------------------------------------------------------- outcome of an operation

    /// @notice Stores what really moved and why. The transaction succeeds either way, so this is how a user knows.
    /// @param covered False if the coverage test refused the operation.
    /// @param filled False if the amount asked was not available (balance, limit, or price).
    function record(
        VaultState storage s,
        Kind kind,
        address actor,
        address counterparty,
        euint64 amount,
        ebool covered,
        ebool filled
    ) internal returns (uint256) {
        return _store(s, kind, NO_ASSET, actor, counterparty, amount, _outcome(covered, filled));
    }

    /// @notice Same for a move of collateral by the borrower: the amount is in units of asset `i`.
    function recordCollateral(VaultState storage s, Kind kind, uint8 i, euint64 amount, ebool covered, ebool filled)
        internal
        returns (uint256)
    {
        return _store(s, kind, i, s.borrower, address(0), amount, _outcome(covered, filled));
    }

    function _outcome(ebool covered, ebool filled) private returns (euint8) {
        return FHE.select(covered, FHE.select(filled, FHE.asEuint8(1), FHE.asEuint8(3)), FHE.asEuint8(2));
    }

    function _store(
        VaultState storage s,
        Kind kind,
        uint8 asset,
        address actor,
        address counterparty,
        euint64 amount,
        euint8 outcome
    ) private returns (uint256 id) {
        FHE.allowThis(outcome);
        FHE.allow(outcome, actor);
        share(amount, actor);
        if (counterparty != address(0)) {
            FHE.allow(outcome, counterparty);
            FHE.allow(amount, counterparty);
        }
        id = s.operations.length;
        s.operations.push(Operation(kind, asset, actor, counterparty, uint40(block.timestamp), amount, outcome));
        emit IVaultEvents.OperationRecorded(id, kind, actor, counterparty, asset, amount, outcome);
    }

    // ---------------------------------------------------------------- proofs

    /// @dev Reverts unless the KMS signed `cleartexts` as the decryption of `handles`.
    function verify(bytes32 handle, bool cleartext, bytes calldata proof) internal {
        require(handle != 0, IVaultErrors.NothingToProve());
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = handle;
        FHE.checkSignatures(handles, abi.encode(cleartext), proof);
    }
}

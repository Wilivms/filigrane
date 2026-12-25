// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {Kind, Rank, State} from "../VaultTypes.sol";

/// @notice Every event of a vault. Amounts are always encrypted handles, except the public results of a sale.
interface IVaultEvents {
    /// @notice One encrypted operation. `actor` and `counterparty` can decrypt `amount` and `outcome`.
    ///         `amount` is in units of collateral `asset`, or in cash if `asset` is 255.
    event OperationRecorded(
        uint256 indexed id,
        Kind indexed kind,
        address indexed actor,
        address counterparty,
        uint8 asset,
        euint64 amount,
        euint8 outcome
    );
    event StateChanged(State state);

    event LenderAdmitted(Rank indexed rank, address indexed lender);
    event TermsProposed(
        uint256 indexed termsId, address indexed lender, Rank rank, uint8 asset, uint40 due, euint64 interestBps
    );
    event TermsCancelled(uint256 indexed termsId);
    event CloseRequested(Rank indexed rank, address indexed lender, ebool empty);
    event PositionClosed(Rank indexed rank, address indexed lender);

    event PositionOffered(address indexed seller, address indexed buyer, euint64 price);
    event OfferCancelled(address indexed seller);

    event ExceptionRequested(uint32 indexed round, uint8 points, uint40 voteEnds, uint40 until, euint64 feeBps);
    event VoteCast(uint32 indexed round, address indexed lender);
    event VoteTallied(uint32 indexed round, ebool consent);
    event ExceptionResolved(uint32 indexed round, bool approved);
    event ExceptionActivated(uint32 indexed round, uint8 points, uint40 until);

    event CoverageChecked(ebool covered);
    event ShortfallReported(address indexed reporter, ebool short);
    event ShortfallAlarm(uint40 confirmFrom, uint40 confirmUntil);
    event ShortfallCleared();
    event OverdueReported(Rank indexed rank, address indexed lender, ebool unpaid);
    event OverdueAlarm(Rank indexed rank, address indexed lender, uint40 confirmFrom);
    event OverdueCleared(Rank indexed rank, address indexed lender);
    event VerdictRequested(ebool inDefault);

    event BidderInvited(address indexed by, address indexed bidder);
    event SaleRoundStarted(uint32 indexed round, uint256 minimumBidBps, uint40 endsAt);
    event BidsTallied(uint32 indexed round, euint64 proceeds);
    event SaleSettled(uint32 indexed round, uint64 proceeds, uint64[3] owed, uint64[3] paid, uint64 surplus);
    event PayoutCollected(Rank indexed rank, address indexed lender, euint64 amount);
    event BidSettled(uint32 indexed round, address indexed bidder, ebool won);
    event SurplusCollected(uint64 amount);
}

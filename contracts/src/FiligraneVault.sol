// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IVaultErrors} from "./interfaces/IVaultErrors.sol";
import {IVaultEvents} from "./interfaces/IVaultEvents.sol";
import {Consent} from "./lib/Consent.sol";
import {Defaults} from "./lib/Defaults.sol";
import {Loans} from "./lib/Loans.sol";
import {Resale} from "./lib/Resale.sol";
import {Risk} from "./lib/Risk.sol";
import {Sale} from "./lib/Sale.sol";
import {Setup} from "./lib/Setup.sol";
import {Treasury} from "./lib/Treasury.sol";
import {
    ASSETS,
    Asset,
    AssetConfig,
    Bid,
    Delays,
    ExceptionState,
    Offer,
    Operation,
    Position,
    Rank,
    ShortfallReport,
    State,
    Terms,
    VaultState
} from "./VaultTypes.sol";

/// @title Filigrane vault: one borrower, one encrypted pot of collateral, rival lenders who never see each other.
/// @notice Payout order at default: senior lenders, the reserve, junior (outside) lenders, then the borrower.
/// @dev This contract holds the state, the access rules and the views. The logic lives in linked libraries that run
///      on this storage. An encrypted refusal never reverts: read the operation it records.
contract FiligraneVault is ZamaBscConfig, ReentrancyGuardTransient, IVaultEvents, IVaultErrors {
    VaultState private _s;

    modifier onlyBorrower() {
        require(msg.sender == _s.borrower, NotBorrower());
        _;
    }

    modifier inState(State expected) {
        require(_s.state == expected, WrongState(_s.state));
        _;
    }

    constructor(address borrower_, IERC7984 cash_, AssetConfig[ASSETS] memory assets_, Delays memory delays_) {
        Setup.init(_s, borrower_, cash_, assets_, delays_);
    }

    // ================================================================ borrower

    function deposit(uint8 assetId, externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        onlyBorrower
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Treasury.deposit(_s, assetId, amount, proof);
    }

    function withdraw(uint8 assetId, externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        onlyBorrower
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Treasury.withdraw(_s, assetId, amount, proof);
    }

    function addCash(externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        onlyBorrower
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Treasury.addCash(_s, amount, proof);
    }

    function withdrawCash(externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        onlyBorrower
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Treasury.withdrawCash(_s, amount, proof);
    }

    /// @notice Lets an address hold a position. Only needed for the buyer of a resale: proposing terms does it too.
    function admitLender(Rank rank, address lender) external onlyBorrower inState(State.Open) {
        Loans.admit(_s, rank, lender);
    }

    /// @param assetId Asset financed by the loan. Only used for junior loans, pass 0 otherwise.
    /// @param due Public due date, at most one year ahead.
    /// @param interestBps Encrypted interest for the whole term, in basis points of the money received, at most 20%.
    function proposeTerms(
        Rank rank,
        address lender,
        uint8 assetId,
        uint40 due,
        externalEuint64 interestBps,
        bytes calldata proof
    ) external onlyBorrower inState(State.Open) returns (uint256 termsId) {
        return Loans.propose(_s, rank, lender, assetId, due, interestBps, proof);
    }

    function cancelTerms(uint256 termsId) external onlyBorrower {
        Loans.cancel(_s, termsId);
    }

    function repay(Rank rank, address lender, externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        onlyBorrower
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Loans.repay(_s, rank, lender, amount, proof);
    }

    function requestException(uint8 points, uint40 until, externalEuint64 feeBps, bytes calldata proof)
        external
        onlyBorrower
        inState(State.Open)
    {
        Consent.request(_s, points, until, feeBps, proof);
    }

    /// @notice After a sale, what remains once every rank is paid.
    function collectSurplus() external nonReentrant onlyBorrower inState(State.Settled) {
        Sale.collectSurplus(_s);
    }

    // ================================================================ lenders

    /// @notice Senior loan on terms proposed to the caller.
    function lend(uint256 termsId, externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Loans.lend(_s, termsId, amount, proof);
    }

    /// @notice Outside loan on terms proposed to the caller: junior claim, with 20% kept as the reserve.
    function register(uint256 termsId, externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Loans.register(_s, termsId, amount, proof);
    }

    function voteOnException(externalEuint64 minimumBps, bytes calldata proof) external inState(State.Open) {
        Consent.vote(_s, minimumBps, proof);
    }

    function offerPosition(address buyer, externalEuint64 price, bytes calldata proof) external inState(State.Open) {
        Resale.offer(_s, buyer, price, proof);
    }

    function cancelOffer() external {
        Resale.cancel(_s);
    }

    function buyPosition(address seller, externalEuint64 maxPrice, externalEuint64 minClaim, bytes calldata proof)
        external
        nonReentrant
        inState(State.Open)
        returns (uint256 operationId)
    {
        return Resale.buy(_s, seller, maxPrice, minClaim, proof);
    }

    function reportShortfall() external inState(State.Open) {
        Defaults.reportShortfall(_s);
    }

    function confirmShortfall() external inState(State.Open) {
        Defaults.confirmShortfall(_s);
    }

    function reportOverdue(Rank rank) external inState(State.Open) {
        Defaults.reportOverdue(_s, rank);
    }

    /// @notice Second proof of a missed due date. The borrower can also ask, to clear an alarm it has paid.
    function confirmOverdue(Rank rank, address lender) external inState(State.Open) {
        Defaults.confirmOverdue(_s, rank, lender);
    }

    function inviteBidder(address bidder) external inState(State.ForSale) {
        Sale.invite(_s, bidder);
    }

    function collect(Rank rank) external nonReentrant inState(State.Settled) {
        Sale.collect(_s, rank);
    }

    // ================================================================ bidders

    function bid(externalEuint64 amount, bytes calldata proof)
        external
        nonReentrant
        inState(State.ForSale)
        returns (uint256 operationId)
    {
        return Sale.bid(_s, amount, proof);
    }

    /// @notice Pays a bidder back, or gives the collateral to the winner. Anyone can call it.
    function settleBid(uint32 round, address bidder) external nonReentrant {
        Sale.settleBid(_s, round, bidder);
    }

    // ================================================================ cranks: anyone can call these

    function checkCoverage() external inState(State.Open) {
        Defaults.check(_s);
    }

    function releaseReserve(address lender) external nonReentrant inState(State.Open) returns (uint256 operationId) {
        return Loans.release(_s, lender);
    }

    /// @notice Lender or borrower only: publishes whether this position is empty.
    function requestClose(Rank rank, address lender) external inState(State.Open) {
        Loans.requestClose(_s, rank, lender);
    }

    function closePosition(Rank rank, address lender, bool empty, bytes calldata proof) external inState(State.Open) {
        Loans.close(_s, rank, lender, empty, proof);
    }

    function tallyVote() external inState(State.Open) {
        Consent.tally(_s);
    }

    function resolveVote(bool approved, bytes calldata proof) external inState(State.Open) {
        Consent.resolve(_s, approved, proof);
    }

    function creditFees() external inState(State.Open) {
        Consent.creditFees(_s);
    }

    function abandonVote() external inState(State.Open) {
        Consent.abandon(_s);
    }

    function proveShortfall(address reporter, bool short, bytes calldata proof) external inState(State.Open) {
        Defaults.proveShortfall(_s, reporter, short, proof);
    }

    function proveOverdue(Rank rank, address lender, bool unpaid, bytes calldata proof) external inState(State.Open) {
        Defaults.proveOverdue(_s, rank, lender, unpaid, proof);
    }

    function resolveVerdict(bool inDefault, bytes calldata proof) external inState(State.Confirming) {
        Defaults.resolve(_s, inDefault, proof);
    }

    function unfreeze() external inState(State.Confirming) {
        Defaults.unfreeze(_s);
    }

    function tallyBids() external inState(State.ForSale) {
        Sale.tally(_s);
    }

    /// @param owed Total owed by rank: senior, reserve, junior.
    function settleSale(uint64 proceeds, uint64[3] calldata owed, bytes calldata proof)
        external
        inState(State.Tallied)
    {
        Sale.settle(_s, proceeds, owed, proof);
    }

    function restartSale() external inState(State.Tallied) {
        Sale.restart(_s);
    }

    // ================================================================ views

    function borrower() external view returns (address) {
        return _s.borrower;
    }

    function cash() external view returns (IERC7984) {
        return _s.cash;
    }

    function state() external view returns (State) {
        return _s.state;
    }

    function delays() external view returns (Delays memory) {
        return _s.delays;
    }

    function asset(uint8 i) external view returns (Asset memory) {
        return _s.assets[i];
    }

    /// @return price Cash units per asset unit, times 1e9.
    /// @return fresh False if the feed has stopped.
    function priceOf(uint8 i) external view returns (uint128 price, bool fresh) {
        return Risk.read(_s.assets[i]);
    }

    /// @notice Threshold senior claims must meet: 100, or down to 90 during an exception.
    function coverageThreshold() external view returns (uint256) {
        return 100 - Risk.points(_s);
    }

    /// @notice Encrypted books. Only the borrower can decrypt them, plus invited bidders for `collateral`.
    function books()
        external
        view
        returns (
            euint64[ASSETS] memory collateral,
            euint64[ASSETS] memory outside,
            euint64[3] memory debt,
            euint64 cure
        )
    {
        return (_s.collateral, _s.outside, _s.debt, _s.cureCash);
    }

    /// @notice Last private coverage check. The borrower and the lenders admitted at that time can decrypt it.
    function coverage() external view returns (ebool) {
        return _s.coverage;
    }

    function lenders(Rank rank) external view returns (address[] memory) {
        return _s.lenders[rank];
    }

    function position(Rank rank, address lender) external view returns (Position memory) {
        return _s.positions[rank][lender];
    }

    function termsCount() external view returns (uint256) {
        return _s.terms.length;
    }

    function terms(uint256 termsId) external view returns (Terms memory) {
        return _s.terms[termsId];
    }

    function operationsCount() external view returns (uint256) {
        return _s.operations.length;
    }

    function operation(uint256 operationId) external view returns (Operation memory) {
        return _s.operations[operationId];
    }

    function offerOf(address seller) external view returns (Offer memory) {
        return _s.offers[seller];
    }

    function exception() external view returns (ExceptionState memory) {
        return _s.exception;
    }

    function hasVoted(uint32 round, address lender) external view returns (bool) {
        return _s.voted[round][lender];
    }

    function shortfallReport(address reporter) external view returns (ShortfallReport memory) {
        return _s.reports[reporter];
    }

    /// @return alarmAt Start of the grace period after a proven shortfall, 0 if none.
    /// @return verdict Public handle awaited in the Confirming state.
    /// @return frozenSince Start of the Confirming state.
    function alarm() external view returns (uint40 alarmAt, ebool verdict, uint40 frozenSince) {
        return (_s.alarmAt, _s.verdict, _s.confirmingSince);
    }

    /// @dev `proceeds`, then the three debts of `books`, are the handles to decrypt for `settleSale`.
    function sale()
        external
        view
        returns (
            uint32 round,
            uint40 endsAt,
            uint40 talliedAt,
            uint256 minimumBidBps,
            euint64 proceeds,
            uint64[3] memory owed,
            uint64[3] memory paid,
            uint64 surplus
        )
    {
        return (
            _s.saleRound, _s.saleEnds, _s.talliedAt, Sale.minimumBidBps(_s), _s.proceeds, _s.owed, _s.paid, _s.surplus
        );
    }

    /// @notice Is this bidder invited to the current round?
    function isInvited(address bidder) external view returns (bool) {
        return _s.saleRound > 0 && _s.invitedIn[bidder] == _s.saleRound;
    }

    /// @notice Bidders each lender can invite to each round.
    function invitesPerLender() external view returns (uint256) {
        return Sale.invitesPerLender(_s);
    }

    function bidders(uint32 round) external view returns (address[] memory) {
        return _s.bidders[round];
    }

    function bidOf(uint32 round, address bidder) external view returns (Bid memory) {
        return _s.bids[round][bidder];
    }

    function hasCollected(Rank rank, address lender) external view returns (bool) {
        return _s.collected[rank][lender];
    }
}

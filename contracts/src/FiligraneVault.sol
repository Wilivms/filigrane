// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint64, euint256, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IVaultErrors} from "./interfaces/IVaultErrors.sol";
import {IVaultEvents} from "./interfaces/IVaultEvents.sol";
import {Consent} from "./lib/Consent.sol";
import {Declarations} from "./lib/Declarations.sol";
import {Defaults} from "./lib/Defaults.sol";
import {Loans} from "./lib/Loans.sol";
import {Resale} from "./lib/Resale.sol";
import {Risk} from "./lib/Risk.sol";
import {Sale} from "./lib/Sale.sol";
import {Setup} from "./lib/Setup.sol";
import {Tenders} from "./lib/Tenders.sol";
import {Treasury} from "./lib/Treasury.sol";
import {
    ASSETS,
    Asset,
    AssetConfig,
    Bid,
    Declaration,
    Delays,
    ExceptionState,
    Offer,
    Operation,
    Position,
    Rank,
    Reader,
    State,
    Tender,
    TenderOffer,
    Terms,
    VaultState,
    WATCHES,
    Watch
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

    constructor(
        address borrower_,
        IERC7984 cash_,
        AssetConfig[ASSETS] memory assets_,
        Delays memory delays_,
        bool declaring
    ) {
        Setup.init(_s, borrower_, cash_, assets_, delays_, declaring);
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

    /// @notice Asks the admitted senior lenders for a sum, in secret. They answer until `closesAt`.
    /// @param due Public due date of every loan it makes.
    /// @param rateBps Encrypted highest interest for the whole term, in basis points, at most 20%.
    function openTender(
        uint40 due,
        uint40 closesAt,
        externalEuint64 amount,
        externalEuint64 rateBps,
        bytes calldata proof
    ) external onlyBorrower inState(State.Open) returns (uint32 round) {
        return Tenders.open(_s, due, closesAt, amount, rateBps, proof);
    }

    /// @notice Only before its closing time and its decision.
    function cancelTender() external onlyBorrower {
        Tenders.cancel(_s);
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

    /// @notice One offer in the tender in progress: an amount, locked now, a rate and the least amount accepted.
    /// @param round The tender that the caller has read: its due date is part of the price.
    /// @param moveDate Needed if the caller's position is open with an earlier due date. After the decision it has the
    ///        date of the tender, served or not, also for an older loan.
    function offerLoan(
        uint32 round,
        bool moveDate,
        externalEuint64 amount,
        externalEuint64 rateBps,
        externalEuint64 least,
        bytes calldata proof
    ) external nonReentrant inState(State.Open) returns (uint256 operationId) {
        return Tenders.offer(_s, round, moveDate, amount, rateBps, least, proof);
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

    /// @notice Declares, encrypted, what the caller lent to this borrower outside the vault, and the most total debt with
    ///         which it still lends. Replaces the last declaration.
    function declareDebt(externalEuint64 debt, externalEuint64 maximum, bytes calldata proof)
        external
        inState(State.Open)
    {
        Declarations.declare(_s, debt, maximum, proof);
    }

    /// @notice Its lender at any time, anyone once it has expired.
    function removeDeclaration(address lender) external inState(State.Open) {
        Declarations.remove(_s, lender);
    }

    /// @notice A senior lender asks for the public verdict. Needs an answer of `checkCoverage` one grace period old.
    function confirmShortfall() external inState(State.Open) {
        Defaults.confirmShortfall(_s);
    }

    /// @notice The caller asks for the public verdict on its own claim, a grace period after its due date.
    function confirmOverdue(Rank rank) external inState(State.Open) {
        Defaults.confirmOverdue(_s, rank);
    }

    /// @notice Any lender, and the borrower during a partial sale.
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

    /// @notice Keeps an encrypted answer: are senior claims covered? Meant to be called often, whatever the answer.
    function checkCoverage() external inState(State.Open) {
        Defaults.check(_s);
    }

    /// @notice Next step of the count of a tender, from its closing time, or once every first-rank lender has made an
    ///         offer, until one proof window after its closing time.
    function countTender() external nonReentrant inState(State.Open) {
        Tenders.count(_s);
    }

    /// @notice Gives back what a finished tender did not lend, to all its lenders at once.
    function refundTender(uint32 round) external nonReentrant {
        Tenders.refund(_s, round);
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

    /// @param inPart Is a partial sale enough? The proof covers both answers.
    function resolveVerdict(bool inDefault, bool inPart, bytes calldata proof) external inState(State.Confirming) {
        Defaults.resolve(_s, inDefault, inPart, proof);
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

    function settlePartialSale(bool sold, bytes calldata proof) external nonReentrant inState(State.Tallied) {
        Sale.settlePart(_s, sold, proof);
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

    /// @notice Encrypted books. Only the borrower can decrypt them, plus the bidders invited to a full sale for `collateral`.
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

    /// @notice Last private coverage check. The borrower and the senior lenders admitted at that time can decrypt it.
    function coverage() external view returns (ebool) {
        return _s.coverage;
    }

    /// @notice The last answer on coverage as it was published, and who can read it: the fund, then the first-rank lenders.
    /// @dev Reader `k` decrypts `mask` once. With `n = count - 1`, if `from <= n`, the answer is the bit number
    ///      `(n + 28 * seat) % 256` of `word ^ mask`: 1 if the senior claims were covered. `word` can be decrypted by anyone.
    function publishedAnswer()
        external
        view
        returns (uint40 count, uint40 at, ebool checked, euint256 word, address[] memory who, Reader[] memory readers)
    {
        address[] storage list = _s.lenders[Rank.Senior];
        who = new address[](list.length + 1);
        readers = new Reader[](list.length + 1);
        for (uint256 i; i < who.length; i++) {
            who[i] = i == 0 ? _s.borrower : list[i - 1];
            readers[i] = _s.answers.readers[who[i]];
        }
        return (_s.answers.count, _s.answers.at, _s.answers.checked, _s.answers.word, who, readers);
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

    /// @notice Number of the last tender.
    function tenderRound() external view returns (uint32) {
        return _s.tenderRound;
    }

    function tender(uint32 round) external view returns (Tender memory) {
        return _s.tenders[round];
    }

    function tenderOffer(uint32 round, address lender) external view returns (TenderOffer memory) {
        return _s.tenderOffers[round][lender];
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

    /// @notice Did the borrower accept declarations of outside debt?
    function acceptsDeclarations() external view returns (bool) {
        return _s.declaring;
    }

    function declarationOf(address lender) external view returns (Declaration memory) {
        return _s.declarations[lender];
    }

    /// @notice Answers kept by `checkCoverage`. The most recent one is at `last`.
    function watches() external view returns (Watch[WATCHES] memory list, uint8 last) {
        return (_s.watches, _s.lastWatch);
    }

    /// @notice Last time this lender asked for a verdict and was told no: on its late claim, or on a shortfall.
    function refusedAt(address lender, bool late) external view returns (uint40) {
        return _s.refusedAt[late][lender];
    }

    /// @notice Earliest date at which this lender can call `confirmOverdue`. 0 if it has no loan.
    function overdueFrom(Rank rank, address lender) external view returns (uint256) {
        return Defaults.overdueFrom(_s, rank, lender);
    }

    /// @notice The verdict awaited in the Confirming state: prove `inDefault` and `inPart` together.
    /// @dev `lender` asked for it. `rank` is the rank of its late claim, or Reserve for a shortfall.
    function verdict()
        external
        view
        returns (ebool inDefault, ebool inPart, uint40 frozenSince, address lender, Rank rank)
    {
        return (_s.verdict, _s.partly, _s.confirmingSince, _s.confirmingLender, _s.confirmingRank);
    }

    /// @return inPart Is the current or last sale a partial one?
    /// @return sold Public handle to prove for `settlePartialSale`.
    /// @return quantities What is for sale. Readable by the invited bidders and the borrower.
    function lot() external view returns (bool inPart, ebool sold, euint64[ASSETS] memory quantities) {
        return (_s.inPart, _s.sold, _s.lot);
    }

    /// @notice Did this round end with a partial sale? Its winner collects with `settleBid`.
    function soldInPart(uint32 round) external view returns (bool) {
        return _s.soldInPart[round];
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

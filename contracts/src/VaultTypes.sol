// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint8, euint16, euint64, euint256} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IPriceFeed} from "./interfaces/IPriceFeed.sol";

/// @dev Number of collateral assets in every vault.
uint256 constant ASSETS = 3;
/// @dev Asset id of an operation that moves cash.
uint8 constant NO_ASSET = type(uint8).max;
/// @dev Most lenders per rank, so that every loop stays under the HCU limits.
uint256 constant MAX_LENDERS = 8;
/// @dev Most bids in a sale round, so that the tally stays under the HCU limits. Each lender can invite an equal part.
uint256 constant MAX_BIDS = 16;
/// @dev Fewest senior lenders with a live loan for an exception to pass.
uint256 constant MIN_VOTERS = 4;
/// @dev Largest exception, in points of the coverage threshold.
uint256 constant MAX_POINTS = 10;
/// @dev Largest single loan, in cash units. Keeps `amount * interestBps` inside 64 bits.
uint64 constant MAX_LOAN = 1e14;
/// @dev Most loan attempts per vault. With MAX_LOAN, no sum of claims can reach 64 bits.
uint256 constant MAX_LOANS = 4096;
/// @dev Largest total interest of a loan, in basis points of the money lent.
uint64 constant MAX_INTEREST_BPS = 2000;
/// @dev One part in RESERVE_DIVISOR of each junior loan stays in the vault (20%).
uint64 constant RESERVE_DIVISOR = 5;
/// @dev Most collateral units of one asset. Keeps every addition inside 64 bits.
uint64 constant MAX_COLLATERAL = 1 << 62;
/// @dev Longest loan or exception.
uint256 constant MAX_TERM = 365 days;
/// @dev Answers of `checkCoverage` kept while a grace period runs. A new one is kept every third of that period, so one
///      of the four is always at least one grace period old, however often the check is called.
uint256 constant WATCHES = 4;
/// @dev Least time between two answers published under the masks of their readers, or a third of the grace period if that
///      is shorter. See `Masks`.
uint256 constant ANSWER_EVERY = 30 minutes;
/// @dev Rounds of a partial sale before the full sale.
uint8 constant PARTIAL_ROUNDS = 2;
/// @dev After a partial sale, each lender with an older due date delays the next ones by this part of the grace period.
uint256 constant TURNS = 4;
/// @dev Largest debt a lender can declare. Keeps the total of 16 declarations inside 64 bits.
uint64 constant MAX_DECLARED = 1e17;

/// @dev Longest time a tender takes offers: the money of the lenders waits meanwhile.
uint256 constant MAX_TENDER = 7 days;

/// @notice Payout order at default, first to last. The borrower gets what remains.
enum Rank {
    Senior,
    Reserve,
    Junior
}

/// @notice Life of a vault.
enum State {
    Open, // normal life
    Confirming, // a default proof is awaited, everything is frozen
    ForSale, // sealed bids are open
    Tallied, // the best bid is awaited from the KMS
    Settled // everyone can collect
}

enum VotePhase {
    None,
    Voting,
    Tallying,
    Crediting
}

/// @notice What an encrypted operation tried to do.
enum Kind {
    Deposit,
    Withdraw,
    Lend,
    Register,
    Repay,
    Release,
    AddCash,
    WithdrawCash,
    Buy,
    Bid,
    TenderOffer,
    TenderLoan
}

enum TenderPhase {
    None,
    Open, // takes offers, then counts them. After `closesAt` and one proof window, it is over all the same
    Decided,
    Ended // cancelled by the fund, without offers, or cut by a sale
}

/// @notice What the next `countTender` does.
enum CountStep {
    Rank, // who can take part, and in what order
    Serve, // the first places
    ServeRest,
    Price, // interest
    Decide
}

/// @notice Collateral settings, fixed when the vault is created.
/// @dev `tiers` are asset units, increasing. `ltv` is the percentage counted up to each tier, decreasing.
///      Units above the last tier count for nothing.
struct AssetConfig {
    IERC7984 token;
    IPriceFeed feed;
    uint32 maxAge; // seconds after which a price is stale
    uint64[3] tiers;
    uint8[3] ltv;
    uint64 floor; // assumed outside position of the borrower, in asset units
}

struct Asset {
    IERC7984 token;
    IPriceFeed feed;
    uint32 maxAge;
    uint64 floor;
    uint64[3] tiers;
    uint8[3] steps; // ltv[k] - ltv[k + 1]
    uint128 numerator; // price = answer * numerator / denominator
    uint128 denominator;
    uint128 lastPrice; // last valid price, used when the feed stops
    uint40 lastSeen; // date of the last fresh price
}

/// @notice Every delay of a vault, in seconds.
struct Delays {
    uint32 vote; // time to vote on an exception
    uint32 voteCooldown; // between two exception requests
    uint32 grace; // between a problem and the default
    uint32 alarmWindow; // after the grace period, time during which an old answer can still be used
    uint32 bidding; // length of a sale round
    uint32 proofWindow; // time to bring a KMS proof
    uint32 declaration; // life of a declaration of outside debt
}

struct Position {
    bool admitted;
    uint8 asset; // junior only: asset financed by the outside loan
    uint40 due; // 0 when no loan is open
    uint40 closeAsked; // last request to close it
    bool served; // paid by a partial sale: it no longer counts in the turns of the late lenders
    uint40 releasedAt; // junior only: last request to give its reserve back
    euint64 claim; // principal + interest still owed
    euint64 reserve; // junior only: share of the reserve
    euint64 outside; // junior only: outside position financed, in asset units
    ebool closeCheck; // public once requested: is the position empty?
}

/// @notice Loan terms written by the borrower. One proposal allows one attempt.
struct Terms {
    address lender;
    Rank rank;
    uint8 asset;
    uint40 due;
    bool used;
    euint64 interestBps; // readable by the borrower and this lender
}

struct Operation {
    Kind kind;
    uint8 asset; // collateral moved by a deposit or a withdrawal, else NO_ASSET: the amount is in cash
    address actor;
    address counterparty; // zero if none
    uint40 timestamp;
    euint64 amount; // what really moved
    euint8 outcome; // 1 done, 2 refused: coverage, 3 refused: amount unavailable
}

struct ExceptionState {
    VotePhase phase;
    uint8 points; // requested
    uint8 votesCast;
    uint8 creditsLeft;
    uint32 round;
    uint40 voteEnds;
    uint40 talliedAt;
    uint40 until; // requested end
    uint8 grantedPoints;
    uint40 grantedUntil;
    euint64 feeBps; // readable by the borrower and the senior lenders
    ebool consent;
}

/// @notice One answer of `checkCoverage`: short at that time, and at every check since. Nobody can decrypt it.
struct Watch {
    uint40 at;
    ebool short;
}

/// @notice A reader of the published answers. It can decrypt its two masks, and nobody else can.
struct Reader {
    uint8 seat; // its place in the published number, from 1. 0 for who is not a reader
    uint40 from; // number of the first answer under `mask`
    euint256 mask;
    euint256 next; // the one after, given in advance
}

/// @notice The last answer on coverage that was published under the masks of its readers.
struct Answers {
    uint40 count; // answers published until now
    uint40 at; // date of the last one
    uint16 taken; // one bit per seat
    ebool checked; // the private answer it repeats
    euint256 word; // public, and noise for who has no mask
    mapping(address => Reader) readers;
}

/// @notice What a lender says it lent to this borrower outside the vault.
struct Declaration {
    uint40 until; // 0 if none
    euint64 debt; // readable by its lender and by the borrower
    euint64 maximum; // most total debt this lender accepts, readable by nobody else
}

struct Offer {
    address buyer;
    euint64 price;
}

struct Bid {
    bool placed;
    bool settled;
    euint64 amount;
    ebool won;
}

/// @notice One blind tender of the fund.
struct Tender {
    TenderPhase phase;
    CountStep step;
    uint40 due; // of every loan it makes
    uint40 closesAt;
    bool complete; // every admitted lender has answered: the closing time comes a few seconds later
    euint16 rate; // highest rate, readable by the fund
    euint64 asked; // readable by the fund
    euint64 most; // the debt it would add if it were filled at its highest rate
    euint64 left; // not served yet: readable by nobody
    euint64 lent; // before the test of coverage: readable by nobody, like `owed`
    euint64 owed;
    address[] lenders; // in the order of their offers
}

/// @dev The lender can read `locked`, `rate` and `least`. Nobody can read the others.
struct TenderOffer {
    bool refunded;
    euint16 rate;
    euint64 locked; // the money of the offer, then what goes back
    euint64 least;
    euint64 wanted; // zero if the offer cannot take part
    euint8 place; // how many offers come before it
    euint64 part; // served if the total is covered
    euint64 claim; // with interest
}

struct VaultState {
    IERC7984 cash;
    address borrower;
    State state;
    uint40 confirmingSince;
    uint40 resumeAt; // after a partial sale, no late lender asks before this date, then the oldest due date goes first
    address confirmingLender; // the lender who asked for the verdict
    Rank confirmingRank; // of the late claim, if the cause is a missed due date
    uint32 loanCount;
    uint8 lastWatch;
    bool declaring; // did the borrower accept declarations of outside debt?
    Delays delays;
    Asset[ASSETS] assets;
    // Encrypted books
    euint64[ASSETS] collateral;
    euint64[ASSETS] outside; // declared outside position
    euint64[ASSETS] outsideWeight; // haircut value of the outside position, in asset units x 100
    euint64[ASSETS] weight; // haircut value of the vault collateral above it, in asset units x 100
    euint64 cureCash;
    euint64[3] debt; // by rank; debt[Reserve] is also the reserve cash held
    ebool coverage; // last private check
    ebool verdict; // public: is the vault in default?
    ebool partly; // public: is a partial sale enough?
    Watch[WATCHES] watches;
    Answers answers;
    euint64 declared; // total of the declarations
    // People
    mapping(Rank => address[]) lenders;
    mapping(Rank => mapping(address => Position)) positions;
    Terms[] terms;
    Operation[] operations;
    mapping(bool => mapping(address => uint40)) refusedAt; // last verdict refused to a lender: on its late claim, or on a shortfall
    mapping(address => Declaration) declarations;
    mapping(address => Offer) offers;
    // Exception
    ExceptionState exception;
    mapping(uint32 => mapping(address => bool)) voted;
    // Sale
    uint32 saleRound;
    uint8 discount; // failed rounds, lowers the minimum bid
    bool inPart; // only a part of the collateral is for sale
    uint40 saleEnds;
    uint40 talliedAt;
    bool surplusPaid;
    uint64 surplus;
    ebool eighth; // is 1/8 of the collateral enough?
    ebool quarter; // is 1/4 enough? If neither, the lot is a half
    euint64[ASSETS] lot; // what the current sale sells
    euint64 proceeds; // public in a full sale, the best bid of a partial one stays secret
    ebool sold; // public: did a partial sale succeed?
    uint64[3] owed;
    uint64[3] paid;
    mapping(address => uint32) invitedIn; // last round the bidder was invited to
    mapping(uint32 => mapping(address => uint8)) invitesUsed;
    mapping(uint32 => address[]) bidders;
    mapping(uint32 => mapping(address => Bid)) bids;
    mapping(uint32 => bool) soldInPart;
    mapping(uint32 => euint64[ASSETS]) soldLot; // for the winner of a partial sale
    mapping(Rank => mapping(address => bool)) collected;
    // Blind tender
    uint32 tenderRound;
    mapping(uint32 => Tender) tenders;
    mapping(uint32 => mapping(address => TenderOffer)) tenderOffers;
}

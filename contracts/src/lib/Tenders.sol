// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Declarations} from "./Declarations.sol";
import {Need, Risk, StalePolicy} from "./Risk.sol";
import {
    MAX_INTEREST_BPS,
    MAX_LENDERS,
    MAX_LOAN,
    MAX_LOANS,
    MAX_TENDER,
    MAX_TERM,
    CountStep,
    Kind,
    Position,
    Rank,
    Tender,
    TenderOffer,
    TenderPhase,
    VaultState,
    VotePhase
} from "../VaultTypes.sol";

/// @title Blind tender: the fund asks for a sum in secret, lenders answer in secret, the lowest rates are served first.
/// @dev Nobody reads why an offer was not served, the fund included. Told "not covered", a fund without headroom could
///      raise its limit rate tender after tender and find the lowest rate for free.
library Tenders {
    /// @dev Places served in one transaction. Up to this many offers, one transaction serves them all and a second one
    ///      does the interest and the decision.
    uint256 private constant PLACES = 4;
    /// @dev Seconds between the last possible offer and the count: about 11 blocks. A block of BSC is final after two others.
    ///      Zama's network reads rights before that: with the last offer and the count dropped together, the fund would know
    ///      the rates and could still cancel.
    uint256 private constant SETTLED = 5;

    // ---------------------------------------------------------------- opening and offers

    function open(
        VaultState storage s,
        uint40 due,
        uint40 closesAt,
        externalEuint64 amount,
        externalEuint64 rateBps,
        bytes calldata proof
    ) external returns (uint32 round) {
        require(!Book.tenderLive(s), IVaultErrors.TenderInProgress());
        require(s.exception.phase == VotePhase.None, IVaultErrors.ExceptionInProgress());
        require(closesAt > block.timestamp && closesAt <= block.timestamp + MAX_TENDER, IVaultErrors.InvalidDate());
        // The loans must start before they are due, even if the last step of the count comes at the last second.
        require(
            due > uint256(closesAt) + s.delays.proofWindow && due <= block.timestamp + MAX_TERM,
            IVaultErrors.InvalidDate()
        );
        round = ++s.tenderRound;
        Tender storage t = s.tenders[round];
        (t.phase, t.due, t.closesAt) = (TenderPhase.Open, due, closesAt);
        euint64 asked = FHE.min(FHE.fromExternal(amount, proof), uint64(MAX_LENDERS) * MAX_LOAN);
        euint64 rate = FHE.min(FHE.fromExternal(rateBps, proof), MAX_INTEREST_BPS);
        t.asked = Book.share(asked, s.borrower);
        t.rate = FHE.allow(FHE.allowThis(FHE.asEuint16(rate)), s.borrower);
        t.most = FHE.allowThis(FHE.add(asked, FHE.div(FHE.mul(asked, rate), 10_000)));
        emit IVaultEvents.TenderOpened(round, due, closesAt);
    }

    /// @notice One offer per lender. The money is locked, even if the rate is above the limit of the fund: its lender
    ///         must not learn that limit.
    /// @param least Encrypted least amount: served for less, the offer is not served at all. Without it, a fund could
    ///        ask for a tiny sum and read a rate almost for nothing.
    function offer(
        VaultState storage s,
        uint32 round,
        bool moveDate,
        externalEuint64 amount,
        externalEuint64 rateBps,
        externalEuint64 least,
        bytes calldata proof
    ) external returns (uint256) {
        TenderOffer storage o = _enter(s, round, moveDate);
        // One more than the maximum stays above any limit: a rate is never brought down to one its lender did not ask.
        euint64 rate = FHE.min(FHE.fromExternal(rateBps, proof), MAX_INTEREST_BPS + 1);
        o.rate = FHE.allow(FHE.allowThis(FHE.asEuint16(rate)), msg.sender);
        o.least = Book.share(FHE.fromExternal(least, proof), msg.sender);
        return _lock(s, o, FHE.fromExternal(amount, proof));
    }

    /// @param round Named by the lender: the fund could otherwise replace the tender by one with a much later due date.
    function _enter(VaultState storage s, uint32 round, bool moveDate) private returns (TenderOffer storage o) {
        require(round == s.tenderRound && Book.tenderLive(s), IVaultErrors.NoTender());
        Tender storage t = s.tenders[round];
        require(!Book.tenderCounting(s), IVaultErrors.TooLate());
        Position storage p = s.positions[Rank.Senior][msg.sender];
        require(p.admitted, IVaultErrors.NotLender());
        require(_dateFits(p.due, t.due, moveDate), IVaultErrors.DifferentTerms(p.due, p.asset));
        o = s.tenderOffers[round][msg.sender];
        require(!FHE.isInitialized(o.locked), IVaultErrors.AlreadyBid());
        require(s.loanCount < MAX_LOANS, IVaultErrors.TooManyLoans());
        s.loanCount++;
        t.lenders.push(msg.sender);
        // Everyone who could answer has answered: there is nothing left to wait for.
        if (t.lenders.length == s.lenders[Rank.Senior].length) {
            t.complete = true;
            t.closesAt = uint40(Math.min(t.closesAt, block.timestamp + SETTLED));
            emit IVaultEvents.TenderCounted(round, CountStep.Rank);
        }
    }

    function _lock(VaultState storage s, TenderOffer storage o, euint64 asked) private returns (uint256) {
        euint64 x = FHE.select(FHE.le(asked, MAX_LOAN), asked, FHE.asEuint64(0));
        euint64 moved = Book.pull(s.cash, msg.sender, address(this), x);
        o.locked = Book.share(moved, msg.sender);
        return Book.record(s, Kind.TenderOffer, msg.sender, address(0), moved, FHE.asEbool(true), FHE.eq(moved, asked));
    }

    /// @dev Only its lender can move the date of a position, and only to a later one. The contract cannot tell in public
    ///      if an old loan is still owed, so it asks for a clear yes.
    function _dateFits(uint40 current, uint40 next, bool moveDate) private pure returns (bool) {
        return current == 0 || current == next || (moveDate && current < next);
    }

    /// @notice The fund gives up before the closing time. Never after: if the blocks of a decision were dropped, it would
    ///         leave with the rates it has read.
    function cancel(VaultState storage s) external {
        require(Book.tenderLive(s), IVaultErrors.NoTender());
        require(block.timestamp < s.tenders[s.tenderRound].closesAt, IVaultErrors.TooLate());
        Book.endTender(s);
    }

    // ---------------------------------------------------------------- count

    /// @notice The next step of the count. Anyone can call it, from the closing time or the last possible offer, until one
    ///         proof window after the closing time.
    /// @dev The steps are cut so that each transaction stays under the HCU limits with eight offers.
    function count(VaultState storage s) external {
        require(Book.tenderCounting(s), IVaultErrors.NoTender());
        Tender storage t = s.tenders[s.tenderRound];
        uint256 n = t.lenders.length;
        if (n == 0) return Book.endTender(s);
        bool few = n <= PLACES;
        if (few && t.step == CountStep.Price) _prepare(s, t, n);
        if (t.step == CountStep.Decide) return _decide(s, t);
        do {
            _prepare(s, t, n);
        } while (few && t.step != CountStep.Price);
        emit IVaultEvents.TenderCounted(s.tenderRound, t.step);
    }

    function _prepare(VaultState storage s, Tender storage t, uint256 n) private {
        if (t.step == CountStep.Rank) {
            _check(s, t, n);
            _rank(s, t, n);
        } else if (t.step == CountStep.Serve) {
            _serve(s, t, 0, Math.min(PLACES, n));
        } else if (t.step == CountStep.ServeRest) {
            if (n > PLACES) _serve(s, t, PLACES, n);
        } else {
            _price(s, t, n);
        }
        t.step = CountStep(uint8(t.step) + 1);
    }

    function _offer(VaultState storage s, Tender storage t, uint256 i) private view returns (TenderOffer storage) {
        return s.tenderOffers[s.tenderRound][t.lenders[i]];
    }

    /// @dev Who takes part: a rate within the limit, and, for a lender with a live declaration, a debt under its
    ///      maximum even if the tender is filled at its limit rate. With the exact total instead, one lender with a low
    ///      maximum could cancel the tender of all the others.
    function _check(VaultState storage s, Tender storage t, uint256 n) private {
        euint64 total = Declarations.total(s, t.most);
        for (uint256 i; i < n; i++) {
            TenderOffer storage o = _offer(s, t, i);
            ebool ok = Declarations.under(s, t.lenders[i], FHE.le(o.rate, t.rate), total);
            o.wanted = FHE.allowThis(FHE.select(ok, o.locked, FHE.asEuint64(0)));
        }
    }

    /// @dev Lowest rate first. Between equal rates, the first offer goes first.
    function _rank(VaultState storage s, Tender storage t, uint256 n) private {
        euint8[] memory place = new euint8[](n);
        euint16[] memory rate = new euint16[](n);
        for (uint256 i; i < n; i++) {
            rate[i] = _offer(s, t, i).rate;
            place[i] = FHE.asEuint8(uint8(n - 1 - i)); // as if all the later offers were cheaper
        }
        for (uint256 i; i < n; i++) {
            for (uint256 j = i + 1; j < n; j++) {
                euint8 first = FHE.asEuint8(FHE.le(rate[i], rate[j]));
                place[i] = FHE.sub(place[i], first);
                place[j] = FHE.add(place[j], first);
            }
            _offer(s, t, i).place = FHE.allowThis(place[i]);
        }
        t.left = t.asked;
    }

    /// @dev One place after the other. An offer that would get less than its least amount gets nothing and takes nothing
    ///      from the next ones: otherwise one lender could void every tender for free, and friends of the fund could
    ///      measure a rate without borrowing.
    function _serve(VaultState storage s, Tender storage t, uint256 from, uint256 to) private {
        uint256 n = t.lenders.length;
        euint64 zero = FHE.asEuint64(0);
        euint64 left = t.left;
        euint64[] memory parts = new euint64[](n);
        for (uint256 i; i < n; i++) {
            parts[i] = from == 0 ? zero : _offer(s, t, i).part;
        }
        for (uint256 k = from; k < to; k++) {
            ebool[] memory here = new ebool[](n);
            euint64 part = _partAt(s, t, uint8(k), here, left);
            left = FHE.sub(left, part);
            for (uint256 i; i < n; i++) {
                parts[i] = FHE.select(here[i], part, parts[i]);
            }
        }
        for (uint256 i; i < n; i++) {
            _offer(s, t, i).part = FHE.allowThis(parts[i]);
        }
        t.left = FHE.allowThis(left);
    }

    /// @param here Filled with, for each offer, whether it has this place.
    function _partAt(VaultState storage s, Tender storage t, uint8 place, ebool[] memory here, euint64 left)
        private
        returns (euint64)
    {
        euint64 zero = FHE.asEuint64(0);
        (euint64 wanted, euint64 least) = (zero, zero);
        for (uint256 i; i < here.length; i++) {
            TenderOffer storage o = _offer(s, t, i);
            here[i] = FHE.eq(o.place, place);
            wanted = FHE.select(here[i], o.wanted, wanted);
            least = FHE.select(here[i], o.least, least);
        }
        euint64 part = FHE.min(wanted, left);
        return FHE.select(FHE.ge(part, least), part, zero);
    }

    /// @dev Each lender earns the rate it asked. The claims are added two by two: one after the other, eight of them
    ///      would pass the depth limit of a transaction.
    function _price(VaultState storage s, Tender storage t, uint256 n) private {
        euint64[] memory sums = new euint64[](n);
        for (uint256 i; i < n; i++) {
            TenderOffer storage o = _offer(s, t, i);
            sums[i] = FHE.add(o.part, FHE.div(FHE.mul(o.part, FHE.asEuint64(o.rate)), 10_000));
            o.claim = FHE.allowThis(sums[i]);
        }
        for (; n > 1; n = (n + 1) / 2) {
            for (uint256 i; i < n / 2; i++) {
                sums[i] = FHE.add(sums[2 * i], sums[2 * i + 1]);
            }
            if (n % 2 == 1) sums[n / 2] = sums[n - 1];
        }
        t.owed = FHE.allowThis(sums[0]);
        t.lent = FHE.allowThis(FHE.sub(t.asked, t.left));
    }

    // ---------------------------------------------------------------- decision

    /// @dev All or nothing: the claims, the total debt and the money move here, for every lender, or nothing does. Waits
    ///      for live prices: otherwise anyone could use a short silence of a feed to void a tender.
    ///      What must be covered is the whole sum at the limit rate, both known by the fund. Tested on what was really
    ///      served, the answer would tell who was served, and friends of the fund could measure a rate without borrowing.
    function _decide(VaultState storage s, Tender storage t) private {
        t.phase = TenderPhase.Decided;
        Need memory need = Risk.toCover(s);
        need.debt = FHE.add(need.debt, t.most);
        ebool covered = Risk.coversNow(s, StalePolicy.Revert, s.cureCash, need);
        euint64 zero = FHE.asEuint64(0);
        Book.setDebt(s, Rank.Senior, FHE.add(s.debt[uint256(Rank.Senior)], FHE.select(covered, t.owed, zero)));
        euint64 moved = Book.push(s.cash, s.borrower, FHE.select(covered, t.lent, zero));
        _record(s, s.borrower, address(0), moved);
        for (uint256 i; i < t.lenders.length; i++) {
            _lend(s, t, i, covered);
        }
        emit IVaultEvents.TenderEnded(s.tenderRound, true);
    }

    function _lend(VaultState storage s, Tender storage t, uint256 i, ebool covered) private {
        address lender = t.lenders[i];
        TenderOffer storage o = _offer(s, t, i);
        Position storage p = s.positions[Rank.Senior][lender];
        // The same for everyone: a date that only moved for the winners would name them.
        if (p.due != t.due) (p.due, p.served) = (t.due, false);
        euint64 zero = FHE.asEuint64(0);
        euint64 lent = FHE.select(covered, o.part, zero);
        Book.setClaim(s, p, lender, FHE.add(p.claim, FHE.select(covered, o.claim, zero)));
        o.locked = Book.share(FHE.sub(o.locked, lent), lender);
        _record(s, lender, s.borrower, lent);
    }

    /// @dev Two answers only: lent, or not lent.
    function _record(VaultState storage s, address actor, address counterparty, euint64 lent) private {
        Book.record(s, Kind.TenderLoan, actor, counterparty, lent, FHE.asEbool(true), FHE.gt(lent, 0));
    }

    // ---------------------------------------------------------------- refunds

    /// @notice Gives back what was not lent, to every lender in one transaction. If each one claimed its own, those who
    ///         were not served would come first.
    /// @dev A transfer that the token refuses stays to be done, and blocks nobody. Anyone can call this again.
    function refund(VaultState storage s, uint32 round) external {
        require(round != 0 && round <= s.tenderRound, IVaultErrors.NoTender());
        Tender storage t = s.tenders[round];
        require(round < s.tenderRound || !Book.tenderLive(s), IVaultErrors.TenderInProgress());
        uint256 done;
        for (uint256 i; i < t.lenders.length; i++) {
            address lender = t.lenders[i];
            TenderOffer storage o = s.tenderOffers[round][lender];
            if (o.refunded) continue;
            FHE.allowTransient(o.locked, address(s.cash));
            try s.cash.confidentialTransfer(lender, o.locked) returns (euint64) {
                o.refunded = true;
                done++;
            } catch {}
        }
        require(done > 0, IVaultErrors.NothingToCollect());
        emit IVaultEvents.TenderRefunded(round, done);
    }
}

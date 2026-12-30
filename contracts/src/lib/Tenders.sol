// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint16, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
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
    /// @dev Up to this many offers, one transaction prepares everything and a second one decides.
    uint256 private constant FEW = 4;
    /// @dev Rows of the ranking done first with more offers: 18 of the 28 pairs of eight offers.
    uint256 private constant FIRST_ROWS = 3;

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
        externalEuint64 amount,
        externalEuint64 rateBps,
        externalEuint64 least,
        bytes calldata proof
    ) external returns (uint256) {
        Tender storage t = s.tenders[s.tenderRound];
        require(Book.tenderLive(s), IVaultErrors.NoTender());
        require(block.timestamp < t.closesAt, IVaultErrors.TooLate());
        Position storage p = s.positions[Rank.Senior][msg.sender];
        require(p.admitted, IVaultErrors.NotLender());
        require(p.due <= t.due, IVaultErrors.DifferentTerms(p.due, p.asset));
        TenderOffer storage o = s.tenderOffers[s.tenderRound][msg.sender];
        require(!FHE.isInitialized(o.locked), IVaultErrors.AlreadyBid());
        require(s.loanCount < MAX_LOANS, IVaultErrors.TooManyLoans());
        s.loanCount++;
        t.lenders.push(msg.sender);

        euint64 asked = FHE.fromExternal(amount, proof);
        // One more than the maximum stays above any limit: a rate is never brought down to one its lender did not ask.
        euint64 rate = FHE.min(FHE.fromExternal(rateBps, proof), MAX_INTEREST_BPS + 1);
        o.rate = FHE.allow(FHE.allowThis(FHE.asEuint16(rate)), msg.sender);
        o.least = Book.share(FHE.fromExternal(least, proof), msg.sender);
        euint64 x = FHE.select(FHE.le(asked, MAX_LOAN), asked, FHE.asEuint64(0));
        euint64 moved = Book.pull(s.cash, msg.sender, address(this), x);
        o.locked = Book.share(moved, msg.sender);
        return Book.record(s, Kind.TenderOffer, msg.sender, address(0), moved, FHE.asEbool(true), FHE.eq(moved, asked));
    }

    /// @notice The fund gives up before the closing time. Nothing was counted, so it has learned nothing.
    function cancel(VaultState storage s) external {
        require(Book.tenderLive(s), IVaultErrors.NoTender());
        require(block.timestamp < s.tenders[s.tenderRound].closesAt, IVaultErrors.TooLate());
        Book.endTender(s);
    }

    // ---------------------------------------------------------------- count

    /// @notice The next step of the count. Anyone can call it, from the closing time and for one proof window.
    /// @dev The steps are cut so that each transaction stays under the HCU limits with eight offers.
    function count(VaultState storage s) external {
        require(Book.tenderCounting(s), IVaultErrors.NoTender());
        Tender storage t = s.tenders[s.tenderRound];
        uint256 n = t.lenders.length;
        if (n == 0) return Book.endTender(s);
        if (t.step == CountStep.Decide) return _decide(s, t);
        do {
            _prepare(s, t, n);
        } while (n <= FEW && t.step != CountStep.Decide);
        emit IVaultEvents.TenderCounted(s.tenderRound, t.step);
    }

    function _prepare(VaultState storage s, Tender storage t, uint256 n) private {
        if (t.step == CountStep.Check) _check(s, t, n);
        else if (t.step == CountStep.Rank) _rank(s, t, 0, FIRST_ROWS);
        else if (t.step == CountStep.RankRest) _rank(s, t, FIRST_ROWS, n);
        else if (t.step == CountStep.Share) _share(s, t, n);
        else _price(s, t, n);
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

    /// @dev `ahead`: the sum of the cheaper offers. Between equal rates, the first offer goes first.
    function _rank(VaultState storage s, Tender storage t, uint256 from, uint256 to) private {
        uint256 n = t.lenders.length;
        if (to > n) to = n;
        euint64 zero = FHE.asEuint64(0);
        euint64[] memory ahead = new euint64[](n);
        euint64[] memory wanted = new euint64[](n);
        euint16[] memory rate = new euint16[](n);
        for (uint256 i; i < n; i++) {
            TenderOffer storage o = _offer(s, t, i);
            (wanted[i], rate[i]) = (o.wanted, o.rate);
            ahead[i] = from == 0 ? zero : o.ahead;
        }
        for (uint256 i = from; i < to; i++) {
            for (uint256 j = i + 1; j < n; j++) {
                ebool first = FHE.le(rate[i], rate[j]);
                ahead[j] = FHE.add(ahead[j], FHE.select(first, wanted[i], zero));
                ahead[i] = FHE.add(ahead[i], FHE.select(first, zero, wanted[j]));
            }
        }
        for (uint256 i; i < n; i++) {
            _offer(s, t, i).ahead = FHE.allowThis(ahead[i]);
        }
    }

    function _share(VaultState storage s, Tender storage t, uint256 n) private {
        for (uint256 i; i < n; i++) {
            TenderOffer storage o = _offer(s, t, i);
            euint64 room = FHE.sub(t.asked, FHE.min(o.ahead, t.asked));
            euint64 part = FHE.min(o.wanted, room);
            o.part = FHE.allowThis(FHE.select(FHE.ge(part, o.least), part, FHE.asEuint64(0)));
        }
    }

    /// @dev Each lender earns the rate it asked.
    function _price(VaultState storage s, Tender storage t, uint256 n) private {
        euint64 lent = FHE.asEuint64(0);
        euint64 owed = lent;
        for (uint256 i; i < n; i++) {
            TenderOffer storage o = _offer(s, t, i);
            euint64 claim = FHE.add(o.part, FHE.div(FHE.mul(o.part, FHE.asEuint64(o.rate)), 10_000));
            o.claim = FHE.allowThis(claim);
            lent = FHE.add(lent, o.part);
            owed = FHE.add(owed, claim);
        }
        (t.lent, t.owed) = (FHE.allowThis(lent), FHE.allowThis(owed));
    }

    // ---------------------------------------------------------------- decision

    /// @dev All or nothing: the claims, the total debt and the money move here, for every lender, or nothing does. Waits
    ///      for live prices: otherwise anyone could use a short silence of a feed to void a tender.
    function _decide(VaultState storage s, Tender storage t) private {
        t.phase = TenderPhase.Decided;
        Need memory need = Risk.toCover(s);
        need.debt = FHE.add(need.debt, t.owed);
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

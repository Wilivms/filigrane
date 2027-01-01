// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Declarations} from "./Declarations.sol";
import {Masks} from "./Masks.sol";
import {Need, Risk, StalePolicy} from "./Risk.sol";
import {
    ASSETS,
    MAX_INTEREST_BPS,
    MAX_LENDERS,
    MAX_LOAN,
    MAX_LOANS,
    MAX_TERM,
    RESERVE_DIVISOR,
    Asset,
    Kind,
    Position,
    Rank,
    Terms,
    VaultState,
    VotePhase
} from "../VaultTypes.sol";

/// @title Lenders, loan terms, senior loans, outside loans and repayments.
library Loans {
    // ---------------------------------------------------------------- lenders and terms

    function admit(VaultState storage s, Rank rank, address lender) public {
        require(rank != Rank.Reserve, IVaultErrors.InvalidRank());
        require(lender != address(0) && lender != s.borrower && lender != address(this), IVaultErrors.InvalidAddress());
        // The list of voters is frozen during a vote.
        if (rank == Rank.Senior) require(s.exception.phase == VotePhase.None, IVaultErrors.ExceptionInProgress());
        Position storage p = s.positions[rank][lender];
        require(!p.admitted, IVaultErrors.AlreadyAdmitted());
        require(s.lenders[rank].length < MAX_LENDERS, IVaultErrors.TooManyLenders());
        p.admitted = true;
        s.lenders[rank].push(lender);
        if (!FHE.isInitialized(p.claim)) {
            Book.setClaim(s, p, lender, FHE.asEuint64(0));
            Book.setReserve(s, p, lender, FHE.asEuint64(0));
            p.outside = Book.zero();
        }
        if (rank == Rank.Senior) Masks.enter(s, lender);
        emit IVaultEvents.LenderAdmitted(rank, lender);
    }

    /// @notice The borrower writes the terms of one loan attempt. They can be cancelled but never edited, so a lender
    ///         always gets the terms it read.
    function propose(
        VaultState storage s,
        Rank rank,
        address lender,
        uint8 asset,
        uint40 due,
        externalEuint64 interestBps,
        bytes calldata proof
    ) external returns (uint256 termsId) {
        if (!s.positions[rank][lender].admitted) admit(s, rank, lender);
        require(asset < ASSETS, IVaultErrors.InvalidAsset());
        require(due > block.timestamp && due <= block.timestamp + MAX_TERM, IVaultErrors.InvalidDate());
        _requireSameTerms(s.positions[rank][lender], rank, asset, due);
        euint64 bps = Book.share(FHE.min(FHE.fromExternal(interestBps, proof), MAX_INTEREST_BPS), lender);
        FHE.allow(bps, s.borrower);
        termsId = s.terms.length;
        s.terms.push(Terms(lender, rank, asset, due, false, bps));
        emit IVaultEvents.TermsProposed(termsId, lender, rank, asset, due, bps);
    }

    function cancel(VaultState storage s, uint256 termsId) external {
        require(termsId < s.terms.length && !s.terms[termsId].used, IVaultErrors.TermsUnavailable());
        s.terms[termsId].used = true;
        emit IVaultEvents.TermsCancelled(termsId);
    }

    /// @dev A position has one due date (and one asset if junior). To change them, repay and close it first.
    function _requireSameTerms(Position storage p, Rank rank, uint8 asset, uint40 due) private view {
        bool same = p.due == 0 || (p.due == due && (rank == Rank.Senior || p.asset == asset));
        require(same, IVaultErrors.DifferentTerms(p.due, p.asset));
    }

    /// @dev Uses up the terms, whatever the encrypted outcome: a lender gets one attempt per proposal, so it cannot
    ///      measure the borrower's headroom by trying again and again.
    function _accept(VaultState storage s, uint256 termsId, Rank rank)
        private
        returns (Position storage p, euint64 interestBps, uint8 asset)
    {
        require(termsId < s.terms.length, IVaultErrors.TermsUnavailable());
        // An offer in a tender already uses the money and the date of its lender.
        require(!Book.tenderCounting(s) && !Book.offering(s, msg.sender), IVaultErrors.TenderInProgress());
        Terms storage t = s.terms[termsId];
        require(!t.used && t.lender == msg.sender && t.rank == rank, IVaultErrors.TermsUnavailable());
        require(block.timestamp < t.due, IVaultErrors.TooLate());
        require(s.loanCount < MAX_LOANS, IVaultErrors.TooManyLoans());
        p = s.positions[rank][msg.sender];
        require(p.admitted, IVaultErrors.NotLender());
        _requireSameTerms(p, rank, t.asset, t.due);
        t.used = true;
        s.loanCount++;
        p.due = t.due;
        p.asset = t.asset;
        return (p, t.interestBps, t.asset);
    }

    /// @dev Zero if the amount asked is above the limit of one loan.
    function _capped(euint64 asked) private returns (euint64) {
        return FHE.select(FHE.le(asked, MAX_LOAN), asked, FHE.asEuint64(0));
    }

    function _interest(euint64 amount, euint64 bps) private returns (euint64) {
        return FHE.div(FHE.mul(amount, bps), 10_000);
    }

    // ---------------------------------------------------------------- senior loan

    /// @notice Money goes from the lender to the borrower, and the claim is created, only if all senior claims stay
    ///         covered. The claim holds the interest of the whole term from the first day.
    function lend(VaultState storage s, uint256 termsId, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        require(s.exception.phase == VotePhase.None, IVaultErrors.ExceptionInProgress());
        (Position storage p, euint64 bps,) = _accept(s, termsId, Rank.Senior);
        return _lend(s, p, FHE.fromExternal(amount, proof), bps);
    }

    function _lend(VaultState storage s, Position storage p, euint64 asked, euint64 bps) private returns (uint256) {
        euint64 x = _capped(asked);
        euint64 interest = _interest(x, bps);
        ebool covered = _coversMore(s, FHE.add(x, interest));

        euint64 zero = FHE.asEuint64(0);
        euint64 moved = Book.pull(s.cash, msg.sender, s.borrower, FHE.select(covered, x, zero));
        ebool filled = FHE.eq(moved, asked);
        _addClaim(s, p, FHE.add(moved, FHE.select(FHE.and(covered, filled), interest, zero)), Rank.Senior);
        return Book.record(s, Kind.Lend, msg.sender, s.borrower, moved, covered, filled);
    }

    function _coversMore(VaultState storage s, euint64 newDebt) private returns (ebool) {
        Need memory need = Risk.toCover(s);
        need.debt = FHE.add(need.debt, newDebt);
        ebool covered = Risk.coversNow(s, StalePolicy.CountZero, s.cureCash, need);
        return Declarations.within(s, covered, newDebt);
    }

    /// @dev Adds the caller's new claim to its position and to the total of its rank.
    function _addClaim(VaultState storage s, Position storage p, euint64 claim, Rank rank) private {
        Book.setClaim(s, p, msg.sender, FHE.add(p.claim, claim));
        Book.setDebt(s, rank, FHE.add(s.debt[uint256(rank)], claim));
    }

    // ---------------------------------------------------------------- outside loan

    struct Registration {
        euint64 asked;
        euint64 amount;
        euint64 reserve;
        euint64 units;
        euint64 outside;
        euint64 outsideWeight;
        euint64 weight;
        ebool covered;
        euint64 moved;
        ebool filled;
    }

    /// @notice An outside lender lends through the vault. 80% goes to the borrower, 20% stays as the reserve, and the
    ///         asset bought with it counts as an outside position. All of it happens, or nothing does.
    function register(VaultState storage s, uint256 termsId, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        (Position storage p, euint64 bps, uint8 i) = _accept(s, termsId, Rank.Junior);
        delete s.offers[msg.sender]; // it was priced for a smaller position
        Registration memory r;
        r.asked = FHE.fromExternal(amount, proof);
        r.amount = _capped(r.asked);
        r.reserve = FHE.div(r.amount, RESERVE_DIVISOR);
        _checkRegistration(s, r, i);
        return _register(s, p, r, bps, i);
    }

    function _register(VaultState storage s, Position storage p, Registration memory r, euint64 bps, uint8 i)
        private
        returns (uint256)
    {
        euint64 zero = FHE.asEuint64(0);
        r.moved = Book.pull(s.cash, msg.sender, address(this), FHE.select(r.covered, r.amount, zero));
        r.filled = FHE.eq(r.moved, r.asked);
        ebool done = FHE.and(r.covered, r.filled);

        euint64 reserve = FHE.select(done, r.reserve, zero);
        euint64 net = FHE.sub(r.moved, reserve);
        euint64 interest = FHE.select(done, _interest(FHE.sub(r.amount, r.reserve), bps), zero);
        _addClaim(s, p, FHE.add(net, interest), Rank.Junior);
        _addReserve(s, p, reserve);
        _bookOutside(s, p, r, i, done);
        Book.push(s.cash, s.borrower, net);
        return Book.record(s, Kind.Register, msg.sender, s.borrower, r.moved, r.covered, r.filled);
    }

    function _addReserve(VaultState storage s, Position storage p, euint64 reserve) private {
        Book.setReserve(s, p, msg.sender, FHE.add(p.reserve, reserve));
        Book.setDebt(s, Rank.Reserve, FHE.add(s.debt[uint256(Rank.Reserve)], reserve));
    }

    function _bookOutside(VaultState storage s, Position storage p, Registration memory r, uint8 i, ebool done)
        private
    {
        p.outside = FHE.allowThis(FHE.add(p.outside, FHE.select(done, r.units, FHE.asEuint64(0))));
        Book.setOutside(
            s,
            i,
            FHE.select(done, r.outside, s.outside[i]),
            FHE.select(done, r.outsideWeight, s.outsideWeight[i]),
            FHE.select(done, r.weight, s.weight[i])
        );
    }

    function _checkRegistration(VaultState storage s, Registration memory r, uint8 i) private {
        uint128[ASSETS] memory price = Risk.prices(s, StalePolicy.CountZero);
        require(price[i] > 0, IVaultErrors.StalePrice(i));
        require(price[i] >= Risk.MIN_UNIT_PRICE, IVaultErrors.PriceTooLow(i));
        Asset storage a = s.assets[i];
        r.units = Risk.toUnits(r.amount, price[i], a.tiers[2]);
        r.outside = FHE.add(s.outside[i], r.units);
        (r.outsideWeight, r.weight) = Risk.weights(a, r.outside, s.collateral[i]);
        euint64[ASSETS] memory w = s.weight;
        w[i] = r.weight;
        r.covered = Risk.covers(s, w, price, s.cureCash, Risk.toCover(s), i);
        r.covered = Declarations.within(s, r.covered, r.amount); // a little more than the claim it creates
    }

    // ---------------------------------------------------------------- repayment

    /// @notice The borrower repays one lender. Any amount above the claim is cut down to the claim.
    /// @dev Goes through only if every senior claim that remains is covered afterwards, without the reserve. The
    ///      borrower therefore cannot empty the pot for a friendly lender, yet can always repay when nobody is harmed.
    function repay(VaultState storage s, Rank rank, address lender, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        Position storage p = s.positions[rank][lender];
        require(p.admitted, IVaultErrors.NotLender());
        euint64 x = FHE.min(FHE.fromExternal(amount, proof), p.claim);
        euint64 left = s.debt[uint256(Rank.Senior)];
        if (rank == Rank.Senior) left = FHE.sub(left, x);
        ebool covered = Risk.coversNow(s, StalePolicy.UseLast, s.cureCash, Risk.seniorOnly(left));
        euint64 moved = Book.pull(s.cash, s.borrower, lender, FHE.select(covered, x, FHE.asEuint64(0)));
        Book.setClaim(s, p, lender, FHE.sub(p.claim, moved));
        Book.setDebt(s, rank, FHE.sub(s.debt[uint256(rank)], moved));
        return Book.record(s, Kind.Repay, s.borrower, lender, moved, covered, FHE.eq(moved, x));
    }

    /// @notice Once an outside loan is repaid: its outside position stops counting, and its reserve goes back to the
    ///         lender if senior claims are covered without it. Anyone can call it, a stranger once per `proofWindow`: each call
    ///         is an operation in the name of the lender.
    /// @dev The outcome only says if something came back. Otherwise the lender, or a seat that never lent, could compare
    ///      this coverage test, without the reserve, with `checkCoverage`, and deduce the senior total from its own reserve.
    function release(VaultState storage s, address lender) external returns (uint256) {
        Position storage p = s.positions[Rank.Junior][lender];
        require(p.admitted, IVaultErrors.NotLender());
        uint256 from = uint256(p.releasedAt) + s.delays.proofWindow;
        require(
            msg.sender == lender || msg.sender == s.borrower || block.timestamp >= from, IVaultErrors.TooEarly(from)
        );
        p.releasedAt = uint40(block.timestamp);
        ebool repaid = FHE.eq(p.claim, 0);
        ebool covered =
            Risk.coversNow(s, StalePolicy.CountZero, s.cureCash, Risk.seniorOnly(s.debt[uint256(Rank.Senior)]));
        euint64 zero = FHE.asEuint64(0);

        euint64 moved = Book.push(s.cash, lender, FHE.select(FHE.and(repaid, covered), p.reserve, zero));
        Book.setReserve(s, p, lender, FHE.sub(p.reserve, moved));
        Book.setDebt(s, Rank.Reserve, FHE.sub(s.debt[uint256(Rank.Reserve)], moved));

        _clearOutside(s, p, repaid);
        return Book.record(s, Kind.Release, lender, s.borrower, moved, FHE.asEbool(true), FHE.gt(moved, 0));
    }

    function _clearOutside(VaultState storage s, Position storage p, ebool repaid) private {
        uint8 i = p.asset;
        euint64 cleared = FHE.select(repaid, p.outside, FHE.asEuint64(0));
        p.outside = FHE.allowThis(FHE.sub(p.outside, cleared));
        euint64 outside = FHE.sub(s.outside[i], cleared);
        (euint64 outsideWeight, euint64 weight) = Risk.weights(s.assets[i], outside, s.collateral[i]);
        Book.setOutside(s, i, outside, outsideWeight, weight);
    }

    // ---------------------------------------------------------------- closing an empty position

    /// @notice Publishes one bit: is this position empty? Only its lender or the borrower can ask.
    /// @dev The position cannot be bought or sold while the proof is awaited, else two friends could void each check by
    ///      a purchase of nothing. The same time passes before the next request, whatever happens to the claim, so nobody can stop
    ///      a resale for ever.
    function requestClose(VaultState storage s, Rank rank, address lender) external {
        Position storage p = s.positions[rank][lender];
        require(p.admitted, IVaultErrors.NotLender());
        require(msg.sender == lender || msg.sender == s.borrower, IVaultErrors.NotAllowed());
        uint256 from = uint256(p.closeAsked) + 2 * uint256(s.delays.proofWindow);
        require(block.timestamp >= from, IVaultErrors.TooEarly(from));
        p.closeAsked = uint40(block.timestamp);
        euint64 left = p.claim;
        if (rank == Rank.Junior) left = FHE.add(FHE.add(left, p.reserve), p.outside);
        p.closeCheck = FHE.makePubliclyDecryptable(FHE.eq(left, 0));
        emit IVaultEvents.CloseRequested(rank, lender, p.closeCheck);
    }

    /// @notice Removes a proven empty position, which frees its seat. Any change to the position voids the check.
    function close(VaultState storage s, Rank rank, address lender, bool empty, bytes calldata proof) external {
        if (rank == Rank.Senior) {
            require(s.exception.phase == VotePhase.None, IVaultErrors.ExceptionInProgress());
            require(!Book.offering(s, lender), IVaultErrors.TenderInProgress());
        }
        Position storage p = s.positions[rank][lender];
        Book.verify(ebool.unwrap(p.closeCheck), empty, proof);
        require(empty, IVaultErrors.NotEmpty());
        p.closeCheck = ebool.wrap(0);
        (p.closeAsked, p.served) = (0, false);
        p.admitted = false;
        p.due = 0;
        if (rank == Rank.Junior) delete s.offers[lender];
        address[] storage list = s.lenders[rank];
        for (uint256 i; i < list.length; i++) {
            if (list[i] == lender) {
                list[i] = list[list.length - 1];
                list.pop();
                break;
            }
        }
        if (rank == Rank.Senior) Masks.leave(s, lender);
        Declarations.leave(s, lender);
        emit IVaultEvents.PositionClosed(rank, lender);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Lots} from "./Lots.sol";
import {Risk, StalePolicy} from "./Risk.sol";
import {ASSETS, MAX_BIDS, PARTIAL_ROUNDS, Bid, Kind, Position, Rank, State, VaultState} from "../VaultTypes.sol";

/// @title Sealed-bid sale: of a part of the collateral to pay one late lender, or of all of it, with a payout by rank.
library Sale {
    // ---------------------------------------------------------------- rounds

    function open(VaultState storage s, bool inPart) internal {
        if (Book.tenderLive(s)) Book.endTender(s); // refunds can start
        s.inPart = inPart;
        s.discount = 0;
        if (inPart) Lots.carve(s);
        else s.lot = s.collateral;
        _startRound(s);
    }

    function _startRound(VaultState storage s) private {
        s.saleRound++;
        s.saleEnds = uint40(block.timestamp + s.delays.bidding);
        Book.setState(s, State.ForSale);
        emit IVaultEvents.SaleRoundStarted(s.saleRound, minimumBidBps(s), s.saleEnds, s.inPart);
    }

    function _nextRound(VaultState storage s) private {
        if (s.inPart && s.discount + 1 >= PARTIAL_ROUNDS) return open(s, false);
        if (s.discount < 3 || (s.discount < 16 && _anyFeedStopped(s))) s.discount++;
        _startRound(s);
    }

    /// @notice Lowest accepted bid, in basis points of the market value: 80, 60, 40, then 20%.
    /// @dev With live prices it stays at 20%. If a feed has stopped, its price may be far too high, so the minimum
    ///      keeps halving after each round that ends that way: a dead feed cannot block the sale forever.
    function minimumBidBps(VaultState storage s) public view returns (uint256) {
        uint256 d = s.discount;
        if (d <= 3) return 8000 - 2000 * d;
        return _anyFeedStopped(s) ? 2000 >> (d - 3) : 2000;
    }

    function _anyFeedStopped(VaultState storage s) private view returns (bool) {
        for (uint256 i; i < ASSETS; i++) {
            (, bool fresh) = Risk.read(s.assets[i]);
            if (!fresh) return true;
        }
        return false;
    }

    // ---------------------------------------------------------------- bids

    /// @notice Any lender invites bidders to the current round. They can then read the collateral.
    /// @dev In a partial sale the borrower can invite too: a bid pays the late claim in full, so nobody loses, and a late
    ///      lender cannot provoke the full sale by inviting nobody. Both ranks can invite: the junior lenders lose first if the sale has no honest bidder. The seats are shared
    ///      equally and come back at each round, so friends of the borrower can neither fill them nor waste them.
    function invite(VaultState storage s, address bidder) external {
        bool allowed =
            s.positions[Rank.Senior][msg.sender].admitted || s.positions[Rank.Junior][msg.sender].admitted
            || (s.inPart && msg.sender == s.borrower);
        require(allowed, IVaultErrors.NotLender());
        require(bidder != address(0) && bidder != address(this), IVaultErrors.InvalidAddress());
        uint32 round = s.saleRound;
        require(s.invitedIn[bidder] != round, IVaultErrors.AlreadyInvited());
        require(s.invitesUsed[round][msg.sender] < invitesPerLender(s), IVaultErrors.NoInviteLeft());
        s.invitesUsed[round][msg.sender]++;
        s.invitedIn[bidder] = round;
        for (uint256 i; i < ASSETS; i++) {
            FHE.allow(s.lot[i], bidder);
        }
        emit IVaultEvents.BidderInvited(msg.sender, bidder);
    }

    /// @dev Between 1, with 8 lenders in each rank, and MAX_BIDS. The lists cannot change during a sale.
    function invitesPerLender(VaultState storage s) public view returns (uint256) {
        uint256 count = s.lenders[Rank.Senior].length + s.lenders[Rank.Junior].length;
        if (count == 0) return 0;
        // The borrower has a part too in a partial sale: at most one bid more than MAX_BIDS.
        return s.inPart ? Math.max(MAX_BIDS / (count + 1), 1) : MAX_BIDS / count;
    }

    /// @notice One sealed bid per round, for the whole lot. The cash is taken now; a bid below the minimum takes
    ///         nothing, and only its bidder knows.
    function bid(VaultState storage s, externalEuint64 amount, bytes calldata proof) external returns (uint256) {
        require(s.invitedIn[msg.sender] == s.saleRound, IVaultErrors.NotInvited());
        require(block.timestamp < s.saleEnds, IVaultErrors.TooLate());
        Bid storage b = s.bids[s.saleRound][msg.sender];
        require(!b.placed, IVaultErrors.AlreadyBid());
        b.placed = true;
        s.bidders[s.saleRound].push(msg.sender);

        euint64 x = FHE.fromExternal(amount, proof);
        ebool enough = _aboveMinimum(s, x);
        euint64 moved = Book.pull(s.cash, msg.sender, address(this), FHE.select(enough, x, FHE.asEuint64(0)));
        b.amount = Book.share(moved, msg.sender);
        return Book.record(s, Kind.Bid, msg.sender, address(0), moved, enough, FHE.eq(moved, x));
    }

    function _aboveMinimum(VaultState storage s, euint64 x) private returns (ebool) {
        uint128[ASSETS] memory price = Risk.prices(s, StalePolicy.UseLast);
        euint128 market = FHE.mul(FHE.asEuint128(s.lot[0]), price[0]);
        for (uint256 i = 1; i < ASSETS; i++) {
            market = FHE.add(market, FHE.mul(FHE.asEuint128(s.lot[i]), price[i]));
        }
        euint128 offered = FHE.mul(FHE.asEuint128(x), uint128(Risk.PRICE_UNIT * 10_000));
        return FHE.ge(offered, FHE.mul(market, uint128(minimumBidBps(s))));
    }

    function _late(VaultState storage s) private view returns (Position storage) {
        return s.positions[s.confirmingRank][s.confirmingLender];
    }

    /// @notice Ends the round and finds the best bid. A full sale publishes the proceeds and the total owed to each rank,
    ///         a partial one only whether it succeeded.
    function tally(VaultState storage s) external {
        require(block.timestamp >= s.saleEnds, IVaultErrors.TooEarly(s.saleEnds));
        address[] storage list = s.bidders[s.saleRound];
        if (list.length == 0) {
            _nextRound(s);
            return;
        }
        mapping(address => Bid) storage bids = s.bids[s.saleRound];
        euint64 best = _highest(bids, list);
        ebool taken = FHE.asEbool(false);
        for (uint256 i; i < list.length; i++) {
            Bid storage b = bids[list[i]];
            ebool won = FHE.and(FHE.eq(b.amount, best), FHE.not(taken)); // first of equal bids
            taken = FHE.or(taken, won);
            b.won = FHE.allow(FHE.allowThis(won), list[i]);
        }
        s.talliedAt = uint40(block.timestamp);
        Book.setState(s, State.Tallied);
        if (s.inPart) {
            s.proceeds = FHE.allowThis(best);
            // All or nothing: the late claim is paid in full, or nothing is sold. A bidder is not told that its bid is
            // under the claim: with a few free bids, it would measure it.
            ebool pays = FHE.and(FHE.gt(best, 0), FHE.ge(best, _late(s).claim));
            s.sold = FHE.makePubliclyDecryptable(FHE.and(pays, Lots.covered(s, _late(s), best)));
            emit IVaultEvents.PartialSaleTallied(s.saleRound, s.sold);
            return;
        }
        euint64 total = FHE.add(best, FHE.add(s.debt[uint256(Rank.Reserve)], s.cureCash));
        s.proceeds = FHE.allowThis(FHE.select(FHE.gt(best, 0), total, FHE.asEuint64(0)));
        FHE.makePubliclyDecryptable(s.proceeds);
        for (uint256 r; r < 3; r++) {
            FHE.makePubliclyDecryptable(s.debt[r]);
        }
        emit IVaultEvents.BidsTallied(s.saleRound, s.proceeds);
    }

    /// @dev Two by two, as in a tournament: with 17 bids the chain of operations is 5 long instead of 16.
    function _highest(mapping(address => Bid) storage bids, address[] storage list) private returns (euint64) {
        uint256 count = list.length;
        euint64[] memory x = new euint64[](count);
        for (uint256 i; i < count; i++) {
            x[i] = bids[list[i]].amount;
        }
        for (; count > 1; count = (count + 1) / 2) {
            for (uint256 i; i < count / 2; i++) {
                x[i] = FHE.max(x[2 * i], x[2 * i + 1]);
            }
            if (count % 2 == 1) x[count / 2] = x[count - 1];
        }
        return x[0];
    }

    /// @notice Starts a new round if the proof never came. Every bid becomes refundable. A full sale keeps its minimum. A
    ///         partial one counts a failed round: if its late lender could not receive cash, it would never end.
    function restart(VaultState storage s) external {
        uint256 from = uint256(s.talliedAt) + s.delays.proofWindow;
        require(block.timestamp > from, IVaultErrors.TooEarly(from + 1));
        if (s.inPart) _nextRound(s);
        else _startRound(s);
    }

    // ---------------------------------------------------------------- payout

    /// @notice Brings the KMS proof of a partial sale. The late lender is paid in full and the vault goes back to normal.
    /// @dev What the best bid leaves stays in the vault as cash of the borrower. It counts as coverage, and leaves like
    ///      any withdrawal, only if the others stay covered.
    function settlePart(VaultState storage s, bool sold, bytes calldata proof) external {
        require(s.inPart, IVaultErrors.NothingToProve());
        Book.verify(ebool.unwrap(s.sold), sold, proof);
        if (!sold) {
            _nextRound(s);
            return;
        }
        s.soldInPart[s.saleRound] = true;
        s.soldLot[s.saleRound] = s.lot;
        Position storage p = _late(s);
        euint64 paid = Book.push(s.cash, s.confirmingLender, p.claim);
        Book.setDebt(s, s.confirmingRank, FHE.sub(s.debt[uint256(s.confirmingRank)], paid));
        Book.setClaim(s, p, s.confirmingLender, FHE.sub(p.claim, paid));
        s.cureCash = Book.share(FHE.add(s.cureCash, FHE.sub(s.proceeds, paid)), s.borrower);
        for (uint256 i; i < ASSETS; i++) {
            euint64 held = FHE.sub(s.collateral[i], s.lot[i]);
            Book.setCollateral(s, i, held, Risk.vaultWeight(s, i, held));
        }
        p.served = true;
        delete s.watches; // the vault has just been found covered
        // The borrower could not repay anyone while the vault was frozen, so it gets that time back.
        s.resumeAt = uint40(block.timestamp + Math.min(block.timestamp - s.confirmingSince, s.delays.grace));
        Book.setState(s, State.Open);
        emit IVaultEvents.PartialSaleSettled(s.saleRound, s.confirmingLender);
    }

    /// @notice Brings the KMS proof and shares the cash: senior, reserve, junior, then the borrower.
    /// @param owed Total owed by rank, in payout order.
    function settle(VaultState storage s, uint64 proceeds, uint64[3] calldata owed, bytes calldata proof) external {
        require(!s.inPart, IVaultErrors.NothingToProve());
        bytes32[] memory handles = new bytes32[](4);
        handles[0] = euint64.unwrap(s.proceeds);
        for (uint256 r; r < 3; r++) {
            handles[r + 1] = euint64.unwrap(s.debt[r]);
        }
        FHE.checkSignatures(handles, abi.encode(proceeds, owed[0], owed[1], owed[2]), proof);
        if (proceeds == 0) {
            _nextRound(s);
            return;
        }
        uint64 left = proceeds;
        for (uint256 r; r < 3; r++) {
            uint64 share = left < owed[r] ? left : owed[r];
            s.paid[r] = share;
            left -= share;
        }
        s.owed = owed;
        s.surplus = left;
        Book.setState(s, State.Settled);
        emit IVaultEvents.SaleSettled(s.saleRound, proceeds, owed, s.paid, left);
    }

    /// @notice A lender collects its part of a rank, in proportion to its claim.
    function collect(VaultState storage s, Rank rank) external {
        uint256 r = uint256(rank);
        address lender = msg.sender;
        require(s.positions[rank == Rank.Senior ? Rank.Senior : Rank.Junior][lender].admitted, IVaultErrors.NotLender());
        require(!s.collected[rank][lender] && s.paid[r] > 0, IVaultErrors.NothingToCollect());
        s.collected[rank][lender] = true;
        euint64 claim =
            rank == Rank.Reserve ? s.positions[Rank.Junior][lender].reserve : s.positions[rank][lender].claim;
        euint64 moved = Book.push(s.cash, lender, FHE.mulDiv(claim, s.paid[r], s.owed[r]));
        emit IVaultEvents.PayoutCollected(rank, lender, moved);
    }

    /// @notice Gives a bidder its refund, or the collateral if it won. Bids of a cancelled round are refunded.
    function settleBid(VaultState storage s, uint32 round, address bidder) external {
        bool part = s.soldInPart[round];
        bool last = round == s.saleRound && !part;
        require(!last || s.state == State.Settled, IVaultErrors.WrongState(s.state));
        Bid storage b = s.bids[round][bidder];
        require(b.placed && !b.settled, IVaultErrors.NothingToCollect());
        b.settled = true;
        if (!last && !part) {
            Book.push(s.cash, bidder, b.amount);
            emit IVaultEvents.BidSettled(round, bidder, ebool.wrap(0));
            return;
        }
        euint64[ASSETS] storage lot = part ? s.soldLot[round] : s.lot;
        euint64 zero = FHE.asEuint64(0);
        Book.push(s.cash, bidder, FHE.select(b.won, zero, b.amount));
        for (uint256 i; i < ASSETS; i++) {
            Book.push(s.assets[i].token, bidder, FHE.select(b.won, lot[i], zero));
        }
        emit IVaultEvents.BidSettled(round, bidder, b.won);
    }

    /// @notice The borrower collects what remains after every rank. Pulled, so it can never block the lenders.
    function collectSurplus(VaultState storage s) external {
        require(!s.surplusPaid && s.surplus > 0, IVaultErrors.NothingToCollect());
        s.surplusPaid = true;
        Book.push(s.cash, s.borrower, FHE.asEuint64(s.surplus));
        emit IVaultEvents.SurplusCollected(s.surplus);
    }
}

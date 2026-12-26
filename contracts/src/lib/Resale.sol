// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {Kind, Offer, Position, Rank, VaultState} from "../VaultTypes.sol";

/// @title Resale of a junior position: the claim, its reserve and its outside position against cash, or nothing.
library Resale {
    function offer(VaultState storage s, address buyer, externalEuint64 price, bytes calldata proof) external {
        Position storage p = s.positions[Rank.Junior][msg.sender];
        require(p.admitted && s.positions[Rank.Junior][buyer].admitted, IVaultErrors.NotLender());
        require(buyer != msg.sender, IVaultErrors.InvalidAddress());
        FHE.allow(p.claim, buyer);
        FHE.allow(p.reserve, buyer);
        euint64 x = Book.share(FHE.fromExternal(price, proof), msg.sender);
        FHE.allow(x, buyer);
        s.offers[msg.sender] = Offer(buyer, x);
        emit IVaultEvents.PositionOffered(msg.sender, buyer, x);
    }

    function cancel(VaultState storage s) external {
        require(s.offers[msg.sender].buyer != address(0), IVaultErrors.NoOffer());
        delete s.offers[msg.sender];
        emit IVaultEvents.OfferCancelled(msg.sender);
    }

    /// @param maxPrice Encrypted most the buyer will pay: protects it if the seller raises the price.
    /// @param minClaim Encrypted least claim plus reserve: protects it if the loan is repaid just before.
    function buy(
        VaultState storage s,
        address seller,
        externalEuint64 maxPrice,
        externalEuint64 minClaim,
        bytes calldata proof
    ) external returns (uint256) {
        Offer memory o = s.offers[seller];
        require(o.buyer == msg.sender, IVaultErrors.NoOffer());
        delete s.offers[seller];
        (Position storage from, Position storage to) = _match(s, seller);
        ebool fair = FHE.and(
            FHE.le(o.price, FHE.fromExternal(maxPrice, proof)),
            FHE.ge(FHE.add(from.claim, from.reserve), FHE.fromExternal(minClaim, proof))
        );
        return _swap(s, from, to, seller, o.price, fair);
    }

    /// @dev The buyer takes over the due date and the asset, so it must have none, or the same ones.
    function _match(VaultState storage s, address seller) private returns (Position storage from, Position storage to) {
        from = s.positions[Rank.Junior][seller];
        to = s.positions[Rank.Junior][msg.sender];
        require(from.admitted && to.admitted, IVaultErrors.NotLender());
        bool same = to.due == 0 || (to.due == from.due && to.asset == from.asset);
        require(same, IVaultErrors.DifferentTerms(to.due, to.asset));
        _notClosing(s, from);
        _notClosing(s, to);
        // The grace period runs from the due date, which follows the claim: a resale neither skips it nor restarts it.
        to.served = from.served && (to.due == 0 || to.served);
        (to.due, to.asset) = (from.due, from.asset);
        // The buyer's own offer was priced for a smaller position.
        delete s.offers[msg.sender];
    }

    function _notClosing(VaultState storage s, Position storage p) private view {
        uint256 until = uint256(p.closeAsked) + s.delays.proofWindow;
        require(!FHE.isInitialized(p.closeCheck) || block.timestamp > until, IVaultErrors.TooEarly(until + 1));
    }

    function _swap(
        VaultState storage s,
        Position storage from,
        Position storage to,
        address seller,
        euint64 price,
        ebool fair
    ) private returns (uint256) {
        euint64 moved = Book.pull(s.cash, msg.sender, seller, FHE.select(fair, price, FHE.asEuint64(0)));
        ebool filled = FHE.eq(moved, price);
        _transfer(s, from, to, seller, FHE.and(fair, filled));
        // For this kind, "refused: coverage" means the buyer's own limits were not met.
        return Book.record(s, Kind.Buy, msg.sender, seller, moved, fair, filled);
    }

    /// @dev The reserve and the outside position follow the claim.
    function _transfer(VaultState storage s, Position storage from, Position storage to, address seller, ebool done)
        private
    {
        euint64 zero = FHE.asEuint64(0);
        euint64 part = FHE.select(done, from.claim, zero);
        Book.setClaim(s, from, seller, FHE.sub(from.claim, part));
        Book.setClaim(s, to, msg.sender, FHE.add(to.claim, part));
        part = FHE.select(done, from.reserve, zero);
        Book.setReserve(s, from, seller, FHE.sub(from.reserve, part));
        Book.setReserve(s, to, msg.sender, FHE.add(to.reserve, part));
        part = FHE.select(done, from.outside, zero);
        from.outside = FHE.allowThis(FHE.sub(from.outside, part));
        to.outside = FHE.allowThis(FHE.add(to.outside, part));
    }
}

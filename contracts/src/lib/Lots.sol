// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {Book} from "./Book.sol";
import {Need, Risk, StalePolicy} from "./Risk.sol";
import {ASSETS, Position, Rank, VaultState} from "../VaultTypes.sol";

/// @title Partial sale: how much collateral is enough to pay one late lender, and are the others still covered after?
/// @dev FHE cannot divide by an encrypted number, so the lot is 1/8, 1/4 or 1/2 of every asset. Values are cash x 1e11.
///      The haircut value kept is counted as `weight - weight / 8`: haircuts are marginal, so the real one is never lower.
library Lots {
    uint128 private constant UNIT = uint128(Risk.PRICE_UNIT * 100);
    /// @dev Minimum bid of the first round, in percent.
    uint64 private constant FIRST_MINIMUM = 80;

    /// @notice Picks the smallest lot whose minimum bid pays `p`, and tells if selling it would leave the others covered.
    /// @dev An asset with a stopped feed counts for nothing: the answer is then more often the full sale.
    function assess(VaultState storage s, Position storage p) external returns (ebool enough) {
        (euint128 market, euint128 weight) = _values(s);
        euint128 claim = FHE.mul(FHE.asEuint128(p.claim), UNIT);
        euint128 floor = FHE.mul(market, uint128(FIRST_MINIMUM));
        euint128 half = FHE.shr(floor, 1);
        euint128 fourth = FHE.shr(floor, 2);
        euint128 eighth = FHE.shr(floor, 3);
        s.eighth = FHE.allowThis(FHE.le(claim, eighth));
        s.quarter = FHE.allowThis(FHE.le(claim, fourth));
        euint128 gain = FHE.select(s.eighth, eighth, FHE.select(s.quarter, fourth, half));
        euint128 cash = FHE.add(FHE.mul(FHE.asEuint128(s.cureCash), UNIT), gain);
        enough = FHE.and(FHE.le(claim, half), _othersCovered(s, p, weight, cash, claim));
    }

    /// @notice Same question once the best bid is known, at the prices of that moment.
    function covered(VaultState storage s, Position storage p, euint64 best) external returns (ebool) {
        (, euint128 weight) = _values(s);
        euint128 cash = FHE.mul(FHE.asEuint128(FHE.add(s.cureCash, best)), UNIT);
        return _othersCovered(s, p, weight, cash, FHE.mul(FHE.asEuint128(p.claim), UNIT));
    }

    /// @notice Writes the quantities for sale.
    function carve(VaultState storage s) external {
        for (uint256 i; i < ASSETS; i++) {
            euint64 held = s.collateral[i];
            euint64 lot = FHE.select(s.quarter, FHE.shr(held, 2), FHE.shr(held, 1));
            s.lot[i] = Book.share(FHE.select(s.eighth, FHE.shr(held, 3), lot), s.borrower);
        }
    }

    function _othersCovered(VaultState storage s, Position storage p, euint128 weight, euint128 cash, euint128 claim)
        private
        returns (ebool)
    {
        euint128 cut = FHE.select(s.quarter, FHE.shr(weight, 2), FHE.shr(weight, 1));
        cut = FHE.select(s.eighth, FHE.shr(weight, 3), cut);
        euint128 have = FHE.add(FHE.sub(weight, cut), cash);
        // The late claim is past its due date, so it is part of what must be covered, whatever its rank.
        Need memory others = Risk.toCover(s);
        others.debt = FHE.sub(others.debt, p.claim);
        if (s.confirmingRank == Rank.Junior) others.late = FHE.sub(others.late, p.claim);
        return FHE.ge(have, FHE.add(Risk.required(s, others), claim));
    }

    function _values(VaultState storage s) private returns (euint128 market, euint128 weight) {
        uint128[ASSETS] memory price = Risk.prices(s, StalePolicy.CountZero);
        market = FHE.asEuint128(0);
        weight = market;
        for (uint256 i; i < ASSETS; i++) {
            if (price[i] == 0) continue;
            market = FHE.add(market, FHE.mul(FHE.asEuint128(s.collateral[i]), price[i]));
            weight = FHE.add(weight, FHE.mul(FHE.asEuint128(s.weight[i]), price[i]));
        }
    }
}

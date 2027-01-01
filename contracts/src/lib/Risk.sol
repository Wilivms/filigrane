// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128} from "@fhevm/solidity/lib/FHE.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IPriceFeed} from "../interfaces/IPriceFeed.sol";
import {Book} from "./Book.sol";
import {ASSETS, MAX_COLLATERAL, Asset, AssetConfig, Position, Rank, VaultState} from "../VaultTypes.sol";

/// @notice What to do with an asset whose price feed has stopped.
enum StalePolicy {
    Revert, // a shortfall is never declared on an old price
    CountZero, // new risk is refused unless the other assets cover it
    UseLast, // repayments and the sale go on with the last known price
    UseRecent // the last price for a time, then zero: a partial sale does not become a full one for a short silence
}

/// @notice What must stay covered. `late` is the part of `debt` that no exception makes smaller, 0 if there is none.
struct Need {
    euint64 debt;
    euint64 late;
}

/// @title Prices, haircuts and the coverage test.
/// @dev The haircut value of each asset is cached encrypted and only recomputed when its quantity changes. A coverage
///      test then costs one multiplication per asset. Quantities are 64-bit, values are 128-bit so they cannot overflow.
library Risk {
    /// @dev Price unit: cash units per asset unit, times 1e9.
    uint256 internal constant PRICE_UNIT = 1e9;
    /// @dev Below this price, `toUnits` could no longer keep its promise. About 0.015 per million units of cash.
    uint256 internal constant MIN_UNIT_PRICE = (PRICE_UNIT >> 16) + 1;
    uint256 private constant MAX_PRICE = 1 << 60;
    uint64 private constant MAX_TIER = 1e15;

    // ---------------------------------------------------------------- configuration

    function configure(Asset storage a, AssetConfig memory c, uint8 cashDecimals) internal {
        require(address(c.token) != address(0) && c.maxAge > 0, IVaultErrors.InvalidConfig());
        require(
            c.tiers[0] > 0 && c.tiers[0] <= c.tiers[1] && c.tiers[1] <= c.tiers[2] && c.tiers[2] <= MAX_TIER
                && c.floor <= MAX_TIER,
            IVaultErrors.InvalidConfig()
        );
        require(c.ltv[0] < 100 && c.ltv[0] >= c.ltv[1] && c.ltv[1] >= c.ltv[2], IVaultErrors.InvalidConfig());
        a.token = c.token;
        a.feed = c.feed;
        a.maxAge = c.maxAge;
        a.floor = c.floor;
        a.tiers = c.tiers;
        a.steps = [c.ltv[0] - c.ltv[1], c.ltv[1] - c.ltv[2], c.ltv[2]];
        a.numerator = uint128(PRICE_UNIT * 10 ** cashDecimals);
        a.denominator = uint128(10 ** (uint256(c.feed.decimals()) + c.token.decimals()));
        (uint128 price, bool fresh) = read(a);
        require(fresh, IVaultErrors.InvalidConfig());
        a.lastPrice = price;
        a.lastSeen = uint40(block.timestamp);
    }

    // ---------------------------------------------------------------- prices

    /// @return price Latest valid price, or the last one seen if the feed answers nothing usable.
    /// @return fresh False when the feed is late, gone, reverts, or returns a non-positive or future answer.
    function read(Asset storage a) internal view returns (uint128 price, bool fresh) {
        uint256 age;
        (price, age) = _latest(a);
        fresh = age <= a.maxAge;
    }

    /// @notice Did the feed stop less than `time` ago?
    function justStopped(Asset storage a, uint256 time) internal view returns (bool) {
        (, uint256 age) = _latest(a);
        return age > a.maxAge && age <= uint256(a.maxAge) + time;
    }

    /// @dev If there is no usable answer: the last price seen, and its age.
    function _latest(Asset storage a) private view returns (uint128 price, uint256 age) {
        // Called by hand: `try` would still revert on a feed without code or with a malformed answer.
        (bool ok, bytes memory data) = address(a.feed).staticcall(abi.encodeCall(IPriceFeed.latestRoundData, ()));
        if (ok && data.length >= 160) {
            (, int256 answer,, uint256 updatedAt,) = abi.decode(data, (uint256, int256, uint256, uint256, uint256));
            if (answer > 0 && updatedAt <= block.timestamp && uint256(answer) <= type(uint128).max) {
                uint256 p = Math.mulDiv(uint256(answer), a.numerator, a.denominator);
                if (p > 0) return (uint128(Math.min(p, MAX_PRICE)), block.timestamp - updatedAt);
            }
        }
        // One second more than the limit at least: a price without a feed is never fresh.
        return (a.lastPrice, Math.max(block.timestamp - a.lastSeen, uint256(a.maxAge) + 1));
    }

    function prices(VaultState storage s, StalePolicy policy) internal returns (uint128[ASSETS] memory p) {
        for (uint256 i; i < ASSETS; i++) {
            bool fresh;
            (p[i], fresh) = read(s.assets[i]);
            if (fresh) {
                (s.assets[i].lastPrice, s.assets[i].lastSeen) = (p[i], uint40(block.timestamp));
            } else if (policy == StalePolicy.Revert) {
                revert IVaultErrors.StalePrice(i);
            } else if (
                policy == StalePolicy.CountZero
                    || (policy == StalePolicy.UseRecent && !justStopped(s.assets[i], s.delays.alarmWindow))
            ) {
                p[i] = 0;
            }
        }
    }

    /// @notice Turns cash into asset units at a public price. The error is below 1/32768, and never understates.
    /// @dev One multiplication and one shift: a division would exceed the depth limit of a registration.
    ///      Needs a price of at least MIN_UNIT_PRICE. `cash` is at most MAX_LOAN, under 2**47, and the factor at most 2**16, so the product fits.
    function toUnits(euint64 cash, uint128 price, uint64 cap) internal returns (euint64 units) {
        uint256 shift = Math.min(Math.log2((uint256(price) << 16) / PRICE_UNIT), 47);
        uint256 factor = Math.min(Math.ceilDiv(PRICE_UNIT << shift, price), 1 << 16);
        units = FHE.mul(cash, uint64(factor));
        if (shift > 0) units = FHE.shr(units, uint8(shift));
        return FHE.min(units, cap);
    }

    // ---------------------------------------------------------------- haircuts

    /// @dev Haircut value of `units`, in asset units x 100. Marginal: each tier only affects the units inside it.
    function weigh(Asset storage a, euint64 units) internal returns (euint64 w) {
        euint64[] memory part = new euint64[](3);
        for (uint256 i; i < 3; i++) {
            part[i] = FHE.mul(FHE.min(units, a.tiers[i]), a.steps[i]);
        }
        w = FHE.sum(part);
    }

    /// @notice Value of `held` units in the vault, counted above the outside position.
    function weights(Asset storage a, euint64 outside, euint64 held)
        internal
        returns (euint64 outsideWeight, euint64 weight)
    {
        euint64 base = FHE.max(outside, a.floor);
        outsideWeight = weigh(a, base);
        weight = FHE.sub(weigh(a, FHE.add(base, held)), outsideWeight);
    }

    /// @notice Same, when only the vault quantity changes.
    function vaultWeight(VaultState storage s, uint256 i, euint64 held) internal returns (euint64) {
        Asset storage a = s.assets[i];
        return FHE.sub(weigh(a, FHE.add(FHE.max(s.outside[i], a.floor), held)), s.outsideWeight[i]);
    }

    // ---------------------------------------------------------------- coverage

    /// @notice Is `weight` at these prices, plus `cash`, enough for `need`?
    /// @param deepest Asset whose weight was just computed. It is added last, to keep the chain of operations short.
    function covers(
        VaultState storage s,
        euint64[ASSETS] memory weight,
        uint128[ASSETS] memory price,
        euint64 cash,
        Need memory need,
        uint256 deepest
    ) internal returns (ebool) {
        euint128 value = FHE.mul(FHE.asEuint128(cash), uint128(PRICE_UNIT * 100));
        for (uint256 k = 1; k <= ASSETS; k++) {
            uint256 i = (deepest + k) % ASSETS;
            if (price[i] > 0) value = FHE.add(value, FHE.mul(FHE.asEuint128(weight[i]), price[i]));
        }
        return FHE.ge(value, required(s, need));
    }

    /// @notice Value needed for these debts. An exception lowers it, except for late junior claims: their lenders never
    ///         voted for it.
    function required(VaultState storage s, Need memory need) internal returns (euint128 value) {
        uint256 off = points(s);
        value = FHE.mul(FHE.asEuint128(need.debt), uint128(PRICE_UNIT * (100 - off)));
        if (off > 0 && euint64.unwrap(need.late) != 0) {
            value = FHE.add(value, FHE.mul(FHE.asEuint128(need.late), uint128(PRICE_UNIT * off)));
        }
    }

    /// @notice Coverage with the current collateral.
    function coversNow(VaultState storage s, StalePolicy policy, euint64 cash, Need memory need)
        internal
        returns (ebool)
    {
        return covers(s, s.weight, prices(s, policy), cash, need, 0);
    }

    /// @notice The alarm test: the reserve counts, so it absorbs a fall before anything is sold.
    function holds(VaultState storage s) internal returns (ebool) {
        euint64 cash = FHE.add(s.cureCash, s.debt[uint256(Rank.Reserve)]);
        return coversNow(s, StalePolicy.Revert, cash, seniorOnly(s.debt[uint256(Rank.Senior)]));
    }

    /// @notice What must stay covered when value leaves the vault or when a debt is added: senior claims, and junior
    ///         claims past their due date. From that date on, nothing else would keep the collateral for them.
    function toCover(VaultState storage s) internal returns (Need memory need) {
        need.debt = s.debt[uint256(Rank.Senior)];
        address[] storage list = s.lenders[Rank.Junior];
        euint64[] memory late = new euint64[](list.length);
        uint256 n;
        for (uint256 i; i < list.length; i++) {
            Position storage p = s.positions[Rank.Junior][list[i]];
            if (Book.pastDue(p)) late[n++] = p.claim;
        }
        if (n == 0) return need;
        assembly {
            mstore(late, n)
        }
        need.late = n == 1 ? late[0] : FHE.sum(late);
        need.debt = FHE.add(need.debt, need.late);
    }

    function seniorOnly(euint64 debt) internal pure returns (Need memory need) {
        need.debt = debt;
    }

    /// @notice Points of the exception in force.
    function points(VaultState storage s) internal view returns (uint256) {
        return block.timestamp < s.exception.grantedUntil ? s.exception.grantedPoints : 0;
    }

    /// @dev Refuses `amount` (returns 0) if it would push `held` above the collateral cap.
    function fitCollateral(euint64 held, euint64 amount) internal returns (euint64) {
        return FHE.select(FHE.le(amount, FHE.sub(MAX_COLLATERAL, held)), amount, FHE.asEuint64(0));
    }
}

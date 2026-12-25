// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {Book} from "./Book.sol";
import {Risk, StalePolicy} from "./Risk.sol";
import {ASSETS, Kind, Rank, VaultState} from "../VaultTypes.sol";

/// @title The borrower's collateral and cure cash.
library Treasury {
    function deposit(VaultState storage s, uint8 i, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        require(i < ASSETS, IVaultErrors.InvalidAsset());
        euint64 asked = FHE.fromExternal(amount, proof);
        euint64 held = s.collateral[i];
        euint64 moved = Book.pull(s.assets[i].token, s.borrower, address(this), Risk.fitCollateral(held, asked));
        held = FHE.add(held, moved);
        Book.setCollateral(s, i, held, Risk.vaultWeight(s, i, held));
        return Book.record(s, Kind.Deposit, s.borrower, address(0), moved, FHE.asEbool(true), FHE.eq(moved, asked));
    }

    /// @notice All or nothing: refused if the vault holds less, or if senior claims would not stay covered.
    function withdraw(VaultState storage s, uint8 i, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        require(i < ASSETS, IVaultErrors.InvalidAsset());
        _requireNoOverdue(s);
        return _withdraw(s, i, FHE.fromExternal(amount, proof));
    }

    /// @dev Once a missed due date is proven, nothing leaves before the unpaid lender: a junior claim is not in the
    ///      coverage test, so nothing else would keep the collateral for it.
    function _requireNoOverdue(VaultState storage s) private view {
        require(s.overdueAlarms == 0, IVaultErrors.AlarmActive());
    }

    function _withdraw(VaultState storage s, uint8 i, euint64 asked) private returns (uint256) {
        euint64 held = s.collateral[i];
        euint64 x = FHE.select(FHE.le(asked, held), asked, FHE.asEuint64(0));
        euint64 weight = Risk.vaultWeight(s, i, FHE.sub(held, x));
        ebool covered = _coversWith(s, i, weight);
        x = FHE.select(covered, x, FHE.asEuint64(0));
        weight = FHE.select(covered, weight, s.weight[i]);
        Book.setCollateral(s, i, FHE.sub(held, x), weight);
        euint64 moved = Book.push(s.assets[i].token, s.borrower, x);
        return Book.record(s, Kind.Withdraw, s.borrower, address(0), moved, covered, FHE.eq(moved, asked));
    }

    /// @dev Coverage if the weight of asset `i` became `weight`.
    function _coversWith(VaultState storage s, uint8 i, euint64 weight) private returns (ebool) {
        euint64[ASSETS] memory w = s.weight;
        w[i] = weight;
        uint128[ASSETS] memory price = Risk.prices(s, StalePolicy.CountZero);
        return Risk.covers(s, w, price, s.cureCash, s.debt[uint256(Rank.Senior)], i);
    }

    /// @notice Cash added by the borrower counts one for one as coverage, for every lender in rank order.
    function addCash(VaultState storage s, externalEuint64 amount, bytes calldata proof) external returns (uint256) {
        euint64 asked = FHE.fromExternal(amount, proof);
        euint64 moved = Book.pull(s.cash, s.borrower, address(this), asked);
        s.cureCash = Book.share(FHE.add(s.cureCash, moved), s.borrower);
        return Book.record(s, Kind.AddCash, s.borrower, address(0), moved, FHE.asEbool(true), FHE.eq(moved, asked));
    }

    function withdrawCash(VaultState storage s, externalEuint64 amount, bytes calldata proof)
        external
        returns (uint256)
    {
        _requireNoOverdue(s);
        euint64 asked = FHE.fromExternal(amount, proof);
        euint64 held = s.cureCash;
        euint64 zero = FHE.asEuint64(0);
        euint64 x = FHE.select(FHE.le(asked, held), asked, zero);
        ebool covered = Risk.coversNow(s, StalePolicy.CountZero, FHE.sub(held, x), s.debt[uint256(Rank.Senior)]);
        euint64 moved = Book.push(s.cash, s.borrower, FHE.select(covered, x, zero));
        s.cureCash = Book.share(FHE.sub(held, moved), s.borrower);
        return Book.record(s, Kind.WithdrawCash, s.borrower, address(0), moved, covered, FHE.eq(moved, asked));
    }
}

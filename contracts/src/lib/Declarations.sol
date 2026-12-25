// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../interfaces/IVaultErrors.sol";
import {IVaultEvents} from "../interfaces/IVaultEvents.sol";
import {Book} from "./Book.sol";
import {MAX_DECLARED, Declaration, Rank, VaultState} from "../VaultTypes.sol";

/// @title What lenders lent to the borrower outside the vault, declared in secret, and the most debt each one accepts.
/// @dev Only a new loan uses it. Nothing here can start an alarm or a sale. Other lenders see neither a declaration nor
///      the total, and a loan refused for this reason gives the same answer as one that is not covered.
library Declarations {
    /// @notice Replaces the caller's declaration, for a time.
    /// @param debt Encrypted amount lent outside the vault. The borrower can read it, so it can spot an inflated one.
    /// @param maximum Encrypted most total debt, new loan included, with which the caller still lends.
    function declare(VaultState storage s, externalEuint64 debt, externalEuint64 maximum, bytes calldata proof)
        external
    {
        require(s.declaring, IVaultErrors.NotAccepted());
        require(_seated(s, msg.sender), IVaultErrors.NotLender());
        _drop(s, msg.sender);
        Declaration storage d = s.declarations[msg.sender];
        d.until = uint40(block.timestamp + s.delays.declaration);
        d.debt = FHE.allow(Book.share(FHE.min(FHE.fromExternal(debt, proof), MAX_DECLARED), msg.sender), s.borrower);
        d.maximum = Book.share(FHE.fromExternal(maximum, proof), msg.sender);
        s.declared = FHE.allowThis(FHE.add(s.declared, d.debt));
        emit IVaultEvents.DebtDeclared(msg.sender, d.until, d.debt);
    }

    /// @notice Removes a declaration: its lender at any time, anyone once it has expired.
    function remove(VaultState storage s, address lender) external {
        uint40 until = s.declarations[lender].until;
        require(until != 0, IVaultErrors.NothingToProve());
        require(msg.sender == lender || block.timestamp >= until, IVaultErrors.TooEarly(until));
        _drop(s, lender);
        emit IVaultEvents.DeclarationRemoved(lender);
    }

    /// @notice `covered`, and also the total debt under the caller's maximum if it has a live declaration.
    function within(VaultState storage s, ebool covered, euint64 newDebt) internal returns (ebool) {
        Declaration storage d = s.declarations[msg.sender];
        if (block.timestamp >= d.until) return covered; // no declaration, no test
        euint64 inside = FHE.add(s.debt[uint256(Rank.Senior)], s.debt[uint256(Rank.Junior)]);
        euint64 total = FHE.add(FHE.add(inside, s.declared), newDebt);
        return FHE.and(covered, FHE.le(total, d.maximum));
    }

    /// @notice A declaration goes with the last seat of its lender.
    function leave(VaultState storage s, address lender) internal {
        if (s.declarations[lender].until == 0 || _seated(s, lender)) return;
        _drop(s, lender);
        emit IVaultEvents.DeclarationRemoved(lender);
    }

    function _seated(VaultState storage s, address who) private view returns (bool) {
        return s.positions[Rank.Senior][who].admitted || s.positions[Rank.Junior][who].admitted;
    }

    function _drop(VaultState storage s, address lender) private {
        Declaration storage d = s.declarations[lender];
        if (d.until == 0) return;
        s.declared = FHE.allowThis(FHE.sub(s.declared, d.debt));
        delete s.declarations[lender];
    }
}

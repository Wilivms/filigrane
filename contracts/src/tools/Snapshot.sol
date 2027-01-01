// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

import {FiligraneFactory} from "../FiligraneFactory.sol";
import {FiligraneVault} from "../FiligraneVault.sol";
import {Rank, State} from "../VaultTypes.sol";
import {Pack} from "./Pack.sol";

/// @title What a page needs to read, in one question that names no account
/// @notice Never deployed. The site gives this code to `eth_call` as if it were at an address. It asks the vaults everything
///         that any of their lenders, funds and bidders would ask, and returns questions with their answers. The page then
///         looks up the ones it needs. The node sees the same question whoever is looking.
/// @dev One entry of the answer: the target (20 bytes), the size of the question (2), the question, the size of the
///      answer (3), the answer. A question that fails is left out. Everything here only reads.
contract Snapshot {
    /// @dev Accounts whose balances and bids are read, at most. The page asks alone about the others.
    uint256 private constant MAX_PEOPLE = 512;
    /// @dev Room for the answer. More makes the call fail: a page asks for less, or in several times.
    uint256 private constant ROOM = 1 << 20;

    struct Ask {
        FiligraneFactory factory;
        /// Vaults read in full, by whole groups of `size` in the order of the factory, so that the page does not say which
        /// one of a group it wants.
        uint256 size;
        uint256[] groups;
        /// Other vaults read in full: those of the demo, the same for everyone.
        address[] more;
        /// Tokens whose encrypted balance is read, for everyone who takes part in a vault.
        address[] tokens;
        /// The last offers and the last operations of each vault, at most.
        uint256 terms;
        uint256 operations;
        /// Other questions, the same for everyone: prices, delays.
        Question[] others;
    }

    struct Question {
        address to;
        bytes data;
    }

    /// @dev What is written so far, and everyone met so far.
    struct Notes {
        bytes out;
        uint256 size;
        address[] people;
        uint256 known;
    }

    error AnswerTooLarge();

    /// @notice The same answer in about a seventh of the size, see Pack.sol. This is the one that the site asks for.
    function takePacked(Ask calldata ask) external view returns (bytes memory) {
        bytes memory out = take(ask);
        assembly ("memory-safe") {
            // Nothing else in memory is used again: the room that the answer left is cheaper than more of it.
            mstore(0x40, and(add(add(out, mload(out)), 63), not(31)))
        }
        return Pack.pack(out);
    }

    function take(Ask calldata ask) public view returns (bytes memory out) {
        Notes memory n = Notes(new bytes(ROOM + 32), 0, new address[](MAX_PEOPLE), 0);
        address[] memory all = ask.factory.vaults();
        _ask(n, address(ask.factory), abi.encodeCall(ask.factory.vaults, ()));
        // Who takes part in what, for every vault: the page finds its own without asking for them.
        for (uint256 i; i < all.length; ++i) {
            _index(n, FiligraneVault(all[i]));
        }
        for (uint256 i; i < ask.groups.length * ask.size + ask.more.length; ++i) {
            address vault = _pick(all, ask, i);
            if (vault != address(0)) _vault(n, FiligraneVault(vault), ask.terms, ask.operations);
        }
        for (uint256 t; t < ask.tokens.length; ++t) {
            for (uint256 p; p < n.known; ++p) {
                _ask(n, ask.tokens[t], abi.encodeWithSignature("confidentialBalanceOf(address)", n.people[p]));
            }
        }
        for (uint256 i; i < ask.others.length; ++i) {
            _ask(n, ask.others[i].to, ask.others[i].data);
        }
        out = n.out;
        uint256 size = n.size;
        assembly ("memory-safe") {
            mstore(out, size)
        }
    }

    /// @dev Vault number `i` of the question. Zero past the end of the list, for one already in a group, and for one
    ///      that this factory did not make.
    function _pick(address[] memory all, Ask calldata ask, uint256 i) private pure returns (address vault) {
        uint256 grouped = ask.groups.length * ask.size;
        if (i < grouped) {
            uint256 at = ask.groups[i / ask.size] * ask.size + (i % ask.size);
            return at < all.length ? all[at] : address(0);
        }
        vault = ask.more[i - grouped];
        for (uint256 k; k < all.length; ++k) {
            if (all[k] != vault) continue;
            for (uint256 g; g < ask.groups.length; ++g) {
                if (ask.groups[g] == k / ask.size) return address(0);
            }
            return vault;
        }
        return address(0);
    }

    function _index(Notes memory n, FiligraneVault v) private view {
        _meet(n, v.borrower());
        _ask(n, address(v), abi.encodeCall(v.borrower, ()));
        for (uint8 r; r < 3; r += 2) {
            address[] memory list = v.lenders(Rank(r));
            for (uint256 i; i < list.length; ++i) {
                _meet(n, list[i]);
            }
            _ask(n, address(v), abi.encodeCall(v.lenders, (Rank(r))));
        }
    }

    function _meet(Notes memory n, address who) private pure {
        for (uint256 i; i < n.known; ++i) {
            if (n.people[i] == who) return;
        }
        if (n.known < n.people.length) n.people[n.known++] = who;
    }

    function _vault(Notes memory n, FiligraneVault v, uint256 terms, uint256 operations) private view {
        address a = address(v);
        bytes4[14] memory plain = [
            v.state.selector,
            v.books.selector,
            v.termsCount.selector,
            v.operationsCount.selector,
            v.exception.selector,
            v.sale.selector,
            v.coverageThreshold.selector,
            v.coverage.selector,
            v.publishedAnswer.selector,
            v.watches.selector,
            v.acceptsDeclarations.selector,
            v.invitesPerLender.selector,
            v.tenderRound.selector,
            v.lot.selector
        ];
        for (uint256 i; i < plain.length; ++i) {
            _ask(n, a, abi.encodePacked(plain[i]));
        }
        for (uint8 i; i < 3; ++i) {
            _ask(n, a, abi.encodeCall(v.priceOf, (i)));
        }
        uint256 last = v.termsCount();
        for (uint256 i; i < terms && i < last; ++i) {
            _ask(n, a, abi.encodeCall(v.terms, (last - 1 - i)));
        }
        last = v.operationsCount();
        for (uint256 i; i < operations && i < last; ++i) {
            _ask(n, a, abi.encodeCall(v.operation, (last - 1 - i)));
        }
        _lenders(n, v);
        (uint32 round,,,,,,,) = v.sale();
        if (round > 0) _sale(n, v, round);
    }

    function _lenders(Notes memory n, FiligraneVault v) private view {
        address a = address(v);
        uint32 vote = v.exception().round;
        uint32 tender = v.tenderRound();
        bool declares = v.acceptsDeclarations();
        if (tender > 0) _ask(n, a, abi.encodeCall(v.tender, (tender)));
        for (uint8 r; r < 3; r += 2) {
            address[] memory list = v.lenders(Rank(r));
            for (uint256 i; i < list.length; ++i) {
                address who = list[i];
                _ask(n, a, abi.encodeCall(v.position, (Rank(r), who)));
                _ask(n, a, abi.encodeCall(v.overdueFrom, (Rank(r), who)));
                _ask(n, a, abi.encodeCall(v.refusedAt, (who, false)));
                if (r == 2) _ask(n, a, abi.encodeCall(v.offerOf, (who)));
                if (declares) _ask(n, a, abi.encodeCall(v.declarationOf, (who)));
                if (r == 0 && vote > 0) _ask(n, a, abi.encodeCall(v.hasVoted, (vote, who)));
                if (r == 0 && tender > 0) _ask(n, a, abi.encodeCall(v.tenderOffer, (tender, who)));
            }
        }
    }

    /// @dev During a sale anyone may be a bidder, so the question is asked for everyone who takes part in any vault.
    function _sale(Notes memory n, FiligraneVault v, uint32 round) private view {
        address a = address(v);
        bool settled = v.state() == State.Settled;
        address[] memory list = v.bidders(round);
        _ask(n, a, abi.encodeCall(v.bidders, (round)));
        _ask(n, a, abi.encodeCall(v.soldInPart, (round)));
        for (uint256 i; i < list.length; ++i) {
            _meet(n, list[i]);
        }
        for (uint256 i; i < n.known; ++i) {
            address who = n.people[i];
            _ask(n, a, abi.encodeCall(v.isInvited, (who)));
            _ask(n, a, abi.encodeCall(v.bidOf, (round, who)));
            for (uint8 r; r < 3 && settled; ++r) {
                _ask(n, a, abi.encodeCall(v.hasCollected, (Rank(r), who)));
            }
        }
    }

    /// @dev Everything is written once, in one place: joining pieces costs more gas than reading them.
    function _ask(Notes memory n, address to, bytes memory question) private view {
        (bytes memory out, uint256 at) = (n.out, n.size);
        uint256 size;
        bool fits = true;
        assembly ("memory-safe") {
            let from := add(question, 32)
            let long := mload(question)
            if staticcall(gas(), to, from, long, 0, 0) {
                size := add(add(25, long), returndatasize())
                fits := iszero(gt(add(at, size), ROOM))
                if fits {
                    let p := add(add(out, 32), at)
                    mstore(p, or(shl(96, to), shl(80, long)))
                    mcopy(add(p, 22), from, long)
                    p := add(add(p, 22), long)
                    let head := returndatasize()
                    mstore8(p, shr(16, head))
                    mstore8(add(p, 1), shr(8, head))
                    mstore8(add(p, 2), head)
                    returndatacopy(add(p, 3), 0, head)
                }
            }
        }
        require(fits, AnswerTooLarge());
        n.size = at + size;
    }
}

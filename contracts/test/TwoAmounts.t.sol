// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Vm} from "forge-std/Vm.sol";
import "./utils/VaultTest.sol";

/// @dev The same life of a vault, twice: every step, every account and every date are the same, and every secret amount is
///      another. Whoever watches the chain must see the same thing twice. Refused and accepted operations fall at other
///      places in the two lives on purpose.
contract TwoAmountsTest is VaultTest {
    struct Seen {
        string name;
        uint256 gas_;
        bytes32 events;
        bytes32 storage_;
    }

    Seen[] private seen;
    bool private recording;
    uint256 private writes;
    uint256 private hidden;

    function _sent(string memory name, uint256 gas_) internal override {
        if (!recording) return;
        // The price of the call data depends on the bytes of a ciphertext, or of a signature, that happen to be zero.
        bytes memory data = carried;
        for (uint256 i; i < data.length; i++) {
            gas_ -= data[i] == 0 ? 4 : 16;
        }
        bytes32 events;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            bytes32[] memory words = new bytes32[](logs[i].topics.length + logs[i].data.length / 32);
            for (uint256 k; k < words.length; k++) {
                bytes32 w =
                    k < logs[i].topics.length ? logs[i].topics[k] : _word(logs[i].data, k - logs[i].topics.length);
                words[k] = _isHandle(w) ? bytes32("encrypted") : w;
            }
            // What Zama's own contracts write is about handles only. Their number and their kinds count.
            bool ours = logs[i].emitter == address(vault) || logs[i].emitter == address(cash);
            events = ours
                ? keccak256(abi.encode(events, logs[i].emitter, words))
                : keccak256(abi.encode(events, logs[i].emitter, logs[i].topics[0], logs[i].data.length));
        }
        seen.push(Seen(name, gas_, events, _written()));
        vm.record();
    }

    /// @dev Where the vault wrote since the last transaction, and every value that is not encrypted.
    function _written() private returns (bytes32 all) {
        (, bytes32[] memory slots) = vm.accesses(address(vault));
        for (uint256 i; i < slots.length; i++) {
            bytes32 value = vm.load(address(vault), slots[i]);
            writes++;
            if (_isHandle(value)) (value, hidden) = ("encrypted", hidden + 1);
            all = keccak256(abi.encode(all, slots[i], value));
        }
    }

    function _word(bytes memory data, uint256 k) private pure returns (bytes32 w) {
        assembly ("memory-safe") {
            w := mload(add(add(data, 32), mul(k, 32)))
        }
    }

    /// @dev A handle carries the id of its chain, its type and its version in its last ten bytes.
    function _isHandle(bytes32 w) private view returns (bool) {
        return uint64(uint256(w) >> 16) == block.chainid && uint256(w) >> 88 != 0;
    }

    /// @dev Loans, refusals, repayments, a tender, a vote, a resale, a declaration, a fall, a sale and its payouts.
    /// @param a One set of amounts. They are far apart, and each one is accepted in one life and refused in the other at least once.
    function _life(uint64[16] memory a) private {
        uint256 id = _propose(Rank.Senior, L1, 0, due, a[0]);
        (externalEuint64 h, bytes memory p) = _enc(L1, a[1]);
        _send("lend", L1, abi.encodeCall(vault.lend, (id, h, p)));
        _lend(L2, a[2]);
        _lend(L3, a[3]);
        _lend(L4, a[3]);
        _register(X1, 1, a[4]);
        _register(X2, 2, a[4]);
        _withdraw(0, a[5]);
        _addCash(a[6]);
        _withdrawCash(a[7]);
        _repay(Rank.Senior, L2, a[8]);
        _repay(Rank.Junior, X2, a[8]);
        _declare(L3, a[9], a[10]);
        _offer(X1, X3, a[4]);
        _buy(X3, X1, a[11], 1);
        _openTender(a[12], 900, due);
        _offerLoan(L1, a[13], a[0] + 1, 0);
        _offerLoan(L2, a[2], a[0] + 2, a[2]);
        _offerLoan(L3, a[3], 300, 0);
        _offerLoan(L4, a[3], 300, 0);
        _countTender();
        vm.warp(block.timestamp + 8 hours);
        _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
        vm.warp(block.timestamp + 5 days); // that answer is too old to count
        _setPrice(1);
        assertTrue(_declareShortfall());
        _invite(L1, B1);
        _invite(L1, B2);
        _bid(B1, a[14]);
        _bid(B2, a[15]);
        _tallyBids();
        _settle();
        _settleBid(1, B1);
        _settleBid(1, B2);
        _collect(Rank.Senior, L1);
        _collect(Rank.Senior, L2);
        _collect(Rank.Senior, L3);
    }

    function _run(uint64[16] memory a) private returns (Seen[] memory s) {
        delete seen;
        recording = true;
        vm.recordLogs();
        vm.record();
        _life(a);
        recording = false;
        s = seen;
    }

    function test_two_lives_with_other_amounts_look_the_same() public {
        uint64[16] memory small;
        small = [100, M, 2 * M, 3 * M, 4 * M, M, 5 * M, M, M, M, 900 * M, 5 * M, 5 * M, M, 60 * M, 70 * M];
        uint64[16] memory large;
        // Loans beyond the limit, withdrawals of more than there is, a price too low for the seller.
        large = [
            700,
            900 * M,
            90 * M,
            31 * M,
            99 * M,
            700 * M,
            M,
            900 * M,
            77 * M,
            800 * M,
            M,
            M,
            400 * M,
            90 * M,
            333 * M,
            9
        ];
        uint256 start = vm.snapshotState();
        Seen[] memory one = _run(small);
        vm.revertToState(start);
        Seen[] memory two = _run(large);
        assertGt(one.length, 35);
        assertEq(one.length, two.length, "number of transactions");
        uint256 told;
        for (uint256 i; i < one.length; i++) {
            // The one step that tells numbers: the totals that share out the price of a full sale. See SECURITY.md.
            if (keccak256(bytes(one[i].name)) == keccak256("settleSale")) {
                assertTrue(one[i].events != two[i].events);
                told++;
                continue;
            }
            assertEq(one[i].events, two[i].events, string.concat("events of ", one[i].name));
            assertEq(one[i].storage_, two[i].storage_, string.concat("storage of ", one[i].name));
            assertEq(one[i].gas_, two[i].gas_, string.concat("gas of ", one[i].name));
        }
        assertEq(told, 1);
        assertGt(writes, 200);
        assertGt(hidden, 100);
    }
}

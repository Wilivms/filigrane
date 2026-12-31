// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {console2} from "forge-std/console2.sol";
import {Snapshot} from "../src/tools/Snapshot.sol";
import {unpack} from "./Pack.t.sol";
import "./utils/VaultTest.sol";

/// @dev Measures inside one call: outside, each call of a test is a transaction of its own.
contract Meter {
    function measure(address to, bytes calldata question) external returns (uint256) {
        uint256 before = gasleft();
        (bool ok,) = to.call(question);
        require(ok);
        return before - gasleft();
    }
}

/// @dev The question that the site asks instead of naming an account. Its format is read by app/src/snapshot.ts.
contract SnapshotTest is VaultTest {
    Snapshot private tool;

    function setUp() public override {
        super.setUp();
        tool = new Snapshot();
    }

    function _take(uint256[] memory groups, address[] memory more) private view returns (bytes memory) {
        address[] memory tokens = new address[](1);
        tokens[0] = address(cash);
        Snapshot.Question[] memory others = new Snapshot.Question[](1);
        others[0] = Snapshot.Question(address(factory), abi.encodeCall(factory.delays, ()));
        Snapshot.Ask memory ask = Snapshot.Ask(factory, 8, groups, more, tokens, 6, 25, others);
        bytes memory out = tool.take(ask);
        assertEq(keccak256(unpack(tool.takePacked(ask))), keccak256(out)); // what the site receives
        return out;
    }

    function _one(uint256 group) private pure returns (uint256[] memory list) {
        list = new uint256[](1);
        list[0] = group;
    }

    /// @dev Asks every question again and compares. Returns how many there were.
    function _verify(bytes memory out) private view returns (uint256 count) {
        for (uint256 at; at < out.length; ++count) {
            address to = address(bytes20(_part(out, at, 20)));
            uint256 size = uint16(bytes2(_part(out, at + 20, 2)));
            bytes memory question = _part(out, at + 22, size);
            at += 22 + size;
            size = uint24(bytes3(_part(out, at, 3)));
            (bool ok, bytes memory answer) = to.staticcall(question);
            assertTrue(ok);
            assertEq(_part(out, at + 3, size), answer);
            at += 3 + size;
        }
    }

    function _part(bytes memory from, uint256 at, uint256 size) private pure returns (bytes memory out) {
        out = new bytes(size);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(from, 32), at), size)
        }
    }

    function _has(bytes memory out, address to, bytes memory question) private pure returns (bool) {
        return vm.contains(vm.toString(out), _hex(abi.encodePacked(to, uint16(question.length), question)));
    }

    function _hex(bytes memory x) private pure returns (string memory) {
        return vm.replace(vm.toString(x), "0x", "");
    }

    function test_every_answer_is_the_one_of_the_contract() public {
        _fourLoans();
        _registerAt(X1, 1, 10 * M, 0, due);
        _request(5, 100);
        _vote(L1, 50);
        assertGt(_verify(_take(_one(0), new address[](0))), 50);
    }

    /// The page asks nothing alone about an account that lends, so the node cannot tell who is looking.
    function test_what_any_lender_would_ask_is_there() public {
        _fourLoans();
        _request(5, 100);
        bytes memory out = _take(_one(0), new address[](0));
        address[4] memory lenders = [L1, L2, L3, L4];
        for (uint256 i; i < 4; i++) {
            address a = lenders[i];
            assertTrue(_has(out, address(vault), abi.encodeCall(vault.position, (Rank.Senior, a))));
            assertTrue(_has(out, address(vault), abi.encodeCall(vault.overdueFrom, (Rank.Senior, a))));
            assertTrue(_has(out, address(vault), abi.encodeCall(vault.refusedAt, (a, false))));
            assertTrue(_has(out, address(vault), abi.encodeCall(vault.hasVoted, (1, a))));
            assertTrue(_has(out, address(cash), abi.encodeCall(cash.confidentialBalanceOf, (a))));
        }
        assertTrue(_has(out, address(cash), abi.encodeCall(cash.confidentialBalanceOf, (vault.borrower()))));
    }

    /// The site names the vaults of its demo. On another chain, or before the demo is made, they are not there.
    function test_an_unknown_vault_is_left_out() public {
        _fourLoans();
        address[] memory more = new address[](3);
        (more[0], more[1], more[2]) = (address(0xdead), address(vault), address(cash));
        bytes memory out = _take(new uint256[](0), more);
        assertTrue(_has(out, address(vault), abi.encodeCall(vault.state, ())));
        assertEq(_take(_one(0), more).length, _take(_one(0), new address[](0)).length); // and none is read twice
        assertGt(_take(_one(9), new address[](0)).length, 0); // a group past the end is empty
    }

    /// Public nodes stop a question at 50 million gas. A whole group of eight full vaults has to fit, packed, with room to
    /// spare. The page asks for anything larger in several times (app/test/snapshot.test.ts).
    function test_a_vault_with_every_seat_taken_stays_cheap() public {
        for (uint256 i; i < 8; i++) {
            address s = address(uint160(0x4001 + i));
            address j = address(uint160(0x5001 + i));
            if (i > 3) _fund(s, 1000 * M);
            if (i > 2) _fund(j, 1000 * M);
            _lendAt(s, 5 * M, 200, due);
            _registerAt(j, uint8(i % 3), 5 * M, 200, due);
        }
        vm.warp(due);
        _setPrice(10);
        assertTrue(_declareShortfall());
        for (uint256 i; i < 16; i++) {
            address b = address(uint160(0x9000 + i));
            _fund(b, 1000 * M);
            _invite(address(uint160(i < 8 ? 0x4001 + i : 0x5001 + i - 8)), b);
            _bid(b, uint64(75 + i) * M);
        }
        _verify(_take(_one(0), new address[](0)));
        vm.resumeGasMetering();
        uint256 empty = _gasOf(_one(9));
        uint256 used = _gasOf(_one(0)) - empty;
        console2.log("gas of one full vault", used);
        assertGt(used, 100_000);
        assertLt(empty + 8 * used, 40_000_000);
    }

    function _gasOf(uint256[] memory groups) private returns (uint256) {
        Snapshot.Ask memory ask =
            Snapshot.Ask(factory, 8, groups, new address[](0), new address[](0), 6, 25, new Snapshot.Question[](0));
        return new Meter().measure(address(tool), abi.encodeCall(tool.takePacked, (ask)));
    }
}

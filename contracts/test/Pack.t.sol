// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {Pack} from "../src/tools/Pack.sol";

/// @dev The format in plain words: below 128, that many bytes plus one as they are. From 128, (byte - 124) bytes again, from
///      `back` bytes before.
function unpack(bytes memory packed) pure returns (bytes memory out) {
    uint256 size;
    for (uint256 at; at < packed.length;) {
        uint256 token = uint8(packed[at]);
        size += token < 128 ? token + 1 : token - 124;
        at += token < 128 ? token + 2 : 3;
    }
    out = new bytes(size);
    uint256 to;
    for (uint256 at; at < packed.length;) {
        uint256 token = uint8(packed[at]);
        if (token < 128) {
            for (uint256 i; i <= token; i++) {
                out[to++] = packed[at + 1 + i];
            }
            at += token + 2;
        } else {
            uint256 back = uint256(uint8(packed[at + 1])) * 256 + uint8(packed[at + 2]);
            for (uint256 i; i < token - 124; i++) {
                out[to] = out[to - back];
                to++;
            }
            at += 3;
        }
    }
}

contract PackTest is Test {
    function _same(bytes memory data) private pure returns (uint256) {
        bytes32 before = keccak256(data);
        bytes memory packed = Pack.pack(data);
        assertEq(keccak256(unpack(packed)), before);
        assertEq(keccak256(data), before); // the source is left as it was
        return packed.length;
    }

    function testFuzz_whatever_is_packed_comes_back(bytes memory data) public pure {
        assertLe(_same(data), data.length + data.length / 128 + 1);
    }

    /// Words that repeat, as in the answers of the chain, at every size around the limits of the format.
    function testFuzz_repeated_words_come_back(uint256 seed, uint16 size, uint8 kinds) public pure {
        bytes memory data = new bytes(size % 6_000);
        for (uint256 i; i < data.length; i++) {
            uint256 word = uint256(keccak256(abi.encode(seed, i / 32)));
            if (word % 4 != 0) data[i] = bytes32(keccak256(abi.encode(seed, word % (uint256(kinds) + 1))))[i % 32];
        }
        _same(data);
    }

    function test_the_limits_of_the_format() public pure {
        uint16[16] memory sizes = [0, 1, 3, 4, 5, 31, 32, 33, 127, 128, 129, 131, 132, 135, 262, 263];
        for (uint256 i; i < sizes.length; i++) {
            _same(new bytes(sizes[i]));
            bytes memory data = new bytes(sizes[i]);
            for (uint256 k; k < data.length; k++) {
                data[k] = bytes32(keccak256(abi.encode(k / 32)))[k % 32];
            }
            _same(data);
        }
    }

    /// A copy can only reach 65,535 bytes back.
    function test_a_word_seen_too_far_back_is_written_again() public pure {
        for (uint256 gap = 65_534; gap < 65_538; gap++) {
            bytes memory data = new bytes(gap + 64);
            for (uint256 k; k < 32; k++) {
                data[k] = data[gap + k] = bytes32(keccak256("word"))[k];
            }
            _same(data);
        }
    }

    function test_memory_that_was_used_before_changes_nothing() public pure {
        bytes memory data = abi.encode(uint256(7), address(0xBEEF), uint256(7), address(0xBEEF));
        uint256 clean = Pack.pack(data).length;
        assembly ("memory-safe") {
            let p := mload(0x40)
            for { let i := 0 } lt(i, 0x50000) { i := add(i, 32) } { mstore(add(p, i), add(data, mod(i, 160))) }
        }
        assertEq(_same(data), clean);
    }
}

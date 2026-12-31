// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";
import {PackedCall} from "../src/tools/PackedCall.sol";

/// @notice Answers with what it was asked, or refuses.
contract Echo {
    fallback(bytes calldata question) external returns (bytes memory) {
        require(question.length == 0 || question[0] != 0xff, "refused");
        return question;
    }
}

/// @notice The code that the site gives to `eth_call`. The compressor of the page has its own test, app/test/pack.test.ts.
contract PackedCallTest is Test {
    address private echo;
    address private tool;

    function setUp() public {
        echo = address(new Echo());
        tool = address(new PackedCall());
    }

    function ask(bytes memory packed) private returns (bool ok, bytes memory answer) {
        return tool.call(abi.encodePacked(echo, packed));
    }

    /// @dev Only literal parts: the simplest thing that a compressor can write.
    function literals(bytes memory data) private pure returns (bytes memory packed) {
        for (uint256 at = 0; at < data.length; at += 128) {
            uint256 size = data.length - at > 128 ? 128 : data.length - at;
            bytes memory part = new bytes(size);
            for (uint256 i = 0; i < size; i++) {
                part[i] = data[at + i];
            }
            // forge-lint: disable-next-line(unsafe-typecast)
            packed = abi.encodePacked(packed, uint8(size - 1), part);
        }
    }

    function testFuzz_the_question_reaches_the_target_unchanged(bytes memory data) public {
        vm.assume(data.length < 3_000 && (data.length == 0 || data[0] != 0xff));
        (bool ok, bytes memory answer) = ask(literals(data));
        assertTrue(ok);
        assertEq(answer, data);
    }

    function test_a_copy_can_overlap_what_it_writes() public {
        // One zero then 131 more, copied from one byte back. Then "abcd" and four bytes from four back.
        (bool ok, bytes memory answer) = ask(hex"0000ff00010361626364800004");
        assertTrue(ok);
        assertEq(answer, abi.encodePacked(new bytes(132), "abcdabcd"));
    }

    function test_a_refusal_of_the_target_is_a_refusal() public {
        (bool ok,) = ask(hex"00ff");
        assertFalse(ok);
    }
}

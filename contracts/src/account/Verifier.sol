// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @title Asks a signature verifier of BNB Chain, which answers one word.
/// @dev An address without code answers nothing and the call still succeeds: that is not an answer here.
library Verifier {
    function ask(address verifier, bytes memory input) internal view returns (bool answered, uint256 word) {
        assembly ("memory-safe") {
            answered := staticcall(gas(), verifier, add(input, 32), mload(input), 0, 32)
            answered := and(answered, eq(returndatasize(), 32))
            word := mload(0)
        }
    }

    /// @notice Whether this chain has the verifier: it answers, and it says no to what is not a signature.
    /// @param length What it expects to receive.
    function available(address verifier, uint256 length) internal view returns (bool) {
        (bool first, uint256 empty) = ask(verifier, "");
        (bool second, uint256 zeros) = ask(verifier, new bytes(length));
        return first && second && empty == 0 && zeros == 0;
    }
}

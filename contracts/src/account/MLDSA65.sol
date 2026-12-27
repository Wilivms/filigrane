// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @title ML-DSA-65 signatures (FIPS 204), checked by the verifier that BNB Chain has at 0x71 since the Hooke upgrade.
/// @dev Pure mode, empty context. Input: public key, 32-byte message, signature, with nothing between them. The verifier
///      answers one word, 1 or 0. An address without code answers nothing and the call still succeeds, so every answer
///      other than exactly the word 1 is a refusal.
library MLDSA65 {
    address internal constant VERIFIER = address(0x71);
    uint256 internal constant PUBLIC_KEY = 1952;
    uint256 internal constant SIGNATURE = 3309;

    function verify(bytes calldata publicKey, bytes32 message, bytes calldata signature) internal view returns (bool) {
        if (publicKey.length != PUBLIC_KEY || signature.length != SIGNATURE) return false;
        (bool answered, uint256 word) = _ask(abi.encodePacked(publicKey, message, signature));
        return answered && word == 1;
    }

    /// @notice Whether this chain has the verifier: it answers, and it says no to what is not a signature.
    function available() internal view returns (bool) {
        (bool first, uint256 empty) = _ask("");
        (bool second, uint256 zeros) = _ask(new bytes(PUBLIC_KEY + 32 + SIGNATURE));
        return first && second && empty == 0 && zeros == 0;
    }

    function _ask(bytes memory input) private view returns (bool answered, uint256 word) {
        address verifier = VERIFIER;
        assembly ("memory-safe") {
            answered := staticcall(gas(), verifier, add(input, 32), mload(input), 0, 32)
            answered := and(answered, eq(returndatasize(), 32))
            word := mload(0)
        }
    }
}

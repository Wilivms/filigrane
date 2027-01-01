// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Takes the place of the ML-DSA verifier at 0x71 and of the SLH-DSA one at 0x72 on a local node, which has neither.
/// @dev IT PROVES NOTHING ABOUT THESE SIGNATURES. What it calls a signature is a hash that anyone can compute: keccak256 of
///      the key and the message, then zeros. It only lets the rest of the account be tested. The real verifiers are tested on
///      BSC testnet by scripts/src/postquantum.ts.
contract StandInVerifier {
    /// @dev Length of the key and the message, in an input of ML-DSA-65 and in one of SLH-DSA-SHA2-128s.
    uint256 private constant ML = 1952 + 32;
    uint256 private constant SLH = 32 + 32;

    fallback(bytes calldata input) external returns (bytes memory) {
        uint256 signed = input.length == ML + 3309 ? ML : input.length == SLH + 7856 ? SLH : 0;
        if (signed == 0) return abi.encode(0);
        bytes memory expected = abi.encodePacked(keccak256(input[:signed]), new bytes(input.length - signed - 32));
        return abi.encode(keccak256(input[signed:]) == keccak256(expected) ? 1 : 0);
    }
}

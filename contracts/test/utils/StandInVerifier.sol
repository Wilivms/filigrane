// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Takes the place of the ML-DSA verifier at 0x71 on a local node, which does not have it.
/// @dev IT PROVES NOTHING ABOUT ML-DSA. What it calls a signature is a hash that anyone can compute: keccak256 of the key
///      and the message, then zeros. It only lets the rest of the account be tested. The real verifier is tested on BSC
///      testnet by scripts/src/postquantum.ts.
contract StandInVerifier {
    fallback(bytes calldata input) external returns (bytes memory) {
        if (input.length != 5293) return abi.encode(0);
        bytes32 expected = keccak256(input[:1984]);
        return abi.encode(keccak256(input[1984:]) == keccak256(abi.encodePacked(expected, new bytes(3277))) ? 1 : 0);
    }
}

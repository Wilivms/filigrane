// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Verifier} from "./Verifier.sol";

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
        (bool answered, uint256 word) = Verifier.ask(VERIFIER, abi.encodePacked(publicKey, message, signature));
        return answered && word == 1;
    }

    function available() internal view returns (bool) {
        return Verifier.available(VERIFIER, PUBLIC_KEY + 32 + SIGNATURE);
    }
}

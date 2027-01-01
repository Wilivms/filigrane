// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Verifier} from "./Verifier.sol";

/// @title SLH-DSA-SHA2-128s signatures (FIPS 205), checked by the verifier that BNB Chain has at 0x72 since the Hooke
///        upgrade (BEP-736).
/// @dev Its security rests on a hash function alone, and not on the lattices of ML-DSA. Pure mode, empty context. Same
///      input and same answer as the verifier of ML-DSA: see MLDSA65.
library SLHDSA128s {
    address internal constant VERIFIER = address(0x72);
    uint256 internal constant PUBLIC_KEY = 32;
    uint256 internal constant SIGNATURE = 7856;

    function verify(bytes32 publicKey, bytes32 message, bytes calldata signature) internal view returns (bool) {
        if (signature.length != SIGNATURE) return false;
        (bool answered, uint256 word) = Verifier.ask(VERIFIER, abi.encodePacked(publicKey, message, signature));
        return answered && word == 1;
    }

    function available() internal view returns (bool) {
        return Verifier.available(VERIFIER, PUBLIC_KEY + 32 + SIGNATURE);
    }
}

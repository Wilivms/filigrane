// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

/// @title A large question to a node, made small
/// @notice Never deployed. The site gives this code to `eth_call` as if it were at an address, with a compressed question: the
///         node unpacks the question, asks the target and returns the answer as it is. Through the private connection a page
///         sends a few kilobytes a second, and the questions of the page are mostly zeros and repeated addresses.
/// @dev Data: the target, 20 bytes, then the parts. A byte below 128 announces that many bytes plus one, copied as they
///      are. A byte from 128 announces a copy of (byte - 124) bytes already written, that start `distance` bytes back.
///      `distance` takes two bytes. The compressor is app/src/pack.ts. A wrong input only spoils the answer of its sender.
contract PackedCall {
    fallback() external {
        assembly ("memory-safe") {
            let start := mload(0x40)
            let to := start
            for { let from := 20 } lt(from, calldatasize()) {} {
                let token := byte(0, calldataload(from))
                from := add(from, 1)
                switch lt(token, 128)
                case 1 {
                    let size := add(token, 1)
                    calldatacopy(to, from, size)
                    to := add(to, size)
                    from := add(from, size)
                }
                default {
                    let source := sub(to, shr(240, calldataload(from)))
                    from := add(from, 2)
                    for { let last := add(to, sub(token, 124)) } lt(to, last) {} {
                        mstore8(to, byte(0, mload(source)))
                        to := add(to, 1)
                        source := add(source, 1)
                    }
                }
            }
            let ok := call(gas(), shr(96, calldataload(0)), 0, start, sub(to, start), 0, 0)
            returndatacopy(start, 0, returndatasize())
            if iszero(ok) { revert(start, returndatasize()) }
            return(start, returndatasize())
        }
    }
}

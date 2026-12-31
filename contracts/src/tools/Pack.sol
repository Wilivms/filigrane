// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity 0.8.27;

/// @title Smaller answers for the private connection
/// @notice Nym's tunnel does not carry compressed answers: it always asks servers for plain ones. An answer of the chain is
///         mostly zeros and repeated addresses, so the code of the question packs it before it leaves the node.
/// @dev The format is the one of PackedCall.sol. The other side is `unpack` in app/src/pack.ts.
library Pack {
    function pack(bytes memory data) internal pure returns (bytes memory out) {
        assembly ("memory-safe") {
            // Where each group of four bytes was last seen, found by a hash of 13 bits. The table is not cleaned first: what
            // it holds is only believed after a check.
            let table := mload(0x40)
            out := add(table, 0x40000)
            let to := add(out, 32)
            let from := add(data, 32)
            let first := from
            let kept := from
            let end := add(from, mload(data))

            /// Writes the bytes from `start` to `last` as they are, by 128 at most.
            function plain(at, start, last) -> next {
                for {} lt(start, last) {} {
                    let size := sub(last, start)
                    if gt(size, 128) { size := 128 }
                    mstore8(at, sub(size, 1))
                    mcopy(add(at, 1), start, size)
                    at := add(at, add(size, 1))
                    start := add(start, size)
                }
                next := at
            }

            for {} iszero(gt(add(from, 4), end)) {} {
                let group := shr(224, mload(from))
                let slot := add(table, and(shr(14, mul(group, 0x9E3779B1)), 0x3ffe0))
                let seen := mload(slot)
                mstore(slot, from)
                let size := 0
                if and(and(iszero(lt(seen, first)), lt(seen, from)), lt(sub(from, seen), 0x10000)) {
                    if eq(shr(224, mload(seen)), group) {
                        let most := sub(end, from)
                        if gt(most, 131) { most := 131 }
                        for {} lt(size, most) { size := add(size, 32) } {
                            let gap := xor(mload(add(from, size)), mload(add(seen, size)))
                            if gap {
                                for {} iszero(byte(0, gap)) { gap := shl(8, gap) } { size := add(size, 1) }
                                break
                            }
                        }
                        if gt(size, most) { size := most }
                    }
                }
                switch size
                case 0 { from := add(from, 1) }
                default {
                    to := plain(to, kept, from)
                    mstore(to, shl(232, or(shl(16, add(size, 124)), sub(from, seen))))
                    to := add(to, 3)
                    from := add(from, size)
                    kept := from
                }
            }
            to := plain(to, kept, end)
            mstore(out, sub(to, add(out, 32)))
            mstore(0x40, and(add(to, 63), not(31)))
        }
    }
}

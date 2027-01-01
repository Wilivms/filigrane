// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @dev What the last transaction really sent: the call itself, or the signed order that holds it. A signature is random, and
///      each of its bytes costs 4 gas if it is zero and 16 if not. A test that compares gas has to take that away.
abstract contract Carried {
    bytes internal carried;
}

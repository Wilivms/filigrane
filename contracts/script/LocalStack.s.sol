// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";

/// @notice Writes the cleartext test version of the Zama Protocol onto a local anvil node (chain 31337), so that the
///         scripts can be tried without a testnet. It sends no transaction and does nothing on a real chain.
contract LocalStack is TestFhevm {
    function run() external {
        fhevm.createSelectFork(getFhevmChain("anvil"));
        require(block.chainid == 31337, "local node only");
    }
}

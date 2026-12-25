// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IPriceFeed} from "../../src/interfaces/IPriceFeed.sol";

/// @dev Price feed that follows the clock until it is frozen or broken.
contract MockFeed is IPriceFeed {
    uint8 public immutable decimals;
    int256 public answer;
    uint256 public frozenAt;
    bool public broken;

    constructor(uint8 decimals_, int256 answer_) {
        decimals = decimals_;
        answer = answer_;
    }

    function set(int256 answer_) external {
        answer = answer_;
    }

    function freeze(uint256 at) external {
        frozenAt = at;
    }

    function setBroken(bool broken_) external {
        broken = broken_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!broken, "broken");
        uint256 at = frozenAt == 0 ? block.timestamp : frozenAt;
        return (1, answer, at, at, 1);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IPriceFeed} from "../interfaces/IPriceFeed.sol";

/// @title A real Chainlink feed with a public, adjustable price shock. Testnet demo only.
/// @notice At 10000 it returns the exact Chainlink answer. At 6500 it returns 65% of it, to show a crash.
contract ShockFeed is IPriceFeed {
    IPriceFeed public immutable source;
    address public immutable operator;
    uint256 public shockBps = 10_000;

    event ShockSet(uint256 shockBps);

    error NotOperator();
    error InvalidShock();

    constructor(IPriceFeed source_, address operator_) {
        require(block.chainid != 56, "testnet only");
        source = source_;
        operator = operator_;
    }

    function setShock(uint256 bps) external {
        require(msg.sender == operator, NotOperator());
        require(bps > 0 && bps <= 20_000, InvalidShock());
        shockBps = bps;
        emit ShockSet(bps);
    }

    function decimals() external view returns (uint8) {
        return source.decimals();
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        (uint80 round, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredIn) =
            source.latestRoundData();
        return (round, answer * int256(shockBps) / 10_000, startedAt, updatedAt, answeredIn);
    }
}

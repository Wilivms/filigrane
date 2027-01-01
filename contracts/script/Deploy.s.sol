// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Script} from "forge-std/Script.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {FiligraneFactory} from "../src/FiligraneFactory.sol";
import {IPriceFeed} from "../src/interfaces/IPriceFeed.sol";
import {ShockFeed} from "../src/testnet/ShockFeed.sol";
import {TestAsset} from "../src/testnet/TestAsset.sol";
import {AssetConfig, Delays} from "../src/VaultTypes.sol";
import {MockFeed} from "../test/utils/MockFeed.sol";

/// @notice Deploys two factories that share the same libraries, cash and collateral tokens:
///         - standard: raw Chainlink feeds and realistic delays;
///         - demo: the same feeds behind a public price shock, and delays of a few minutes.
/// @dev Runs on BSC testnet (97) and on a local node (31337). Refuses any other chain.
contract Deploy is Script {
    // Zama's confidential test dollar, from docs.zama.org/protocol/addresses/testnet/apps
    address private constant CUSDC_MOCK = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    // Chainlink on BSC testnet, from docs.chain.link/data-feeds/price-feeds/addresses
    address private constant BTC_USD = 0x5741306c21795FdCBb9b265Ea0255F499DFe515C;
    address private constant ETH_USD = 0x143db3CEEfbdfe5631aDD3E50f7614B6ba708BA7;
    address private constant BNB_USD = 0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526;

    function run() external {
        require(block.chainid == 97 || block.chainid == 31337, "testnet only");
        uint256 key = vm.deriveKey(vm.envString("TESTNET_MNEMONIC"), 0);
        vm.startBroadcast(key);

        IERC7984 cash = IERC7984(CUSDC_MOCK);
        IPriceFeed[3] memory feeds = [IPriceFeed(BTC_USD), IPriceFeed(ETH_USD), IPriceFeed(BNB_USD)];
        if (block.chainid == 31337) {
            cash = new TestAsset("Local Confidential USD", "cUSD", 6);
            feeds = [
                IPriceFeed(new MockFeed(8, 50_000e8)),
                IPriceFeed(new MockFeed(8, 1_500e8)),
                IPriceFeed(new MockFeed(8, 460e8))
            ];
        } else {
            require(IERC7984ERC20Wrapper(CUSDC_MOCK).underlying() != address(0), "cUSDCMock not found");
        }
        IERC7984[3] memory tokens = [
            IERC7984(new TestAsset("Filigrane Test Confidential BTC", "ftcBTC", 8)),
            IERC7984(new TestAsset("Filigrane Test Confidential ETH", "ftcETH", 6)),
            IERC7984(new TestAsset("Filigrane Test Confidential BNB", "ftcBNB", 6))
        ];

        new FiligraneFactory(cash, _assets(tokens, feeds), standardDelays());
        for (uint256 i; i < 3; i++) {
            feeds[i] = new ShockFeed(feeds[i], vm.addr(key));
        }
        new FiligraneFactory(cash, _assets(tokens, feeds), demoDelays());
        vm.stopBroadcast();
    }

    function standardDelays() public pure returns (Delays memory) {
        return Delays({
            vote: 1 days,
            voteCooldown: 30 days,
            grace: 1 days,
            alarmWindow: 2 days,
            bidding: 6 hours,
            proofWindow: 1 hours,
            declaration: 30 days
        });
    }

    function demoDelays() public pure returns (Delays memory) {
        return Delays({
            vote: 10 minutes, // it ends as soon as everyone has voted: the rest is for slow connections, as through Nym
            voteCooldown: 5 minutes,
            grace: 3 minutes,
            alarmWindow: 1 days,
            bidding: 5 minutes,
            proofWindow: 1 hours,
            declaration: 30 days
        });
    }

    /// @dev First tier: what each asset was still worth after its worst 48 hours, 99.9% of the time, since June 2021
    ///      (research/backtest.py). That covers the grace period and a sale. The next tiers are a judgement: larger
    ///      positions take longer to sell.
    function _assets(IERC7984[3] memory tokens, IPriceFeed[3] memory feeds)
        private
        pure
        returns (AssetConfig[3] memory a)
    {
        uint32 maxAge = 25 hours;
        a[0] = AssetConfig(tokens[0], feeds[0], maxAge, [uint64(20e8), 60e8, 200e8], [80, 60, 30], 0);
        a[1] = AssetConfig(tokens[1], feeds[1], maxAge, [uint64(600e6), 1_800e6, 6_000e6], [75, 50, 20], 0);
        a[2] = AssetConfig(tokens[2], feeds[2], maxAge, [uint64(2_000e6), 6_000e6, 20_000e6], [75, 45, 15], 0);
    }
}

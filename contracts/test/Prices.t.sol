// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev Far more than a faucet gives.
contract PlentyAsset is TestAsset {
    constructor(address to) TestAsset("Plenty", "PLT", 6) {
        _mint(to, FHE.asEuint64(type(uint64).max));
    }
}

/// @dev Price feeds: decimals, staleness, and what still works when a feed stops.
contract PricesTest is VaultTest {
    function _stop(uint256 i) internal {
        feeds[i].freeze(block.timestamp);
        vm.warp(block.timestamp + 1 days + 1);
    }

    function test_decimals_are_normalised() public {
        (uint128 price, bool fresh) = vault.priceOf(0);
        assertEq(price, 1e9);
        assertTrue(fresh);
        // 1 BTC with 8 decimals at 49,459.94: 494.5994 cash units per asset unit.
        AssetConfig[3] memory a = _assets();
        a[0].token = new TestAsset("BTC", "BTC", 8);
        a[0].feed = new MockFeed(8, 4_945_994_221_140);
        a[1].token = new TestAsset("ETH", "ETH", 6);
        a[1].feed = new MockFeed(18, 1_564.5e18);
        FiligraneFactory f = new FiligraneFactory(cash, a, _delays());
        FiligraneVault v = FiligraneVault(f.createVault(false));
        (price,) = v.priceOf(0);
        assertEq(price, 494_599_422_114);
        (price,) = v.priceOf(1);
        assertEq(price, 1_564.5e9);
    }

    function test_new_risk_ignores_a_stopped_asset() public {
        _stop(0);
        assertEq(_outcome(_lend(L1, 160 * M + 1)), NOT_COVERED); // two assets left: 160
        assertEq(_outcome(_lend(L1, 160 * M)), DONE);
        assertEq(_outcome(_withdraw(1, 1)), NOT_COVERED);
        assertEq(_outcome(_withdraw(0, 100 * M)), DONE); // it counted for nothing
    }

    function test_collateral_is_never_trapped_without_debt() public {
        for (uint256 i; i < 3; i++) {
            feeds[i].setBroken(true);
        }
        for (uint8 i; i < 3; i++) {
            assertEq(_outcome(_withdraw(i, 100 * M)), DONE);
        }
    }

    function test_no_outside_loan_on_a_stopped_asset() public {
        uint256 id = _propose(Rank.Junior, X1, 0, uint40(block.timestamp + 60 days), 0);
        _stop(0);
        (externalEuint64 h, bytes memory p) = _enc(X1, M);
        _fails(IVaultErrors.StalePrice.selector, X1, abi.encodeCall(vault.register, (id, h, p)));
    }

    function test_no_shortfall_on_an_old_price() public {
        _twoLoans();
        _setPrice(45);
        _stop(1);
        bytes memory check = abi.encodeCall(vault.checkCoverage, ());
        _fails(IVaultErrors.StalePrice.selector, L1, check);
        feeds[1].freeze(0); // it answers again
        _send("checkCoverage", L1, check);
        _stop(1); // and stops for as long as the grace period
        _fails(IVaultErrors.StalePrice.selector, L1, abi.encodeCall(vault.confirmShortfall, ()));
    }

    function test_repayment_and_due_dates_work_without_prices() public {
        _twoLoans();
        for (uint256 i; i < 3; i++) {
            feeds[i].setBroken(true);
        }
        assertEq(_outcome(_repay(Rank.Senior, L1, ALL)), DONE);
        assertTrue(_declareOverdue(Rank.Senior, L2));
        assertFalse(_inPart()); // without prices, nobody can tell that a part is enough
        _sell(250 * M, 245 * M); // minimum from the last known price
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    /// If a feed dies high while the asset is worthless, the minimum keeps falling until someone buys.
    function test_a_dead_feed_cannot_block_the_sale() public {
        _twoLoans();
        _setPrice(45);
        assertTrue(_declareShortfall());
        for (uint256 i; i < 3; i++) {
            feeds[i].setBroken(true);
        }
        for (uint256 i; i < 8; i++) {
            _tallyBids();
        }
        (,,, uint256 minimum,,,,) = vault.sale();
        assertEq(minimum, 62); // 0.62% of 135 = 0.84
        _sell(1 * M, 2 * M);
        assertEq(uint256(vault.state()), uint256(State.Settled));
    }

    function test_bad_answers_are_never_fresh() public {
        int256[2] memory bad = [int256(0), -1];
        for (uint256 i; i < 2; i++) {
            feeds[0].set(bad[i]);
            (uint128 price, bool fresh) = vault.priceOf(0);
            assertFalse(fresh);
            assertEq(price, 1e9); // last valid price
        }
        feeds[0].set(1e8);
        feeds[0].freeze(block.timestamp + 1); // from the future
        (, bool ok) = vault.priceOf(0);
        assertFalse(ok);
    }

    /// `try` does not catch these two: the call must be made by hand.
    function test_a_feed_that_disappears_does_not_lock_the_vault() public {
        _lend(L1, 10 * M);
        bytes[2] memory code = [bytes(""), hex"60206000f3"]; // no code, then an answer of 32 bytes only
        for (uint256 i; i < 2; i++) {
            vm.etch(address(feeds[0]), code[i]);
            (uint128 price, bool fresh) = vault.priceOf(0);
            assertFalse(fresh);
            assertEq(price, 1e9);
            assertEq(_outcome(_repay(Rank.Senior, L1, M)), DONE);
        }
    }

    function test_bad_settings_are_refused() public {
        AssetConfig[3] memory a = _assets();
        a[0].ltv = [50, 80, 20];
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].tiers = [200 * M, 100 * M, 800 * M];
        _expectBadConfig(a, _delays());
        // Two steps can be one, and the last one can be as high as the limit.
        a[0].tiers = [100 * M, 200 * M, 200 * M];
        new FiligraneFactory(cash, a, _delays()).createVault(false);
        a[0].tiers = [100 * M, 100 * M, 1e15];
        new FiligraneFactory(cash, a, _delays()).createVault(false);
        a[0].tiers[2]++;
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].tiers[0] = 0;
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].tiers = [100 * M, 300 * M, 200 * M];
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].floor = 1e15;
        new FiligraneFactory(cash, a, _delays()).createVault(false);
        a[0].floor++;
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].maxAge = 0;
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].token = TestAsset(address(0));
        _expectBadConfig(a, _delays());
        a = _assets();
        a[0].ltv = [60, 60, 60];
        new FiligraneFactory(cash, a, _delays()).createVault(false);
        a[0].ltv = [60, 50, 51];
        _expectBadConfig(a, _delays());
        a[0].ltv = [100, 50, 50];
        _expectBadConfig(a, _delays());
        a[0].ltv = [99, 50, 50];
        new FiligraneFactory(cash, a, _delays()).createVault(false);
        a = _assets();
        a[1].token = a[0].token;
        _expectBadConfig(a, _delays());
        a = _assets();
        a[2].token = cash;
        _expectBadConfig(a, _delays());
        a = _assets();
        feeds[2].setBroken(true);
        _expectBadConfig(a, _delays());
        feeds[2].setBroken(false);
        // Every delay is needed, except the one between two requests of an exception.
        for (uint256 i; i < 6; i++) {
            Delays memory d = _delays();
            if (i == 0) d.vote = 0;
            if (i == 1) d.grace = 0;
            if (i == 2) d.alarmWindow = 0;
            if (i == 3) d.bidding = 0;
            if (i == 4) d.proofWindow = 0;
            if (i == 5) d.declaration = 0;
            _expectBadConfig(a, d);
        }
        vm.expectRevert(IVaultErrors.InvalidConfig.selector);
        new FiligraneVault(address(0), cash, a, _delays(), false);
        vm.expectRevert(IVaultErrors.InvalidConfig.selector);
        new FiligraneVault(FUND, IERC7984(address(0)), a, _delays(), false);
    }

    /// @dev Before its first deposit a fund can already read its books: they say zero.
    function test_the_books_of_a_new_vault_can_be_read_by_its_fund() public {
        vm.prank(OUTSIDER);
        FiligraneVault fresh = FiligraneVault(factory.createVault(false));
        (euint64[3] memory held,, euint64[3] memory debt, euint64 cure) = fresh.books();
        for (uint256 i; i < 3; i++) {
            assertTrue(_acl().persistAllowed(euint64.unwrap(held[i]), OUTSIDER));
            assertTrue(_acl().persistAllowed(euint64.unwrap(debt[i]), OUTSIDER));
            assertEq(_clear(held[i]), 0);
            assertEq(_clear(debt[i]), 0);
        }
        assertTrue(_acl().persistAllowed(euint64.unwrap(cure), OUTSIDER));
        assertEq(_clear(cure), 0);
    }

    function _expectBadConfig(AssetConfig[3] memory a, Delays memory d) internal {
        FiligraneFactory f = new FiligraneFactory(cash, a, d);
        vm.expectRevert(IVaultErrors.InvalidConfig.selector);
        f.createVault(false);
    }

    function test_one_vault_per_borrower() public {
        assertEq(factory.vaultOf(FUND), address(vault));
        vm.prank(FUND);
        vm.expectRevert(abi.encodeWithSelector(FiligraneFactory.VaultExists.selector, address(vault)));
        factory.createVault(false);
        vm.prank(OUTSIDER);
        address other = factory.createVault(false);
        assertEq(FiligraneVault(other).borrower(), OUTSIDER);
        assertEq(factory.vaults().length, 2);
    }

    // ---------------------------------------------------------------- to the second, and to the unit

    /// @dev A vault with other settings, and its first collateral.
    function _another(AssetConfig[3] memory a) private {
        FiligraneFactory f = new FiligraneFactory(cash, a, _delays());
        vm.prank(FUND);
        vault = FiligraneVault(f.createVault(true));
        address[2] memory people = [FUND, L1];
        for (uint256 i; i < 2; i++) {
            _fund(people[i], 1000 * M);
        }
    }

    /// @dev A vault holds up to 2^62 units of an asset, in one deposit or in several, and not one more.
    function test_the_most_collateral_to_the_unit() public {
        PlentyAsset plenty = new PlentyAsset(FUND);
        AssetConfig[3] memory a = _assets();
        a[0].token = plenty;
        _another(a);
        vm.prank(FUND);
        plenty.setOperator(address(vault), type(uint48).max);
        uint256 snapshot = vm.snapshotState();
        assertEq(_outcome(_deposit(0, MAX_COLLATERAL + 1)), UNAVAILABLE);
        assertEq(_outcome(_deposit(0, MAX_COLLATERAL)), DONE);
        assertEq(_outcome(_deposit(0, 1)), UNAVAILABLE);
        assertEq(_held(0), MAX_COLLATERAL);
        vm.revertToState(snapshot);
        assertEq(_outcome(_deposit(0, MAX_COLLATERAL - 1)), DONE);
        assertEq(_outcome(_deposit(0, 2)), UNAVAILABLE);
        assertEq(_outcome(_deposit(0, 1)), DONE);
        assertEq(_held(0), MAX_COLLATERAL);
    }

    function test_a_price_is_fresh_until_its_last_second() public {
        feeds[0].freeze(block.timestamp);
        vm.warp(block.timestamp + 1 days);
        (, bool fresh) = vault.priceOf(0);
        assertTrue(fresh);
        vm.warp(block.timestamp + 1);
        (, fresh) = vault.priceOf(0);
        assertFalse(fresh);
    }

    /// @dev A late loan waits for a feed that has just stopped, and for that time only.
    function test_how_long_a_late_loan_waits_for_a_feed() public {
        _lend(L1, 60 * M);
        vm.warp(vault.overdueFrom(Rank.Senior, L1));
        bytes memory confirm = abi.encodeCall(vault.confirmOverdue, (Rank.Senior));
        uint256 age = 1 days;
        uint256 wait = vault.delays().alarmWindow;
        uint256 snapshot = vm.snapshotState();
        uint256[2] memory waits = [age + 1, age + wait];
        for (uint256 i; i < 2; i++) {
            feeds[0].freeze(block.timestamp - waits[i]);
            _fails(IVaultErrors.StalePrice.selector, L1, confirm);
        }
        uint256[2] memory goes = [age, age + wait + 1];
        for (uint256 i; i < 2; i++) {
            vm.revertToState(snapshot);
            feeds[0].freeze(block.timestamp - goes[i]);
            _send("confirmOverdue", L1, confirm);
        }
    }

    /// @dev The price read when the vault opens counts as seen: a feed that disappears at once has just stopped, like any other.
    function test_a_feed_that_disappears_after_the_first_second() public {
        _another(_assets());
        _deposit(1, 100 * M);
        feeds[0].setBroken(true);
        _lendAt(L1, 10 * M, 0, uint40(block.timestamp + 1 hours));
        vm.warp(vault.overdueFrom(Rank.Senior, L1));
        _fails(IVaultErrors.StalePrice.selector, L1, abi.encodeCall(vault.confirmOverdue, (Rank.Senior)));
    }

    /// @dev The first units of an asset can count as already sold elsewhere: the vault starts at the second step, 50%.
    function test_the_floor_of_an_asset_counts() public {
        AssetConfig[3] memory a = _assets();
        a[0].floor = 100 * M;
        _another(a);
        _deposit(0, 100 * M);
        assertEq(_outcome(_lend(L1, 50 * M + 1)), NOT_COVERED);
        assertEq(_outcome(_lend(L1, 50 * M)), DONE);
    }

    function test_the_highest_and_the_lowest_answers() public {
        feeds[0].set(int256(uint256(type(uint128).max)));
        (uint128 price, bool fresh) = vault.priceOf(0);
        assertEq(price, 1 << 60);
        assertTrue(fresh);
        feeds[0].set(int256(uint256(type(uint128).max)) + 1);
        (price, fresh) = vault.priceOf(0);
        assertEq(price, 1e9); // the last good one
        assertFalse(fresh);
        // So low that it is zero in the units of the vault.
        AssetConfig[3] memory a = _assets();
        MockFeed feed = new MockFeed(18, 1e18);
        a[0].feed = feed;
        _another(a);
        feed.set(1);
        (price, fresh) = vault.priceOf(0);
        assertEq(price, 1e9);
        assertFalse(fresh);
    }
}

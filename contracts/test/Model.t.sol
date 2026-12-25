// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {console2} from "forge-std/console2.sol";
import "./utils/VaultTest.sol";

/// @dev A plain-number copy of the vault, written from docs/SPEC.md and not from the contracts. Random sequences run on
///      both, and every balance is compared after each step.
contract ModelTest is VaultTest {
    struct Loan {
        uint256 claim;
        uint256 reserve;
        uint256 outside;
        bool open;
        uint8 asset;
    }

    address[2] internal S = [L1, L2];
    address[3] internal J = [X1, X2, X3];
    uint256[3] internal held;
    uint256[3] internal outside;
    uint256 internal price = 100; // percent
    uint256 internal cure;
    uint256 internal seniorDebt;
    uint256 internal juniorDebt;
    uint256 internal reserveCash;
    mapping(address => Loan) internal loans;
    mapping(address => uint256) internal wallet;
    uint256[13] internal accepted;
    uint256[13] internal refused;

    // ---------------------------------------------------------------- the model

    /// @dev Marginal haircut: 80% up to 100, 50% up to 200, 20% up to 800, in units x 100.
    function _haircut(uint256 x) internal pure returns (uint256) {
        return 30 * Math.min(x, 100 * M) + 30 * Math.min(x, 200 * M) + 20 * Math.min(x, 800 * M);
    }

    /// @dev Cash x 10,000.
    function _value(uint256[3] memory h, uint256[3] memory o) internal view returns (uint256 v) {
        for (uint256 i; i < 3; i++) {
            v += (_haircut(o[i] + h[i]) - _haircut(o[i])) * price;
        }
    }

    function _ok(uint256[3] memory h, uint256[3] memory o, uint256 cash_, uint256 debt_) internal view returns (bool) {
        return _value(h, o) + cash_ * 10_000 >= debt_ * 10_000;
    }

    /// @dev Outside units bought with this cash. The contract rounds up by less than 1/32768.
    function _units(uint256 x) internal view returns (uint256) {
        uint256 p = price * 1e7;
        uint256 shift = Math.log2((p << 16) / 1e9);
        return Math.min((x * Math.min(Math.ceilDiv(1e9 << shift, p), 65536)) >> shift, 800 * M);
    }

    function _expect(uint256 op, uint256 id, bool covered, bool available) internal returns (bool done) {
        done = covered && available;
        assertEq(_outcome(id), !covered ? NOT_COVERED : available ? DONE : UNAVAILABLE, "outcome");
        done ? accepted[op]++ : refused[op]++;
    }

    // ---------------------------------------------------------------- random sequences

    function _start() internal {
        address[6] memory all = [FUND, L1, L2, X1, X2, X3];
        for (uint256 i; i < 6; i++) {
            wallet[all[i]] = 1000 * M;
        }
        held = [uint256(100 * M), 100 * M, 100 * M];
    }

    function _reset() internal {
        setUp();
        for (uint256 i; i < 5; i++) {
            delete loans[i < 2 ? S[i] : J[i - 2]];
        }
        delete outside;
        (price, cure, seniorDebt, juniorDebt, reserveCash) = (100, 0, 0, 0, 0);
    }

    function _step(uint256 g) internal {
        uint256 op = g % 13;
        uint64 x = uint64((g >> 16) % (170 * M)) + 1;
        uint8 i = uint8((g >> 90) % 3);
        uint64 bps = uint64((g >> 60) % 2100);
        address s = S[(g >> 100) % 2];
        address j = J[(g >> 110) % 3];
        if (op < 2) _doLend(op, s, x, bps);
        else if (op < 4) _doRegister(op, j, i, x, bps);
        else if (op == 4) _doWithdraw(i, x);
        else if (op == 5) _doRepaySenior(s, x / 2);
        else if (op == 6) _doRepayJunior(j, (g >> 200) % 2 == 0 ? ALL : x);
        else if (op == 7) _doRelease(j);
        else if (op == 8) _doDeposit(i, x / 5);
        else if (op == 9) _doAddCash(x / 4);
        else if (op == 10) _doWithdrawCash(x / 4);
        else if (op == 11) _doResale(j, J[((g >> 110) % 3 + 1 + (g >> 120) % 2) % 3], x / 3);
        else _doPrice(15 + (g >> 130) % 110);
    }

    function _doLend(uint256 op, address who, uint64 x, uint64 bps) internal {
        uint256 interest = uint256(x) * Math.min(bps, 2000) / 10_000;
        bool covered = _ok(held, outside, cure, seniorDebt + x + interest);
        if (!_expect(op, _lendAt(who, x, bps, due), covered, x <= wallet[who])) return;
        loans[who].claim += x + interest;
        seniorDebt += x + interest;
        wallet[who] -= x;
        wallet[FUND] += x;
    }

    function _doRegister(uint256 op, address who, uint8 i, uint64 x, uint64 bps) internal {
        Loan storage l = loans[who];
        if (l.open) i = l.asset; // one asset per position
        (l.open, l.asset) = (true, i);
        uint256[3] memory o = outside;
        o[i] += _units(x);
        uint256 id = _registerAt(who, i, x, bps, due);
        if (!_expect(op, id, _ok(held, o, cure, seniorDebt), x <= wallet[who])) return;
        uint256 kept = x / 5;
        uint256 claim = (x - kept) + (x - kept) * Math.min(bps, 2000) / 10_000;
        l.outside += o[i] - outside[i];
        outside = o;
        l.claim += claim;
        l.reserve += kept;
        juniorDebt += claim;
        reserveCash += kept;
        wallet[who] -= x;
        wallet[FUND] += x - kept;
    }

    function _doWithdraw(uint8 i, uint64 x) internal {
        uint256[3] memory h = held;
        if (x <= h[i]) h[i] -= x;
        if (_expect(4, _withdraw(i, x), _ok(h, outside, cure, seniorDebt), x <= held[i])) held = h;
    }

    function _doRepaySenior(address who, uint64 x) internal {
        uint256 y = Math.min(x, loans[who].claim);
        bool covered = _ok(held, outside, cure, seniorDebt - y);
        if (!vault.position(Rank.Senior, who).admitted) return;
        if (!_expect(5, _repay(Rank.Senior, who, x), covered, y <= wallet[FUND])) return;
        loans[who].claim -= y;
        seniorDebt -= y;
        wallet[FUND] -= y;
        wallet[who] += y;
    }

    function _doRepayJunior(address who, uint64 x) internal {
        if (!vault.position(Rank.Junior, who).admitted) return;
        uint256 y = Math.min(x, loans[who].claim);
        bool covered = _ok(held, outside, cure, seniorDebt);
        if (!_expect(6, _repay(Rank.Junior, who, x), covered, y <= wallet[FUND])) return;
        loans[who].claim -= y;
        juniorDebt -= y;
        wallet[FUND] -= y;
        wallet[who] += y;
    }

    function _doRelease(address who) internal {
        if (!vault.position(Rank.Junior, who).admitted) return;
        Loan storage l = loans[who];
        bool repaid = l.claim == 0;
        bool covered = _ok(held, outside, cure, seniorDebt);
        if (_expect(7, _release(who), covered || !repaid, repaid)) {
            wallet[who] += l.reserve;
            reserveCash -= l.reserve;
            l.reserve = 0;
        }
        if (repaid) {
            outside[l.asset] -= l.outside;
            l.outside = 0;
        }
    }

    function _doDeposit(uint8 i, uint64 x) internal {
        bool available = x <= 1000 * M - held[i];
        if (_expect(8, _deposit(i, x), true, available)) held[i] += x;
    }

    function _doAddCash(uint64 x) internal {
        if (!_expect(9, _addCash(x), true, x <= wallet[FUND])) return;
        cure += x;
        wallet[FUND] -= x;
    }

    function _doWithdrawCash(uint64 x) internal {
        uint256 left = x <= cure ? cure - x : cure;
        if (!_expect(10, _withdrawCash(x), _ok(held, outside, left, seniorDebt), x <= cure)) return;
        cure -= x;
        wallet[FUND] += x;
    }

    function _doResale(address seller, address buyer, uint64 cost) internal {
        Loan storage a = loans[seller];
        Loan storage b = loans[buyer];
        if (seller == buyer || !vault.position(Rank.Junior, seller).admitted) return;
        if (!a.open || (b.open && b.asset != a.asset)) return;
        _offer(seller, buyer, cost);
        uint64 least = uint64(cost) * 9 / 10;
        bool fair = a.claim + a.reserve >= least;
        (b.open, b.asset) = (true, a.asset);
        if (!_expect(11, _buy(buyer, seller, cost, least), fair, cost <= wallet[buyer])) return;
        wallet[buyer] -= cost;
        wallet[seller] += cost;
        (b.claim, b.reserve, b.outside) = (b.claim + a.claim, b.reserve + a.reserve, b.outside + a.outside);
        (a.claim, a.reserve, a.outside) = (0, 0, 0);
    }

    function _doPrice(uint256 p) internal {
        price = p;
        _setPrice(int256(p));
        bool holds = _ok(held, outside, cure + reserveCash, seniorDebt);
        assertEq(_holds(), holds, "coverage");
        holds ? accepted[12]++ : refused[12]++;
    }

    function _compare() internal {
        for (uint256 k; k < 2; k++) {
            assertEq(_claim(Rank.Senior, S[k]), loans[S[k]].claim, "senior claim");
            assertEq(_cashOf(S[k]), wallet[S[k]], "senior cash");
        }
        for (uint256 k; k < 3; k++) {
            assertEq(_claim(Rank.Junior, J[k]), loans[J[k]].claim, "junior claim");
            assertEq(_reserveOf(J[k]), loans[J[k]].reserve, "reserve");
            assertEq(_cashOf(J[k]), wallet[J[k]], "junior cash");
            assertEq(_held(uint8(k)), held[k], "collateral");
            assertEq(_clear(tokens[k].confidentialBalanceOf(address(vault))), held[k], "tokens held");
        }
        (, euint64[3] memory o,,) = vault.books();
        for (uint256 k; k < 3; k++) {
            assertEq(_clear(o[k]), outside[k], "outside");
        }
        assertEq(_debt(Rank.Senior), seniorDebt, "senior total");
        assertEq(_debt(Rank.Junior), juniorDebt, "junior total");
        assertEq(_debt(Rank.Reserve), reserveCash, "reserve total");
        assertEq(_cure(), cure, "cure cash");
        assertEq(_cashOf(FUND), wallet[FUND], "borrower cash");
        assertEq(_cashOf(address(vault)), reserveCash + cure, "vault cash"); // rule 6
    }

    /// forge-config: default.fuzz.runs = 128
    function testFuzz_random_life_matches_the_model(uint256 seed) public {
        _start();
        for (uint256 n; n < 16; n++) {
            seed = uint256(keccak256(abi.encode(seed)));
            _step(seed);
            _compare();
        }
    }

    /// @dev A random life, a crash, then the whole default flow, compared to the payout order of the spec.
    /// forge-config: default.fuzz.runs = 128
    function testFuzz_random_default_matches_the_model(uint256 seed) public {
        _start();
        _doLend(0, L1, 60 * M, 500);
        _doRegister(2, X1, 0, 40 * M, 700);
        for (uint256 n; n < 7; n++) {
            seed = uint256(keccak256(abi.encode(seed)));
            _step(seed);
        }
        _doLend(1, L2, 5 * M, 0);
        _compare();
        if (seniorDebt == 0) return;
        _doPrice(1 + seed % 60);
        bool short = !_ok(held, outside, cure + reserveCash, seniorDebt);
        assertEq(_declareShortfall(), short, "default only when short");
        if (!short) return;

        uint256 market;
        for (uint256 i; i < 3; i++) {
            market += held[i] * price;
        }
        uint64[2] memory offers = [uint64((seed >> 8) % (market / 80 + 2)), uint64((seed >> 72) % (market / 80 + 2))];
        uint256 best;
        for (uint256 k; k < 2; k++) {
            address b = k == 0 ? B1 : B2;
            _invite(L1, b);
            bool enough = uint256(offers[k]) * 10_000 >= market * 80;
            assertEq(_outcome(_bid(b, offers[k])), enough ? DONE : NOT_COVERED, "minimum bid");
            if (enough) best = Math.max(best, offers[k]);
        }
        _tallyBids();
        _settle();
        if (best == 0) {
            assertEq(uint256(vault.state()), uint256(State.ForSale), "new round");
            assertEq(_cashOf(B1) + _cashOf(B2), 2000 * M);
            return;
        }
        _checkPayout(best);
    }

    function _checkPayout(uint256 best) internal {
        uint256 left = best + reserveCash + cure;
        uint256[3] memory owed = [seniorDebt, reserveCash, juniorDebt];
        uint256[3] memory paid;
        for (uint256 r; r < 3; r++) {
            paid[r] = Math.min(left, owed[r]);
            left -= paid[r];
        }
        _settleBid(1, B1);
        _settleBid(1, B2);
        assertEq(_cashOf(B1) + _cashOf(B2), 2000 * M - best, "only the best bid is paid");
        for (uint256 k; k < 2; k++) {
            if (!vault.position(Rank.Senior, S[k]).admitted) continue;
            _collect(Rank.Senior, S[k]);
            wallet[S[k]] += loans[S[k]].claim * paid[0] / owed[0];
            assertEq(_cashOf(S[k]), wallet[S[k]], "senior payout");
        }
        for (uint256 k; k < 3; k++) {
            Loan storage l = loans[J[k]];
            if (!vault.position(Rank.Junior, J[k]).admitted) continue;
            if (paid[1] > 0) {
                _collect(Rank.Reserve, J[k]);
                wallet[J[k]] += l.reserve * paid[1] / owed[1];
            }
            if (paid[2] > 0) {
                _collect(Rank.Junior, J[k]);
                wallet[J[k]] += l.claim * paid[2] / owed[2];
            }
            assertEq(_cashOf(J[k]), wallet[J[k]], "junior payout");
        }
        if (left > 0) _send("collectSurplus", FUND, abi.encodeCall(vault.collectSurplus, ()));
        assertEq(_cashOf(FUND), wallet[FUND] + left, "borrower comes last");
        assertLe(_cashOf(address(vault)), 8, "only rounding dust stays");
    }

    /// The fuzz test means little if it never reaches a branch: thirteen fixed lives, each with a crash, must accept and refuse each kind.
    function test_the_model_reaches_both_answers() public {
        uint256 seed = 2024;
        for (uint256 life; life < 13; life++) {
            if (life > 0) _reset();
            _start();
            for (uint256 n; n < 20; n++) {
                if (n == 10) _doPrice(20 + life * 4); // every life goes through a crash
                seed = uint256(keccak256(abi.encode(seed)));
                _step(seed);
            }
            _compare();
        }
        // Two numbers each for lending and registering, one for every other operation.
        for (uint256 op; op < 13; op += op < 4 ? 2 : 1) {
            uint256 yes = accepted[op] + (op < 4 ? accepted[op + 1] : 0);
            uint256 no = refused[op] + (op < 4 ? refused[op + 1] : 0);
            console2.log(op, yes, no);
            assertGt(yes, 0, vm.toString(op));
            if (op != 8 && op != 9) assertGt(no, 0, vm.toString(op)); // cash and collateral are rarely lacking
        }
    }
}

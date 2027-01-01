// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {console2} from "forge-std/console2.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev A plain-number copy of the vault, written from docs/SPEC.md and not from the contracts. Random sequences run on
///      both, and every balance is compared after each step: loans, resales, withdrawals, votes, declarations of outside
///      debt, silent checks, missed payments, partial sales and full sales, while time passes.
contract ModelTest is VaultTest {
    struct Loan {
        uint256 claim;
        uint256 reserve;
        uint256 outside;
        bool open;
        uint8 asset;
        uint256 due;
        bool served; // paid by a partial sale
    }

    struct Promise {
        uint256 debt;
        uint256 maximum;
        uint256 until;
    }

    struct Check {
        uint256 at;
        bool short;
    }

    address[4] internal S = [L1, L2, L3, L4];
    address[3] internal J = [X1, X2, X3];
    uint256[3] internal held;
    uint256[3] internal outside;
    uint256 internal price = 100; // percent
    uint256 internal cure;
    uint256 internal seniorDebt;
    uint256 internal juniorDebt;
    uint256 internal reserveCash;
    uint256 internal points;
    uint256 internal pointsUntil;
    uint256 internal nextVote;
    Check[4] internal checks;
    uint256 internal lastCheck;
    uint256 internal toldAt; // date of the last published answer
    bool internal toldShort;
    mapping(address => Loan) internal loans;
    mapping(address => Promise) internal promises;
    mapping(address => uint256) internal refusals; // on a shortfall
    mapping(address => uint256) internal lateRefusals; // on a missed payment
    uint256 internal frozen; // when the last sale froze the vault
    uint256 internal resume; // when late lenders can ask again after a partial sale
    mapping(address => uint256) internal wallet;

    uint256 internal constant OPS = 21;
    string[21] internal NAMES = [
        "lend",
        "",
        "register",
        "",
        "withdraw",
        "repay senior",
        "repay junior",
        "release",
        "deposit",
        "add cash",
        "withdraw cash",
        "resale",
        "check",
        "time",
        "vote",
        "declaration under the maximum",
        "shortfall",
        "missed payment",
        "partial sale",
        "tender",
        "offer served in a tender"
    ];
    uint256[21] internal accepted;
    uint256[21] internal refused;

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

    function _market() internal view returns (uint256) {
        return (held[0] + held[1] + held[2]) * price; // cash x 100
    }

    function _threshold() internal view returns (uint256) {
        return block.timestamp < pointsUntil ? 100 - points : 100;
    }

    function _ok(uint256[3] memory h, uint256[3] memory o, uint256 cash_, uint256 debt_) internal view returns (bool) {
        return _value(h, o) + cash_ * 10_000 >= debt_ * 100 * _threshold();
    }

    function _late(address who) internal view returns (bool) {
        return loans[who].open && block.timestamp >= loans[who].due;
    }

    /// @dev Junior claims past their date.
    function _lateJuniors() internal view returns (uint256 debt) {
        for (uint256 k; k < 3; k++) {
            if (_late(J[k])) debt += loans[J[k]].claim;
        }
    }

    /// @dev Senior claims at the threshold of the exception, late junior claims always in full.
    function _fits(uint256[3] memory h, uint256[3] memory o, uint256 cash_, uint256 more) internal view returns (bool) {
        return _value(h, o) + cash_ * 10_000 >= (seniorDebt + more) * 100 * _threshold() + _lateJuniors() * 10_000;
    }

    /// @dev Expired declarations count until somebody removes them.
    function _declared() internal view returns (uint256 total) {
        for (uint256 k; k < 7; k++) {
            total += promises[_lender(k)].debt;
        }
    }

    function _within(address who, uint256 newDebt) internal returns (bool ok) {
        Promise memory p = promises[who];
        if (block.timestamp >= p.until) return true;
        ok = seniorDebt + juniorDebt + _declared() + newDebt <= p.maximum;
        ok ? accepted[15]++ : refused[15]++;
    }

    function _lender(uint256 k) internal view returns (address) {
        return k < 4 ? S[k] : J[k - 4];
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
        address[10] memory all = [FUND, L1, L2, L3, L4, X1, X2, X3, B1, B2];
        for (uint256 i; i < 10; i++) {
            wallet[all[i]] = 1000 * M;
        }
        held = [uint256(100 * M), 100 * M, 100 * M];
        for (uint256 i; i < 4; i++) {
            _doLend(0, S[i], uint64(3 + i) * M, 100, 40);
        }
    }

    function _reset() internal {
        setUp();
        for (uint256 i; i < 7; i++) {
            delete loans[_lender(i)];
            delete promises[_lender(i)];
            delete refusals[_lender(i)];
            delete lateRefusals[_lender(i)];
        }
        delete outside;
        delete checks;
        (price, cure, seniorDebt, juniorDebt, reserveCash) = (100, 0, 0, 0, 0);
        (points, pointsUntil, nextVote, lastCheck, resume) = (0, 0, 0, 0, 0);
        (toldAt, toldShort) = (0, false);
    }

    /// @dev Ordinary, post-quantum and signed accounts share every vault of the model, and guards ask for verdicts and payouts.
    function _mixed() internal pure override returns (bool) {
        return true;
    }

    function _step(uint256 g) internal {
        uint256 op = g % 27;
        uint64 x = uint64((g >> 16) % (120 * M)) + 1;
        uint8 i = uint8((g >> 90) % 3);
        uint64 bps = uint64((g >> 60) % 2100);
        address s = S[(g >> 100) % 4];
        address j = J[(g >> 110) % 3];
        uint256 life = 5 + (g >> 140) % 40;
        if (op < 2) {
            _doLend(op, s, x, bps, life);
        } else if (op < 4) {
            _doRegister(op, j, i, x, bps, life);
        } else if (op == 4) {
            _doWithdraw(i, x);
        } else if (op == 5) {
            _doRepaySenior(s, (g >> 200) % 2 == 0 ? ALL : x / 2);
        } else if (op == 6) {
            _doRepayJunior(j, (g >> 200) % 2 == 0 ? ALL : x);
        } else if (op == 7) {
            if ((g >> 200) % 2 == 0) _doRepayJunior(j, ALL); // a reserve only comes back after the loan is paid
            _doRelease(j);
        } else if (op == 8) {
            _doDeposit(i, x / 5);
        } else if (op == 9) {
            _doAddCash(x / 4);
        } else if (op == 10) {
            _doWithdrawCash(x / 4);
        } else if (op == 11) {
            _doResale(j, J[((g >> 110) % 3 + 1 + (g >> 120) % 2) % 3], x / 3);
        } else if (op == 12) {
            _doPrice(40 + (g >> 130) % 85);
        } else if (op < 15) {
            _doTime(1 days + (g >> 130) % 25 days);
        } else if (op == 15) {
            _doVote(g >> 16);
        } else if (op < 18) {
            _doDeclare(_lender((g >> 100) % 7), x / 8, uint64((g >> 60) % (500 * M)));
        } else if (op < 20) {
            _doShortfall(s, g >> 16);
        } else if (op < 24) {
            _doMissedPayment(g >> 16);
        } else {
            _doTender(g >> 16);
        }
    }

    /// @dev Due date of a new loan of this lender. Closes an empty position whose date has passed. False if it cannot borrow.
    function _dateFor(Rank r, address who, uint256 life) internal returns (bool, uint40) {
        Loan storage l = loans[who];
        if (l.open && block.timestamp >= l.due) {
            if (l.claim + l.reserve + l.outside > 0) return (false, 0);
            _close(r, who);
            delete loans[who];
            delete promises[who];
        }
        if (!l.open) l.due = block.timestamp + life * 1 days;
        l.open = true;
        return (true, uint40(l.due));
    }

    function _doLend(uint256 op, address who, uint64 x, uint64 bps, uint256 life) internal {
        (bool can, uint40 date) = _dateFor(Rank.Senior, who, life);
        if (!can) return;
        uint256 interest = uint256(x) * Math.min(bps, 2000) / 10_000;
        bool covered = _fits(held, outside, cure, x + interest) && _within(who, x + interest);
        if (!_expect(op, _lendAt(who, x, bps, date), covered, x <= wallet[who])) return;
        loans[who].claim += x + interest;
        seniorDebt += x + interest;
        wallet[who] -= x;
        wallet[FUND] += x;
    }

    function _doRegister(uint256 op, address who, uint8 i, uint64 x, uint64 bps, uint256 life) internal {
        Loan storage l = loans[who];
        (bool can, uint40 date) = _dateFor(Rank.Junior, who, life);
        if (!can) return;
        if (_keepsAsset(who)) i = l.asset;
        l.asset = i;
        uint256[3] memory o = outside;
        o[i] += _units(x);
        bool covered = _fits(held, o, cure, 0) && _within(who, x);
        if (!_expect(op, _registerAt(who, i, x, bps, date), covered, x <= wallet[who])) return;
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

    /// @dev One asset per open position.
    function _keepsAsset(address who) internal view returns (bool) {
        return vault.position(Rank.Junior, who).due != 0;
    }

    function _doWithdraw(uint8 i, uint64 x) internal {
        uint256[3] memory h = held;
        if (x <= h[i]) h[i] -= x;
        if (_expect(4, _withdraw(i, x), _fits(h, outside, cure, 0), x <= held[i])) held = h;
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
        if (_expect(7, _release(who), true, repaid && covered && l.reserve != 0)) {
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
        bool available = x <= _clear(tokens[i].confidentialBalanceOf(FUND));
        if (_expect(8, _deposit(i, x), true, available)) held[i] += x;
    }

    function _doAddCash(uint64 x) internal {
        if (!_expect(9, _addCash(x), true, x <= wallet[FUND])) return;
        cure += x;
        wallet[FUND] -= x;
    }

    function _doWithdrawCash(uint64 x) internal {
        uint256 left = x <= cure ? cure - x : cure;
        if (!_expect(10, _withdrawCash(x), _fits(held, outside, left, 0), x <= cure)) return;
        cure -= x;
        wallet[FUND] += x;
    }

    function _doResale(address seller, address buyer, uint64 cost) internal {
        Loan storage a = loans[seller];
        Loan storage b = loans[buyer];
        if (seller == buyer || !a.open || (b.open && (b.asset != a.asset || b.due != a.due))) return;
        _offer(seller, buyer, cost);
        uint64 least = uint64(cost) * 9 / 10;
        bool fair = a.claim + a.reserve >= least;
        b.served = a.served && (!b.open || b.served);
        (b.open, b.asset, b.due) = (true, a.asset, a.due);
        if (!_expect(11, _buy(buyer, seller, cost, least), fair, cost <= wallet[buyer])) return;
        wallet[buyer] -= cost;
        wallet[seller] += cost;
        (b.claim, b.reserve, b.outside) = (b.claim + a.claim, b.reserve + a.reserve, b.outside + a.outside);
        (a.claim, a.reserve, a.outside) = (0, 0, 0);
    }

    // ---------------------------------------------------------------- blind tender

    struct Bidding {
        uint256 x;
        uint256 rate;
        uint256 least;
        uint256 part;
        uint256 claim;
        bool here;
    }

    /// @dev One tender from its opening to its refunds, at a price that may have moved. One in eight is never finished.
    function _doTender(uint256 g) internal {
        uint256 date = block.timestamp + 50 days;
        uint256 asked = g % (80 * M);
        uint256 limit = (g >> 40) % 2100;
        uint32 round = _openTender(uint64(asked), uint64(limit), uint40(date));
        limit = Math.min(limit, 2000);
        Bidding[4] memory o;
        for (uint256 k; k < 4; k++) {
            uint256 h = uint256(keccak256(abi.encode(g, k)));
            if (!vault.position(Rank.Senior, S[k]).admitted || loans[S[k]].due > date || h % 4 == 0) continue;
            o[k] = Bidding((h >> 8) % (60 * M), (h >> 40) % 8 * 300, (h >> 60) % 3 * 10 * M, 0, 0, true);
            uint256 id = _offerMoving(S[k], uint64(o[k].x), uint64(o[k].rate), uint64(o[k].least));
            if (o[k].x > wallet[S[k]]) o[k].x = 0;
            assertEq(_amount(id), o[k].x, "locked");
        }
        if ((g >> 60) % 8 == 0) {
            vm.warp(block.timestamp + 2 hours);
            if (vault.tender(round).lenders.length > 0) _refundTender(round);
            return;
        }
        Tender memory t = vault.tender(round);
        if (block.timestamp < t.closesAt) vm.warp(t.closesAt);
        _countModel(o, asked, limit);
        uint256 owed;
        uint256 lent;
        for (uint256 k; k < 4; k++) {
            (lent, owed) = (lent + o[k].part, owed + o[k].claim);
        }
        bool covered = _fits(held, outside, cure, asked + asked * limit / 10_000);
        _countTender();
        covered && lent > 0 ? accepted[19]++ : refused[19]++;
        for (uint256 k; k < 4; k++) {
            if (!o[k].here) continue;
            Loan storage l = loans[S[k]];
            if (l.due != date) l.served = false;
            (l.open, l.due) = (true, date);
            covered && o[k].part > 0 ? accepted[20]++ : refused[20]++;
            if (!covered) continue;
            l.claim += o[k].claim;
            seniorDebt += o[k].claim;
            wallet[S[k]] -= o[k].part;
            wallet[FUND] += o[k].part;
        }
        if (vault.tender(round).lenders.length > 0) _refundTender(round);
    }

    function _countModel(Bidding[4] memory o, uint256 asked, uint256 limit) internal view {
        uint256 debt = seniorDebt + juniorDebt + _declared() + asked + asked * limit / 10_000;
        for (uint256 k; k < 4; k++) {
            Promise memory p = promises[S[k]];
            // In a tender, a declaration that expired still counts until someone removes it.
            if (o[k].rate > limit || (p.until != 0 && debt > p.maximum)) o[k].x = 0;
        }
        uint256 left = asked;
        bool[4] memory seen;
        for (uint256 turn; turn < 4; turn++) {
            uint256 k = 4;
            for (uint256 j; j < 4; j++) {
                if (!seen[j] && (k == 4 || o[j].rate < o[k].rate)) k = j;
            }
            seen[k] = true;
            uint256 part = Math.min(o[k].x, left);
            if (part < o[k].least) part = 0;
            (o[k].part, o[k].claim) = (part, part + part * o[k].rate / 10_000);
            left -= part;
        }
    }

    // ---------------------------------------------------------------- time, checks, votes, declarations

    function _short() internal view returns (bool) {
        return !_ok(held, outside, cure + reserveCash, seniorDebt);
    }

    /// @dev One private check, and the answers it keeps.
    function _check() internal {
        bool short = _short();
        assertEq(_holds(), !short, "coverage");
        short ? refused[12]++ : accepted[12]++;
        _tell(short);
        _void(short);
        if (block.timestamp < checks[lastCheck].at + 8 hours) return;
        lastCheck = (lastCheck + 1) % 4;
        checks[lastCheck] = Check(block.timestamp, short);
    }

    /// @dev The same answer, half an hour apart at least, for the fund and the first-rank lenders who were there.
    function _tell(bool short) internal {
        address[] memory list = vault.lenders(Rank.Senior);
        if (list.length == 0) return;
        bool now_ = block.timestamp >= toldAt + 30 minutes;
        if (now_) (toldAt, toldShort) = (block.timestamp, short);
        assertEq(_told(FUND), toldShort ? 2 : 1, "what the fund is told");
        for (uint256 k; k < 4; k++) {
            uint8 told = _told(S[k]);
            if (!vault.position(Rank.Senior, S[k]).admitted) assertEq(told, 0, "who left is told nothing");
            else if (now_) assertEq(told, short ? 2 : 1, "what a lender is told");
            else assertTrue(told == 0 || told == (toldShort ? 2 : 1), "never anything else");
        }
    }

    function _void(bool short) internal {
        for (uint256 k; k < 4; k++) {
            if (block.timestamp <= checks[k].at + 3 days) checks[k].short = checks[k].short && short;
        }
    }

    function _doPrice(uint256 p) internal {
        price = p;
        _setPrice(int256(p));
        _check();
    }

    /// @dev Moves the clock, with a routine check at a random moment.
    function _doTime(uint256 seconds_) internal {
        vm.warp(block.timestamp + seconds_);
        _check();
        accepted[13]++;
        for (uint256 k; k < 7; k++) {
            address who = _lender(k);
            uint256 until = promises[who].until;
            if (until == 0 || block.timestamp < until || k % 2 == 0) continue; // some stay a little longer
            _send("removeDeclaration", OUTSIDER, abi.encodeCall(vault.removeDeclaration, (who)));
            delete promises[who];
        }
    }

    function _doVote(uint256 g) internal {
        if (block.timestamp < nextVote || vault.lenders(Rank.Senior).length < 4) return;
        uint8 asked = uint8(1 + g % 10);
        uint64 fee = uint64((g >> 8) % 1200);
        uint256 paid = Math.min(fee, uint256(asked) * 100);
        uint256 until = block.timestamp + 60 days;
        _request(asked, fee);
        bool yes = true;
        for (uint256 k; k < 4; k++) {
            uint64 least = uint64((g >> (20 + 20 * k)) % 300);
            bool silent = (g >> (100 + 8 * k)) % 16 == 0;
            if (!silent) _vote(S[k], least);
            if (loans[S[k]].claim == 0 || silent || paid < least) yes = false;
        }
        vm.warp(vault.exception().voteEnds);
        if (_lateJuniors() > 0) yes = false;
        assertEq(_endVote(), yes, "vote");
        nextVote = block.timestamp + 30 days;
        yes ? accepted[14]++ : refused[14]++;
        if (!yes) return;
        (points, pointsUntil) = (asked, until);
        for (uint256 k; k < 4; k++) {
            uint256 more = loans[S[k]].claim * paid / 10_000;
            loans[S[k]].claim += more;
            seniorDebt += more;
        }
    }

    function _doDeclare(address who, uint64 debt, uint64 maximum) internal {
        if (!loans[who].open) return;
        _declare(who, debt, maximum);
        promises[who] = Promise(debt, maximum, block.timestamp + 30 days);
    }

    // ---------------------------------------------------------------- defaults

    /// @dev A full sale ends the life of the vault, so it is checked to the last payout and then undone.
    function _doShortfall(address who, uint256 g) internal {
        if (!loans[who].open || block.timestamp < refusals[who] + 1 days) return;
        bool found;
        bool verdict;
        for (uint256 k; k < 4 && !found; k++) {
            Check memory c = checks[(lastCheck + 4 - k) % 4];
            if (c.at == 0 || block.timestamp > c.at + 3 days || block.timestamp < c.at + 1 days) continue;
            (found, verdict) = (true, c.short && _short());
        }
        if (!found) {
            _fails(IVaultErrors.NoAlarm.selector, who, abi.encodeCall(vault.confirmShortfall, ()));
            return;
        }
        uint256 snapshot = vm.snapshotState();
        assertEq(_confirmShortfall(who), verdict, "shortfall");
        if (verdict) {
            assertFalse(_inPart());
            _fullSale(g);
            vm.revertToState(snapshot);
            accepted[16]++;
        } else {
            _void(_short());
            refusals[who] = block.timestamp;
            refused[16]++;
        }
    }

    function _doMissedPayment(uint256 g) internal {
        for (uint256 n; n < 7; n++) {
            uint256 k = (g + n) % 7;
            address who = _lender(k);
            if (!loans[who].open || block.timestamp < loans[who].due) continue;
            if (block.timestamp < _turnOf(who)) {
                _fails(IVaultErrors.TooEarly.selector, who, abi.encodeCall(vault.confirmOverdue, (_rankOf(k))));
                continue;
            }
            _missed(_rankOf(k), who, g);
            return;
        }
    }

    function _rankOf(uint256 k) internal pure returns (Rank) {
        return k < 4 ? Rank.Senior : Rank.Junior;
    }

    /// @dev One day after the due date and after a refusal. After a partial sale, the oldest due dates go first.
    function _turnOf(address who) internal view returns (uint256 from) {
        from = Math.max(loans[who].due, lateRefusals[who]) + 1 days;
        if (resume == 0) return from;
        uint256 turn = resume;
        for (uint256 k; k < 7; k++) {
            Loan storage l = loans[_lender(k)];
            if (l.open && !l.served && l.due < loans[who].due) turn += 6 hours;
        }
        return Math.max(from, turn);
    }

    /// @dev Is the vault covered for everyone else once 1/2**k of the collateral has become `cash_` (x 80,000)?
    function _othersCovered(Rank r, uint256 k, uint256 cash_, uint256 claim) internal view returns (bool) {
        uint256 have = _value(held, outside) * 8;
        have = have - (have >> k) + cure * 80_000 + cash_;
        // Late junior claims count in full, this one included. If it is senior, the others keep their threshold.
        uint256 seniors = seniorDebt - (r == Rank.Senior ? claim : 0);
        return have >= seniors * 800 * _threshold() + (_lateJuniors() + seniorDebt - seniors) * 80_000;
    }

    function _missed(Rank r, address who, uint256 g) internal {
        uint256 claim = loans[who].claim;
        uint256 k = 3;
        while (k > 0 && claim * 10_000 << k > _market() * 80) k--;
        bool part = claim > 0 && k > 0 && _othersCovered(r, k, _market() * 640 >> k, claim);
        uint256 snapshot = vm.snapshotState();
        frozen = block.timestamp;
        assertEq(_confirmOverdue(r, who), claim > 0, "missed payment");
        if (claim == 0) {
            lateRefusals[who] = block.timestamp;
            refused[17]++;
            return;
        }
        assertEq(_inPart(), part, "part or all");
        if (part && _partialSale(r, who, k, g)) {
            accepted[18]++;
            return;
        }
        if (!part) _fullSale(g);
        vm.revertToState(snapshot);
        part ? refused[18]++ : accepted[17]++;
    }

    /// @dev One round. Undone by the caller if nothing was sold.
    function _partialSale(Rank r, address who, uint256 k, uint256 g) internal returns (bool sold) {
        uint256[3] memory lot;
        uint256 market;
        for (uint256 i; i < 3; i++) {
            lot[i] = held[i] >> k;
            assertEq(_lot(uint8(i)), lot[i], "lot");
            market += lot[i] * price;
        }
        uint256 claim = loans[who].claim;
        uint256 best;
        address winner;
        for (uint256 n; n < 2; n++) {
            address b = n == 0 ? B1 : B2;
            uint64 x = uint64(market * (60 + (g >> (20 * n)) % 60) / 10_000);
            _invite(n == 0 ? who : FUND, b);
            bool enough = uint256(x) * 10_000 >= market * 80;
            uint8 expected = !enough ? NOT_COVERED : x <= wallet[b] ? DONE : UNAVAILABLE;
            assertEq(_outcome(_bid(b, x)), expected, "bid for a part");
            if (expected == DONE && x > best) (best, winner) = (x, b);
        }
        if ((g >> 60) % 2 == 0) {
            price = price * (30 + (g >> 70) % 80) / 100 + 1; // it moves during the sale
            _setPrice(int256(price));
        }
        vm.warp(block.timestamp + 6 hours); // another claim may fall due, or an exception end
        sold = best > 0 && best >= claim && _othersCovered(r, k, best * 80_000, claim);
        _tallyBids();
        uint32 round = _round();
        assertEq(_settlePart(), sold, "sold");
        _settleBid(round, B1);
        _settleBid(round, B2);
        if (!sold) {
            assertEq(_cashOf(B1) + _cashOf(B2), wallet[B1] + wallet[B2], "bids come back");
            return false;
        }
        wallet[winner] -= best;
        wallet[who] += claim;
        (loans[who].claim, loans[who].served) = (0, true);
        if (r == Rank.Senior) seniorDebt -= claim;
        else juniorDebt -= claim;
        cure += best - claim;
        for (uint256 i; i < 3; i++) {
            held[i] -= lot[i];
        }
        delete checks;
        resume = block.timestamp + Math.min(block.timestamp - frozen, 1 days);
        assertEq(_cashOf(B1), wallet[B1], "bidder");
        assertEq(_cashOf(B2), wallet[B2], "bidder");
    }

    /// @dev One round of a full sale, then every payout.
    function _fullSale(uint256 g) internal {
        uint256 market = _market();
        uint256 best;
        for (uint256 k; k < 2; k++) {
            address b = k == 0 ? B1 : B2;
            uint64 x = uint64((g >> (64 * k)) % (market / 80 + 2));
            _invite(L1, b);
            bool enough = uint256(x) * 10_000 >= market * 80;
            assertEq(_outcome(_bid(b, x)), enough ? x <= wallet[b] ? DONE : UNAVAILABLE : NOT_COVERED, "minimum bid");
            if (enough && x <= wallet[b]) best = Math.max(best, x);
        }
        _tallyBids();
        _settle();
        if (best > 0) return _checkPayout(best);
        assertEq(uint256(vault.state()), uint256(State.ForSale), "new round");
        assertEq(_cashOf(B1) + _cashOf(B2), wallet[B1] + wallet[B2]);
    }

    function _compare() internal {
        for (uint256 k; k < 4; k++) {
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
        _life(seed);
    }

    /// @dev Found by 5,500 random lives on 1 January 2027: a tender counted after the maximum of a lender had expired.
    function test_seeds_that_once_failed_1() public {
        _life(105151830);
    }

    function test_seeds_that_once_failed_2() public {
        _life(73452602261172668911512182640751736837438777267263961252612956406314601041418);
    }

    function test_seeds_that_once_failed_3() public {
        _life(10104875014698042934868906827755099995);
    }

    function test_seeds_that_once_failed_4() public {
        _life(3855249517518295875594983965751806); // found by the checks on GitHub
    }

    function _life(uint256 seed) internal {
        _start();
        for (uint256 n; n < 24; n++) {
            seed = uint256(keccak256(abi.encode(seed)));
            _step(seed);
            _compare();
        }
    }

    /// @dev A random life, a crash, then the whole default flow, compared to the payout order of the spec.
    /// forge-config: default.fuzz.runs = 128
    function testFuzz_random_default_matches_the_model(uint256 seed) public {
        _start();
        _doRegister(2, X1, 0, 40 * M, 700, 40);
        for (uint256 n; n < 7; n++) {
            seed = uint256(keccak256(abi.encode(seed)));
            _step(seed);
        }
        _compare();
        _doPrice(1 + seed % 60);
        vm.warp(block.timestamp + 3 days);
        _check();
        vm.warp(block.timestamp + 1 days);
        for (uint256 k; k < 4; k++) {
            _doShortfall(S[k], seed >> 8);
        }
    }

    function _checkPayout(uint256 best) internal {
        uint256 left = best + reserveCash + cure;
        uint256[3] memory owed = [seniorDebt, reserveCash, juniorDebt];
        uint256[3] memory paid;
        for (uint256 r; r < 3; r++) {
            paid[r] = Math.min(left, owed[r]);
            left -= paid[r];
        }
        _settleBid(_round(), B1);
        _settleBid(_round(), B2);
        assertEq(_cashOf(B1) + _cashOf(B2), wallet[B1] + wallet[B2] - best, "only the best bid is paid");
        for (uint256 k; k < 4; k++) {
            if (!vault.position(Rank.Senior, S[k]).admitted) continue;
            if (paid[0] == 0) continue;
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

    /// @dev A hard fall in the middle of the life, then a recovery with new loans.
    function _crash(uint256 life) internal {
        _doTime(1 days);
        vm.warp(block.timestamp + 8 hours); // so that the next answer is kept
        _doPrice(5 + life * 3);
        _doRepayJunior(J[life % 3], ALL);
        _doRepaySenior(S[life % 4], ALL);
        _doRelease(J[life % 3]);
        vm.warp(block.timestamp + 1 days);
        _doShortfall(S[(life + 1) % 4], life);
        _doPrice(100);
        _doDeposit(uint8(life % 3), 50 * M);
        for (uint256 k; k < 7; k++) {
            _doDeclare(_lender(k), M, uint64(100 + 60 * life) * M);
        }
        _doRegister(2, J[life % 3], 0, 10 * M, 0, 30);
        _doRepayJunior(J[life % 3], ALL);
        _doRelease(J[life % 3]);
        _doRegister(2, J[life % 3], 0, 10 * M, 0, 30);
        _doLend(0, S[life % 4], 10 * M, 0, 30);
        _doResale(J[life % 3], J[(life + 1) % 3], 110 * M); // for far more than it is worth
        _doResale(J[life % 3], J[(life + 1) % 3], 5 * M);
    }

    /// The fuzz test means little if it never reaches a branch: a few long lives must reach both answers of each rule.
    function test_the_model_reaches_both_answers() public {
        uint256 seed = 1;
        for (uint256 life; life < 8; life++) {
            if (life > 0) _reset();
            _start();
            for (uint256 n; n < 34; n++) {
                if (n == 17) _crash(life);
                seed = uint256(keccak256(abi.encode(seed)));
                _step(seed);
            }
            _doTime(45 days);
            _doPrice(25 + life * 12);
            for (uint256 k; k < 3; k++) {
                _doMissedPayment(seed >> (8 * k));
            }
            _compare();
        }
        // Two numbers each for lending and registering, one for every other operation.
        for (uint256 op; op < OPS; op += op < 4 ? 2 : 1) {
            uint256 yes = accepted[op] + (op < 4 ? accepted[op + 1] : 0);
            uint256 no = refused[op] + (op < 4 ? refused[op + 1] : 0);
            console2.log(NAMES[op], yes, no);
        }
        for (uint256 op; op < OPS; op += op < 4 ? 2 : 1) {
            uint256 yes = accepted[op] + (op < 4 ? accepted[op + 1] : 0);
            uint256 no = refused[op] + (op < 4 ? refused[op + 1] : 0);
            assertGt(yes, 0, NAMES[op]);
            if (op != 8 && op != 9 && op != 13) assertGt(no, 0, NAMES[op]); // cash and collateral are rarely lacking
        }
    }
}

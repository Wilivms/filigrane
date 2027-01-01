// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {EncryptedInput, LibEncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {ebool, euint8, euint64, euint256, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {FiligraneFactory} from "../../src/FiligraneFactory.sol";
import {FiligraneVault} from "../../src/FiligraneVault.sol";
import {TestAsset} from "../../src/testnet/TestAsset.sol";
import "../../src/VaultTypes.sol";
import {MockFeed} from "./MockFeed.sol";
import {PostQuantum} from "./PostQuantum.sol";
import {Signers} from "./Signers.sol";

interface IACLView {
    function persistAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
}

/// @dev Shared setup. Every vault call goes through `_send`, which checks the HCU limits of that single transaction.
abstract contract VaultTest is TestFhevm, PostQuantum, Signers {
    using LibEncryptedInput for EncryptedInput;

    uint64 internal constant M = 1e6;
    uint64 internal constant ALL = type(uint64).max;
    uint256 internal constant HCU_TX = 20_000_000;
    uint256 internal constant HCU_DEPTH = 5_000_000;
    /// @dev What BNB Chain accepts in one transaction (BEP-652).
    uint256 internal constant GAS_TX = 16_777_216;
    uint8 internal constant DONE = 1;
    uint8 internal constant NOT_COVERED = 2;
    uint8 internal constant UNAVAILABLE = 3;

    address internal constant FUND = address(0xF0);
    address internal constant L1 = address(0x4001);
    address internal constant L2 = address(0x4002);
    address internal constant L3 = address(0x4003);
    address internal constant L4 = address(0x4004);
    address internal constant X1 = address(0x5001);
    address internal constant X2 = address(0x5002);
    address internal constant X3 = address(0x5003);
    address internal constant B1 = address(0x6001);
    address internal constant B2 = address(0x6002);
    address internal constant OUTSIDER = address(0xBAD);

    FiligraneFactory internal factory;
    FiligraneVault internal vault;
    TestAsset internal cash;
    TestAsset[3] internal tokens;
    MockFeed[3] internal feeds;
    uint40 internal due;

    uint256 internal peakTx;
    uint256 internal peakDepth;
    string internal peakTxName;
    string internal peakDepthName;
    string[] internal names;
    mapping(string => uint256[3]) internal costs;

    function setUp() public virtual override {
        super.setUp();
        vm.warp(vm.unixTime() / 1000); // today: nothing may depend on a fixed date
        cash = new TestAsset("Cash", "CASH", 6);
        for (uint256 i; i < 3; i++) {
            tokens[i] = new TestAsset("Asset", "AST", 6);
            feeds[i] = new MockFeed(8, 1e8);
        }
        factory = new FiligraneFactory(cash, _assets(), _delays());
        vm.prank(FUND);
        vault = FiligraneVault(factory.createVault(true));
        due = uint40(block.timestamp + 90 days);
        address[10] memory people = [FUND, L1, L2, L3, L4, X1, X2, X3, B1, B2];
        for (uint256 i; i < people.length; i++) {
            _fund(people[i], 1000 * M);
        }
        for (uint8 i; i < 3; i++) {
            tokens[i].mint(FUND, 1000 * M);
            _deposit(i, 100 * M);
        }
    }

    function _assets() internal view virtual returns (AssetConfig[3] memory a) {
        for (uint256 i; i < 3; i++) {
            a[i] = AssetConfig(tokens[i], feeds[i], 1 days, [100 * M, 200 * M, 800 * M], [80, 50, 20], 0);
        }
    }

    function _delays() internal view virtual returns (Delays memory) {
        return Delays(1 days, 30 days, 1 days, 2 days, 6 hours, 1 hours, 30 days);
    }

    // ---------------------------------------------------------------- transactions

    function _fund(address who, uint64 amount) internal {
        cash.mint(who, amount);
        vm.startPrank(who);
        cash.setOperator(address(vault), type(uint48).max);
        for (uint256 i; i < 3; i++) {
            tokens[i].setOperator(address(vault), type(uint48).max);
        }
        vm.stopPrank();
    }

    function _enc(address who, uint64 x) internal returns (externalEuint64, bytes memory) {
        return encryptUint64(x, address(vault), who);
    }

    /// @dev Called after each transaction, for the tests that compare them.
    function _sent(string memory name, uint256 gas_) internal virtual {}

    function _send(string memory name, address who, bytes memory data) internal returns (bytes memory out) {
        resetHCU();
        bool ok;
        (ok, out) = _call(who, data);
        uint256 gas_ = vm.lastCallGas().gasTotalUsed;
        _sent(name, gas_); // without what the test itself spends
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
        (uint256 total, uint256 depth) = (lastHCU().transaction, lastHCU().maxHandle);
        assertLt(total, HCU_TX, name);
        assertLt(depth, HCU_DEPTH, name);
        assertLt(gas_, GAS_TX, name);
        if (total > 0 && costs[name][0] == 0) names.push(name);
        if (total > costs[name][0]) costs[name][0] = total;
        if (depth > costs[name][1]) costs[name][1] = depth;
        if (gas_ > costs[name][2]) costs[name][2] = gas_;
        if (total > peakTx) (peakTx, peakTxName) = (total, name);
        if (depth > peakDepth) (peakDepth, peakDepthName) = (depth, name);
    }

    /// @dev With POST_QUANTUM=true, everyone in the whole suite is a post-quantum account. With SIGNED=true, an account
    ///      whose wallet only signs.
    function _call(address who, bytes memory data) private returns (bool ok, bytes memory out) {
        if (vm.envOr("POST_QUANTUM", false)) return _callByOrder(who, address(vault), data);
        if (vm.envOr("SIGNED", false)) return _callSigned(who, address(vault), data);
        if (_mixed()) {
            uint256 kind = uint256(keccak256(abi.encode("kind", who))) % 3;
            if (kind == 1) return _callByOrder(who, address(vault), data);
            if (kind == 2) return _callSignedOrGuarded(who, address(vault), data);
        }
        carried = data;
        vm.prank(who);
        return address(vault).call(data);
    }

    /// @dev Whether the actors of a test are ordinary accounts, post-quantum ones and signed ones with a guard, side by side.
    function _mixed() internal view virtual returns (bool) {
        return false;
    }

    /// @dev Expects the call to revert with this selector.
    function _fails(bytes4 selector, address who, bytes memory data) internal {
        (bool ok, bytes memory out) = _call(who, data);
        assertFalse(ok, "should revert");
        assertEq(bytes32(bytes4(out)), bytes32(selector), "wrong error");
    }

    // ---------------------------------------------------------------- borrower

    function _deposit(uint8 i, uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, x);
        return _id(_send("deposit", FUND, abi.encodeCall(vault.deposit, (i, h, p))));
    }

    function _withdraw(uint8 i, uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, x);
        return _id(_send("withdraw", FUND, abi.encodeCall(vault.withdraw, (i, h, p))));
    }

    function _addCash(uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, x);
        return _id(_send("addCash", FUND, abi.encodeCall(vault.addCash, (h, p))));
    }

    function _withdrawCash(uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, x);
        return _id(_send("withdrawCash", FUND, abi.encodeCall(vault.withdrawCash, (h, p))));
    }

    function _propose(Rank r, address who, uint8 asset, uint40 due_, uint64 bps) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, bps);
        return _id(_send("proposeTerms", FUND, abi.encodeCall(vault.proposeTerms, (r, who, asset, due_, h, p))));
    }

    function _repay(Rank r, address who, uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(FUND, x);
        return _id(_send("repay", FUND, abi.encodeCall(vault.repay, (r, who, h, p))));
    }

    // ---------------------------------------------------------------- lenders

    function _lend(address who, uint64 x) internal returns (uint256) {
        return _lendAt(who, x, 0, due);
    }

    function _lendAt(address who, uint64 x, uint64 bps, uint40 due_) internal returns (uint256) {
        uint256 id = _propose(Rank.Senior, who, 0, due_, bps);
        (externalEuint64 h, bytes memory p) = _enc(who, x);
        return _id(_send("lend", who, abi.encodeCall(vault.lend, (id, h, p))));
    }

    function _register(address who, uint8 asset, uint64 x) internal returns (uint256) {
        return _registerAt(who, asset, x, 0, due);
    }

    function _registerAt(address who, uint8 asset, uint64 x, uint64 bps, uint40 due_) internal returns (uint256) {
        uint256 id = _propose(Rank.Junior, who, asset, due_, bps);
        (externalEuint64 h, bytes memory p) = _enc(who, x);
        return _id(_send("register", who, abi.encodeCall(vault.register, (id, h, p))));
    }

    function _release(address who) internal returns (uint256) {
        return _id(_send("releaseReserve", who, abi.encodeCall(vault.releaseReserve, (who))));
    }

    function _twoLoans() internal {
        _lend(L1, 100 * M);
        _lend(L2, 50 * M);
    }

    function _fourLoans() internal {
        _lend(L1, 40 * M);
        _lend(L2, 30 * M);
        _lend(L3, 30 * M);
        _lend(L4, 20 * M);
    }

    function _offer(address seller, address buyer, uint64 price) internal {
        if (!vault.position(Rank.Junior, buyer).admitted) {
            _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Junior, buyer)));
        }
        (externalEuint64 h, bytes memory p) = _enc(seller, price);
        _send("offerPosition", seller, abi.encodeCall(vault.offerPosition, (buyer, h, p)));
    }

    function _buy(address buyer, address seller, uint64 maxPrice, uint64 minClaim) internal returns (uint256) {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(maxPrice), tvUint64(minClaim));
        EncryptedInput memory e = encryptValues(v, address(vault), buyer);
        bytes memory data =
            abi.encodeCall(vault.buyPosition, (seller, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()));
        return _id(_send("buyPosition", buyer, data));
    }

    function _close(Rank r, address who) internal {
        _send("requestClose", who, abi.encodeCall(vault.requestClose, (r, who)));
        (bool empty, bytes memory proof) = decryptPublicWithSignatures(vault.position(r, who).closeCheck);
        _send("closePosition", OUTSIDER, abi.encodeCall(vault.closePosition, (r, who, empty, proof)));
    }

    // ---------------------------------------------------------------- tender

    /// @dev Takes offers for one hour.
    function _openTender(uint64 x, uint64 maxBps, uint40 due_) internal returns (uint32) {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(x), tvUint64(maxBps));
        EncryptedInput memory e = encryptValues(v, address(vault), FUND);
        uint40 closesAt = uint40(block.timestamp + 1 hours);
        bytes memory data = abi.encodeCall(
            vault.openTender, (due_, closesAt, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof())
        );
        return abi.decode(_send("openTender", FUND, data), (uint32));
    }

    function _offerData(address who, uint64 x, uint64 bps, uint64 least) internal returns (bytes memory) {
        return _offerData(who, x, bps, least, vault.tenderRound(), false);
    }

    /// @param move The lender accepts that its open position takes the later due date of the tender.
    function _offerData(address who, uint64 x, uint64 bps, uint64 least, uint32 round, bool move)
        internal
        returns (bytes memory)
    {
        TypedValue[] memory v = new TypedValue[](3);
        (v[0], v[1], v[2]) = (tvUint64(x), tvUint64(bps), tvUint64(least));
        EncryptedInput memory e = encryptValues(v, address(vault), who);
        return abi.encodeCall(
            vault.offerLoan,
            (round, move, e.externalEuint64At(0), e.externalEuint64At(1), e.externalEuint64At(2), e.inputProof())
        );
    }

    /// @dev The same, for a position that may have another date.
    function _offerMoving(address who, uint64 x, uint64 bps, uint64 least) internal returns (uint256) {
        return _id(_send("offerLoan", who, _offerData(who, x, bps, least, vault.tenderRound(), true)));
    }

    function _offerLoan(address who, uint64 x, uint64 bps, uint64 least) internal returns (uint256) {
        return _id(_send("offerLoan", who, _offerData(who, x, bps, least)));
    }

    /// @dev Every step up to the decision. Returns the id of the operation of the fund; those of the lenders follow.
    function _countTender() internal returns (uint256 id) {
        Tender memory t = vault.tender(vault.tenderRound());
        if (block.timestamp < t.closesAt) vm.warp(t.closesAt);
        id = vault.operationsCount();
        while (vault.tender(vault.tenderRound()).phase == TenderPhase.Open) {
            string memory name =
                string.concat("countTender ", vm.toString(uint256(vault.tender(vault.tenderRound()).step)));
            _send(name, OUTSIDER, abi.encodeCall(vault.countTender, ()));
        }
    }

    function _refundTender(uint32 round) internal {
        _send("refundTender", OUTSIDER, abi.encodeCall(vault.refundTender, (round)));
    }

    // ---------------------------------------------------------------- exception

    function _request(uint8 points, uint64 fee) internal {
        (externalEuint64 h, bytes memory p) = _enc(FUND, fee);
        uint40 until = uint40(block.timestamp + 60 days);
        _send("requestException", FUND, abi.encodeCall(vault.requestException, (points, until, h, p)));
    }

    function _vote(address who, uint64 minimum) internal {
        (externalEuint64 h, bytes memory p) = _enc(who, minimum);
        _send("voteOnException", who, abi.encodeCall(vault.voteOnException, (h, p)));
    }

    function _endVote() internal returns (bool approved) {
        if (block.timestamp < vault.exception().voteEnds) vm.warp(vault.exception().voteEnds);
        _send("tallyVote", OUTSIDER, abi.encodeCall(vault.tallyVote, ()));
        bytes memory proof;
        (approved, proof) = decryptPublicWithSignatures(vault.exception().consent);
        _send("resolveVote", OUTSIDER, abi.encodeCall(vault.resolveVote, (approved, proof)));
        while (vault.exception().phase == VotePhase.Crediting) {
            _send("creditFees", OUTSIDER, abi.encodeCall(vault.creditFees, ()));
        }
    }

    // ---------------------------------------------------------------- default and sale

    /// @dev Brings the proof of both answers.
    function _verdict() internal returns (bool inDefault) {
        (ebool a, ebool b,,,) = vault.verdict();
        bytes32[] memory h = new bytes32[](2);
        (h[0], h[1]) = (ebool.unwrap(a), ebool.unwrap(b));
        (, bytes memory proof) = decryptPublicWithSignatures(h);
        inDefault = plaintextOf(a);
        _send("resolveVerdict", OUTSIDER, abi.encodeCall(vault.resolveVerdict, (inDefault, plaintextOf(b), proof)));
    }

    function _confirmShortfall(address who) internal returns (bool) {
        _send("confirmShortfall", who, abi.encodeCall(vault.confirmShortfall, ()));
        return _verdict();
    }

    /// @dev Full shortfall flow. Returns true if the vault ends up for sale.
    function _declareShortfall() internal returns (bool) {
        _holds();
        vm.warp(block.timestamp + vault.delays().grace);
        return _confirmShortfall(L1);
    }

    function _confirmOverdue(Rank r, address who) internal returns (bool) {
        _send("confirmOverdue", who, abi.encodeCall(vault.confirmOverdue, (r)));
        return _verdict();
    }

    /// @dev From the due date of this position to the verdict.
    function _declareOverdue(Rank r, address who) internal returns (bool) {
        uint256 from = vault.overdueFrom(r, who);
        if (block.timestamp < from) vm.warp(from);
        return _confirmOverdue(r, who);
    }

    /// @dev Lets every round of a partial sale end without a bid.
    function _toFullSale() internal {
        while (_inPart()) _tallyBids();
    }

    function _inPart() internal view returns (bool inPart) {
        (inPart,,) = vault.lot();
    }

    function _lot(uint8 i) internal returns (uint64) {
        (,, euint64[3] memory lot) = vault.lot();
        return _clear(lot[i]);
    }

    function _declareData(address who, uint64 debt, uint64 maximum) internal returns (bytes memory) {
        TypedValue[] memory v = new TypedValue[](2);
        (v[0], v[1]) = (tvUint64(debt), tvUint64(maximum));
        EncryptedInput memory e = encryptValues(v, address(vault), who);
        return abi.encodeCall(vault.declareDebt, (e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()));
    }

    function _declare(address who, uint64 debt, uint64 maximum) internal {
        _send("declareDebt", who, _declareData(who, debt, maximum));
    }

    function _bid(address who, uint64 x) internal returns (uint256) {
        (externalEuint64 h, bytes memory p) = _enc(who, x);
        return _id(_send("bid", who, abi.encodeCall(vault.bid, (h, p))));
    }

    function _invite(address by, address who) internal {
        if (!vault.isInvited(who)) _send("inviteBidder", by, abi.encodeCall(vault.inviteBidder, (who)));
    }

    function _tallyBids() internal {
        (, uint40 endsAt,,,,,,) = vault.sale();
        if (block.timestamp < endsAt) vm.warp(endsAt);
        _send("tallyBids", OUTSIDER, abi.encodeCall(vault.tallyBids, ()));
    }

    function _settle() internal {
        (,,,, euint64 proceeds,,,) = vault.sale();
        (,, euint64[3] memory debt,) = vault.books();
        bytes32[] memory h = new bytes32[](4);
        h[0] = euint64.unwrap(proceeds);
        for (uint256 r; r < 3; r++) {
            h[r + 1] = euint64.unwrap(debt[r]);
        }
        (, bytes memory proof) = decryptPublicWithSignatures(h);
        uint64[3] memory owed = [plaintextOf(debt[0]), plaintextOf(debt[1]), plaintextOf(debt[2])];
        _send("settleSale", OUTSIDER, abi.encodeCall(vault.settleSale, (plaintextOf(proceeds), owed, proof)));
    }

    function _settlePart() internal returns (bool sold) {
        (, ebool h,) = vault.lot();
        bytes memory proof;
        (sold, proof) = decryptPublicWithSignatures(h);
        _send("settlePartialSale", OUTSIDER, abi.encodeCall(vault.settlePartialSale, (sold, proof)));
    }

    /// @dev One round with two bidders, up to the settlement.
    function _sell(uint64 bid1, uint64 bid2) internal {
        _invite(L1, B1);
        _invite(L1, B2);
        _bid(B1, bid1);
        _bid(B2, bid2);
        _tallyBids();
        _settle();
    }

    function _collect(Rank r, address who) internal {
        _send("collect", who, abi.encodeCall(vault.collect, (r)));
    }

    function _settleBid(uint32 round, address who) internal {
        _send("settleBid", OUTSIDER, abi.encodeCall(vault.settleBid, (round, who)));
    }

    function _round() internal view returns (uint32 round) {
        (round,,,,,,,) = vault.sale();
    }

    // ---------------------------------------------------------------- reads (cleartext, tests only)

    function _setPrice(int256 percent) internal {
        for (uint256 i; i < 3; i++) {
            feeds[i].set(percent * 1e6);
        }
    }

    function _clear(euint64 x) internal returns (uint64) {
        return euint64.unwrap(x) == 0 ? 0 : plaintextOf(x);
    }

    function _cashOf(address who) internal returns (uint64) {
        return _clear(cash.confidentialBalanceOf(who));
    }

    function _claim(Rank r, address who) internal returns (uint64) {
        return _clear(vault.position(r, who).claim);
    }

    function _reserveOf(address who) internal returns (uint64) {
        return _clear(vault.position(Rank.Junior, who).reserve);
    }

    function _debt(Rank r) internal returns (uint64) {
        (,, euint64[3] memory debt,) = vault.books();
        return _clear(debt[uint256(r)]);
    }

    function _cure() internal returns (uint64) {
        (,,, euint64 cure) = vault.books();
        return _clear(cure);
    }

    function _held(uint8 i) internal returns (uint64) {
        (euint64[3] memory collateral,,,) = vault.books();
        return _clear(collateral[i]);
    }

    function _outcome(uint256 id) internal returns (uint8) {
        return plaintextOf(vault.operation(id).outcome);
    }

    function _amount(uint256 id) internal returns (uint64) {
        return plaintextOf(vault.operation(id).amount);
    }

    /// @dev Private coverage check, reserve included.
    function _holds() internal returns (bool) {
        _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
        return plaintextOf(vault.coverage());
    }

    /// @dev What a reader learns from the published answer and its own mask, as the page does it. 0 nothing, 1 covered, 2 short.
    function _told(address who) internal returns (uint8) {
        (uint40 count,,, euint256 word, address[] memory all, Reader[] memory r) = vault.publishedAnswer();
        for (uint256 i; i < all.length; i++) {
            if (all[i] != who || r[i].seat == 0 || count == 0 || r[i].from >= count) continue;
            uint256 turned = plaintextOf(word) ^ plaintextOf(r[i].mask);
            return (turned >> ((count - 1 + 28 * uint256(r[i].seat)) % 256)) & 1 == 1 ? 1 : 2;
        }
        return 0;
    }

    function _id(bytes memory out) internal pure returns (uint256) {
        return abi.decode(out, (uint256));
    }

    function _acl() internal view returns (IACLView) {
        return IACLView(getFhevmCoprocessorConfigOf(address(vault)).acl);
    }
}

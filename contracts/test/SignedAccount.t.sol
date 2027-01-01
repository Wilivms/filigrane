// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {UserDecryptPermitV2, LibKmsVerifier} from "@fhevm/forge/_host/shared/LibKmsVerifier.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Order} from "../src/account/PostQuantumAccount.sol";
import {Guard, GuardAction, GuardOrder, SignedAccount} from "../src/account/SignedAccount.sol";
import {SignedAccountFactory} from "../src/account/SignedAccountFactory.sol";
import {IVaultErrors} from "../src/interfaces/IVaultErrors.sol";
import "./utils/VaultTest.sol";

/// @dev A target that counts, fails on demand, or calls back into the account.
contract Bell {
    uint256 public calls;
    uint256 public gasSeen;
    bytes public callback;

    function ring() external payable {
        gasSeen = gasleft();
        calls++;
    }

    function fail() external pure {
        revert("no");
    }

    function setCallback(bytes calldata data) external {
        callback = data;
    }

    function callBack() external {
        (bool ok, bytes memory out) = msg.sender.call(callback);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
    }

    /// @dev Takes the place of a vault that calls the account back.
    function confirmShortfall() external {
        this.callBackTo(msg.sender);
    }

    function callBackTo(address account) external {
        (bool ok, bytes memory out) = account.call(callback);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
    }
}

/// @dev The account of a wallet or a passkey that only signs: its orders, its keys, its guard, its reading permissions.
contract SignedAccountTest is VaultTest {
    bytes4 private constant YES = 0x1626ba7e;
    bytes4 private constant NO = 0xffffffff;
    uint256 private constant WALLET = 0xA11CE;
    uint256 private constant PASSKEY = 0xB0B;
    uint256 private constant GUARD = 0x6A4D;

    SignedAccountFactory private accounts;
    SignedAccount private byWallet;
    SignedAccount private byPasskey;
    Bell private bell;
    uint256 private constant GAS = 400_000;

    function setUp() public override {
        super.setUp();
        accounts = new SignedAccountFactory();
        bell = new Bell();
        byWallet = _open(_walletKey(WALLET));
        byPasskey = _open(_passkey(PASSKEY));
    }

    // ---------------------------------------------------------------- helpers

    function _digest(address who, Order memory o) private view returns (bytes32) {
        bytes32 domain = LibKmsVerifier.domainSeparatorFrom("Filigrane Account", "1", block.chainid, who);
        bytes32 order = keccak256(
            abi.encode(
                keccak256("Order(address target,uint256 value,uint256 gas,uint256 nonce,uint256 deadline,bytes data)"),
                o.target,
                o.value,
                o.gas,
                o.nonce,
                o.deadline,
                keccak256(o.data)
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, order));
    }

    function _sig(bytes memory key, bytes32 message) private pure returns (bytes memory) {
        return key.length == 32 ? _walletSign(WALLET, message) : _passkeySign(PASSKEY, message);
    }

    function _open(bytes memory key) private returns (SignedAccount account) {
        account = SignedAccount(payable(accounts.accountOf(keccak256(key), 0)));
        Order memory first = _order(account, address(bell), abi.encodeCall(bell.ring, ()));
        accounts.createAndExecute(0, first, key, _sig(key, _digest(address(account), first)));
    }

    function _order(SignedAccount account, address to, bytes memory data) private view returns (Order memory) {
        uint256 nonce = address(account).code.length == 0 ? 0 : account.nonce();
        return Order(to, 0, GAS, nonce, block.timestamp + 10 minutes, data);
    }

    /// @dev An order of the account to itself, signed by its first key.
    function _self(SignedAccount account, bytes memory data) private {
        bytes memory key = address(account) == address(byWallet) ? _walletKey(WALLET) : _passkey(PASSKEY);
        Order memory o = _order(account, address(account), data);
        bytes memory signature = _sig(key, account.hashOrder(o));
        vm.prank(CARRIER);
        account.execute(o, key, signature);
    }

    function _selfFails(SignedAccount account, bytes memory data, bytes4 why) private {
        bytes memory key = address(account) == address(byWallet) ? _walletKey(WALLET) : _passkey(PASSKEY);
        Order memory o = _order(account, address(account), data);
        bytes memory signature = _sig(key, account.hashOrder(o));
        vm.expectRevert(why);
        account.execute(o, key, signature);
    }

    function _ring(SignedAccount account) private view returns (Order memory) {
        return _order(account, address(bell), abi.encodeCall(bell.ring, ()));
    }

    function _refused(SignedAccount account, Order memory o, bytes memory key, bytes memory signature) private {
        uint256 calls = bell.calls();
        vm.expectRevert(SignedAccount.WrongSignature.selector);
        account.execute(o, key, signature);
        assertEq(bell.calls(), calls);
    }

    // ---------------------------------------------------------------- orders

    function test_a_wallet_and_a_passkey_open_an_account_and_act() public {
        assertEq(bell.calls(), 2);
        assertEq(byWallet.nonce(), 1);
        assertEq(byPasskey.nonce(), 1);
        for (uint256 i; i < 2; i++) {
            SignedAccount account = i == 0 ? byWallet : byPasskey;
            bytes memory key = i == 0 ? _walletKey(WALLET) : _passkey(PASSKEY);
            Order memory o = _ring(account);
            bytes memory signature = _sig(key, account.hashOrder(o));
            vm.prank(CARRIER);
            account.execute(o, key, signature);
            vm.expectRevert(abi.encodeWithSelector(SignedAccount.WrongNonce.selector, 2));
            account.execute(o, key, signature);
        }
        assertEq(bell.calls(), 4);
    }

    function test_an_altered_order_is_refused() public {
        for (uint256 i; i < 2; i++) {
            SignedAccount account = i == 0 ? byWallet : byPasskey;
            bytes memory key = i == 0 ? _walletKey(WALLET) : _passkey(PASSKEY);
            Order memory o = _ring(account);
            bytes memory signature = _sig(key, account.hashOrder(o));
            o.target = address(cash);
            _refused(account, o, key, signature);
            o = _ring(account);
            o.value = 1;
            _refused(account, o, key, signature);
            o = _ring(account);
            o.gas--;
            _refused(account, o, key, signature);
            o = _ring(account);
            o.deadline++;
            _refused(account, o, key, signature);
            o = _ring(account);
            o.data = abi.encodeCall(bell.fail, ());
            _refused(account, o, key, signature);
            o = _ring(account);
            vm.chainId(56);
            _refused(account, o, key, signature);
            vm.chainId(97);
        }
    }

    function test_another_key_or_another_account_is_refused() public {
        Order memory o = _ring(byWallet);
        bytes32 hash = byWallet.hashOrder(o);
        _refused(byWallet, o, _walletKey(WALLET + 1), _walletSign(WALLET + 1, hash));
        _refused(byWallet, o, _walletKey(WALLET), _walletSign(WALLET + 1, hash));
        _refused(byWallet, o, _passkey(PASSKEY), _passkeySign(PASSKEY, hash)); // a key of another account
        _refused(byWallet, o, _walletKey(WALLET), _walletSign(WALLET, byPasskey.hashOrder(o)));
        _refused(byPasskey, o, _passkey(PASSKEY), _passkeySign(PASSKEY + 1, byPasskey.hashOrder(o)));
    }

    function test_odd_keys_and_signatures_are_refused() public {
        Order memory o = _ring(byWallet);
        bytes32 hash = byWallet.hashOrder(o);
        bytes memory key = _walletKey(WALLET);
        bytes memory signature = _walletSign(WALLET, hash);
        bytes memory dirty = _walletKey(WALLET);
        dirty[0] = 0x01; // the same address after cutting
        _refused(byWallet, o, dirty, signature);
        _refused(byWallet, o, "", signature);
        _refused(byWallet, o, key, "");
        _refused(byWallet, o, key, new bytes(65));
        _refused(byWallet, o, key, abi.encodePacked(signature, uint8(0)));
        // The other form of the same signature.
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(WALLET, hash);
        uint256 order = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        _refused(byWallet, o, key, abi.encodePacked(r, bytes32(order - uint256(s)), v == 27 ? uint8(28) : uint8(27)));
        // A factory never opens an account for a key that is none of the two kinds.
        o.nonce = 0;
        vm.expectRevert(SignedAccount.WrongSignature.selector);
        accounts.createAndExecute(0, o, dirty, signature);
    }

    function test_a_passkey_signs_with_the_check_of_its_user_and_for_a_signature() public {
        Order memory o = _ring(byPasskey);
        bytes32 hash = byPasskey.hashOrder(o);
        bytes memory key = _passkey(PASSKEY);
        _refused(byPasskey, o, key, _passkeySign(PASSKEY, hash, 0x01, "webauthn.get")); // nobody was checked
        _refused(byPasskey, o, key, _passkeySign(PASSKEY, hash, 0x04, "webauthn.get")); // nobody was there
        _refused(byPasskey, o, key, _passkeySign(PASSKEY, hash, 0x05, "webauthn.create"));
        _refused(byPasskey, o, key, _passkeySign(PASSKEY, bytes32(uint256(hash) ^ 1)));
        _refused(byPasskey, o, key, new bytes(400));
        _refused(byPasskey, o, key, hex"1234");
        byPasskey.execute(o, key, _passkeySign(PASSKEY, hash));
    }

    function testFuzz_an_altered_passkey_signature_is_refused(uint256 at, uint8 bit) public {
        Order memory o = _ring(byPasskey);
        bytes memory good = _passkeySign(PASSKEY, byPasskey.hashOrder(o));
        bytes memory bad = _passkeySign(PASSKEY, byPasskey.hashOrder(o));
        bad[bound(at, 0, 63)] ^= bytes1(uint8(1) << (bit % 8)); // r and s
        _refused(byPasskey, o, _passkey(PASSKEY), bad);
        byPasskey.execute(o, _passkey(PASSKEY), good);
    }

    function test_the_other_protections_of_an_order() public {
        bytes memory key = _walletKey(WALLET);
        Order memory o = _ring(byWallet);
        bytes memory signature = _walletSign(WALLET, byWallet.hashOrder(o));
        uint256 nonce = byWallet.nonce();
        vm.expectRevert(); // too little gas from the carrier
        byWallet.execute{gas: GAS}(o, key, signature);
        vm.warp(o.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(SignedAccount.OrderExpired.selector, o.deadline));
        byWallet.execute(o, key, signature);
        o = _order(byWallet, address(0x1234), hex"01");
        signature = _walletSign(WALLET, byWallet.hashOrder(o));
        vm.expectRevert(abi.encodeWithSelector(SignedAccount.NoContract.selector, address(0x1234)));
        byWallet.execute(o, key, signature);
        o = _order(byWallet, address(bell), abi.encodeCall(bell.fail, ()));
        signature = _walletSign(WALLET, byWallet.hashOrder(o));
        vm.expectRevert(bytes("no"));
        byWallet.execute(o, key, signature);
        // An order cannot be given during another one.
        Order memory inner = _ring(byWallet);
        inner.nonce++;
        bell.setCallback(abi.encodeCall(byWallet.execute, (inner, key, _walletSign(WALLET, byWallet.hashOrder(inner)))));
        o = _order(byWallet, address(bell), abi.encodeCall(bell.callBack, ()));
        signature = _walletSign(WALLET, byWallet.hashOrder(o));
        vm.expectRevert();
        byWallet.execute(o, key, signature);
        assertEq(byWallet.nonce(), nonce);
        vm.deal(address(byWallet), 5);
        o = _order(byWallet, address(0x77), "");
        o.value = 5;
        byWallet.execute(o, key, _walletSign(WALLET, byWallet.hashOrder(o)));
        assertEq(address(0x77).balance, 5);
    }

    /// The gas that the owner signed arrives, or nothing happens.
    function test_the_carrier_cannot_starve_an_order() public {
        bytes memory key = _walletKey(WALLET);
        Order memory o = _ring(byWallet);
        (o.gas, o.value) = (3_000_000, 1);
        vm.deal(address(byWallet), 1);
        bytes memory signature = _walletSign(WALLET, byWallet.hashOrder(o));
        uint256 snapshot = vm.snapshotState();
        byWallet.execute(o, key, signature);
        uint256 full = bell.gasSeen();
        uint256 done;
        for (uint256 gas = 3_040_000; gas < 3_160_000; gas += 1_000) {
            vm.revertToState(snapshot);
            uint256 calls = bell.calls();
            try byWallet.execute{gas: gas}(o, key, signature) {
                assertEq(bell.gasSeen(), full);
                done++;
            } catch {
                assertEq(bell.calls(), calls);
            }
        }
        assertGt(done, 0);
        assertLt(done, 120);
    }

    // ---------------------------------------------------------------- keys

    function _joinData(SignedAccount account, bytes memory key, bytes memory signature)
        private
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(account.addKey, (key, signature));
    }

    /// A lost device: the second passkey opens the same account and removes the first.
    function test_a_second_passkey_replaces_the_first() public {
        bytes memory second = _passkey(PASSKEY + 1);
        bytes32 join = byPasskey.hashJoin(keccak256(second));
        _self(byPasskey, _joinData(byPasskey, second, _passkeySign(PASSKEY + 1, join)));
        assertEq(byPasskey.keyCount(), 2);
        bytes memory remove = abi.encodeCall(byPasskey.removeKey, (keccak256(_passkey(PASSKEY))));
        Order memory o = _order(byPasskey, address(byPasskey), remove);
        byPasskey.execute(o, second, _passkeySign(PASSKEY + 1, byPasskey.hashOrder(o)));
        o = _ring(byPasskey);
        bytes32 hash = byPasskey.hashOrder(o);
        _refused(byPasskey, o, _passkey(PASSKEY), _passkeySign(PASSKEY, hash));
        byPasskey.execute(o, second, _passkeySign(PASSKEY + 1, hash));
        assertEq(accounts.accountOf(keccak256(_passkey(PASSKEY)), 0), address(byPasskey)); // same address as before
    }

    /// Someone puts the key of a victim in its own account, for the victim to find it there and fund it.
    function test_a_key_must_agree_to_join() public {
        bytes memory victim = _passkey(0x71C);
        bytes32 hash = keccak256(victim);
        bytes4 no = SignedAccount.WrongSignature.selector;
        _selfFails(byWallet, _joinData(byWallet, victim, ""), no);
        _selfFails(byWallet, _joinData(byWallet, victim, _passkeySign(PASSKEY, byWallet.hashJoin(hash))), no);
        // Its agreement for another account, or an order that it signed, is not an agreement here.
        _selfFails(byWallet, _joinData(byWallet, victim, _passkeySign(0x71C, byPasskey.hashJoin(hash))), no);
        bytes32 order = byWallet.hashOrder(_ring(byWallet));
        _selfFails(byWallet, _joinData(byWallet, victim, _passkeySign(0x71C, order)), no);
        // A point outside the curve, a dirty address and an odd length can never sign.
        _selfFails(byWallet, _joinData(byWallet, abi.encode(1, 1), _passkeySign(1, hash)), no);
        _selfFails(byWallet, _joinData(byWallet, abi.encode(type(uint256).max), _walletSign(1, hash)), no);
        _selfFails(byWallet, _joinData(byWallet, new bytes(33), _walletSign(1, hash)), no);
        // The address zero is what a broken signature gives: as a key, it would open the account to everyone.
        _selfFails(byWallet, _joinData(byWallet, abi.encode(0), new bytes(65)), no);
        // The same key twice in two forms, each one well signed.
        bytes memory twice = _walletKey(WALLET);
        twice[0] = 0x01;
        bytes32 join = byWallet.hashJoin(keccak256(twice));
        _selfFails(byWallet, _joinData(byWallet, twice, _walletSign(WALLET, join)), no);
        twice = abi.encodePacked(victim, uint256(1));
        join = byWallet.hashJoin(keccak256(twice));
        _selfFails(byWallet, _joinData(byWallet, twice, _passkeySign(0x71C, join)), no);
    }

    function test_nobody_opens_the_account_of_the_address_zero() public {
        Order memory o = _ring(byWallet);
        o.nonce = 0;
        vm.expectRevert(SignedAccount.WrongSignature.selector);
        accounts.createAndExecute(0, o, abi.encode(0), new bytes(65));
    }

    function test_keys_change_only_by_an_order() public {
        bytes memory key = _walletKey(5);
        bytes32 hash = keccak256(key);
        bytes memory agreed = _walletSign(5, byWallet.hashJoin(hash));
        vm.startPrank(vm.addr(WALLET)); // even the owner cannot call it by hand
        vm.expectRevert(SignedAccount.OnlyByOrder.selector);
        byWallet.addKey(key, agreed);
        vm.expectRevert(SignedAccount.OnlyByOrder.selector);
        byWallet.removeKey(hash);
        vm.expectRevert(SignedAccount.OnlyByOrder.selector);
        byWallet.setGuard(address(1), address(vault), uint40(block.timestamp + 1), 1);
        vm.expectRevert(SignedAccount.OnlyByOrder.selector);
        byWallet.removeGuard(address(1));
        vm.stopPrank();
        _self(byWallet, _joinData(byWallet, key, agreed));
        _selfFails(byWallet, _joinData(byWallet, key, agreed), SignedAccount.KeyExists.selector);
        _selfFails(byWallet, abi.encodeCall(byWallet.removeKey, (keccak256("none"))), SignedAccount.UnknownKey.selector);
        _self(byWallet, abi.encodeCall(byWallet.removeKey, (hash)));
        _selfFails(
            byWallet,
            abi.encodeCall(byWallet.removeKey, (keccak256(_walletKey(WALLET)))),
            SignedAccount.LastKey.selector
        );
        for (uint256 i = 10; i < 17; i++) {
            key = _walletKey(i);
            _self(byWallet, _joinData(byWallet, key, _walletSign(i, byWallet.hashJoin(keccak256(key)))));
        }
        key = _walletKey(17);
        agreed = _walletSign(17, byWallet.hashJoin(keccak256(key)));
        _selfFails(byWallet, _joinData(byWallet, key, agreed), SignedAccount.TooManyKeys.selector);
    }

    /// The page and the guardian follow an account by its events.
    function test_every_step_is_announced() public {
        address made = accounts.accountOf(keccak256(_walletKey(WALLET)), 1);
        Order memory first = Order(address(bell), 0, GAS, 0, block.timestamp, abi.encodeCall(bell.ring, ()));
        bytes memory signature = _walletSign(WALLET, _digest(made, first));
        vm.expectEmit(address(accounts));
        emit SignedAccountFactory.AccountCreated(made, keccak256(_walletKey(WALLET)), 1);
        vm.expectEmit(made);
        emit SignedAccount.Executed(0, address(bell), _digest(made, first));
        accounts.createAndExecute(1, first, _walletKey(WALLET), signature); // in the last second of the order

        bytes memory key = _passkey(PASSKEY);
        bytes memory join = _joinData(byWallet, key, _passkeySign(PASSKEY, byWallet.hashJoin(keccak256(key))));
        vm.expectEmit(address(byWallet));
        emit SignedAccount.KeyAdded(keccak256(key));
        _self(byWallet, join);
        vm.expectEmit(address(byWallet));
        emit SignedAccount.KeyRemoved(keccak256(key));
        _self(byWallet, abi.encodeCall(byWallet.removeKey, (keccak256(key))));

        address guard = vm.addr(GUARD);
        uint40 until = uint40(block.timestamp + 365 days); // the longest
        vm.expectEmit(address(byWallet));
        emit SignedAccount.GuardSet(guard, address(vault), until, 7);
        _self(byWallet, abi.encodeCall(byWallet.setGuard, (guard, address(vault), until, 7)));
        vm.expectEmit(address(byWallet));
        emit SignedAccount.GuardRemoved(guard);
        _self(byWallet, abi.encodeCall(byWallet.removeGuard, (guard)));
    }

    function test_an_order_of_a_guard_lives_until_its_last_second() public {
        _lendByOrder();
        address guard = _guard(7);
        _holds();
        vm.warp(block.timestamp + 1 days);
        GuardOrder memory o = _guardOrder(GuardAction.ConfirmShortfall, Rank.Senior);
        o.deadline = block.timestamp;
        bytes memory signature = _walletSign(GUARD, byWallet.hashGuardOrder(o));
        vm.expectEmit(address(byWallet));
        emit SignedAccount.GuardExecuted(guard, o.nonce, GuardAction.ConfirmShortfall, Rank.Senior);
        byWallet.executeAsGuard(o, signature);
    }

    // ---------------------------------------------------------------- guard

    function _guard(uint8 powers) private returns (address guard) {
        guard = vm.addr(GUARD);
        uint40 until = uint40(block.timestamp + 30 days);
        _self(byWallet, abi.encodeCall(byWallet.setGuard, (guard, address(vault), until, powers)));
    }

    function _guardOrder(GuardAction action, Rank rank) private view returns (GuardOrder memory) {
        uint256 nonce = byWallet.guardOf(vm.addr(GUARD)).nonce;
        return GuardOrder(address(vault), action, rank, nonce, block.timestamp + 10 minutes);
    }

    function _asGuard(GuardOrder memory o) private {
        bytes memory signature = _walletSign(GUARD, byWallet.hashGuardOrder(o));
        resetHCU();
        vm.prank(CARRIER);
        byWallet.executeAsGuard(o, signature);
    }

    function _guardFails(GuardOrder memory o, bytes4 why) private {
        bytes memory signature = _walletSign(GUARD, byWallet.hashGuardOrder(o));
        vm.expectPartialRevert(why);
        byWallet.executeAsGuard(o, signature);
    }

    /// @dev The account lends 100 through an order, like any lender.
    function _lendByOrder() private {
        address me = address(byWallet);
        cash.mint(me, 1000 * M);
        _orderTo(address(cash), abi.encodeCall(cash.setOperator, (address(vault), type(uint48).max)));
        uint256 id = _propose(Rank.Senior, me, 0, due, 0);
        (externalEuint64 h, bytes memory p) = _enc(me, 100 * M);
        _orderTo(address(vault), abi.encodeCall(vault.lend, (id, h, p)));
        assertEq(_claim(Rank.Senior, me), 100 * M);
    }

    function _orderTo(address to, bytes memory data) private {
        Order memory o = _order(byWallet, to, data);
        o.gas = 10_000_000;
        byWallet.execute(o, _walletKey(WALLET), _walletSign(WALLET, byWallet.hashOrder(o)));
    }

    /// Prices fall. The guard alone gets the verdict, then the money, which goes to the account.
    function test_a_guard_reacts_to_a_fall_and_collects_for_the_account() public {
        _lendByOrder();
        _guard(7);
        _setPrice(30);
        _holds();
        vm.warp(block.timestamp + 1 days);
        _asGuard(_guardOrder(GuardAction.ConfirmShortfall, Rank.Senior));
        assertTrue(_verdict());
        _fund(B1, 1000 * M);
        _orderTo(address(vault), abi.encodeCall(vault.inviteBidder, (B1)));
        _bid(B1, 75 * M);
        _tallyBids();
        _settle();
        uint64 before = _cashOf(address(byWallet));
        _asGuard(_guardOrder(GuardAction.Collect, Rank.Senior));
        assertEq(_cashOf(address(byWallet)), before + 75 * M);
        assertEq(_cashOf(vm.addr(GUARD)), 0);
    }

    function test_a_guard_reports_a_missed_payment() public {
        _lendByOrder();
        vm.warp(uint256(due) - 1 days);
        _guard(2);
        vm.warp(uint256(due) + 1 days);
        _asGuard(_guardOrder(GuardAction.ConfirmOverdue, Rank.Senior));
        assertTrue(_verdict());
    }

    /// Each power is given apart. Nothing else exists: the action is one of three, on the vault that the owner chose.
    function test_a_guard_only_has_the_powers_it_was_given() public {
        _lendByOrder();
        for (uint8 power; power < 3; power++) {
            _guard(uint8(1) << power);
            for (uint8 action; action < 3; action++) {
                if (action == power) continue;
                _guardFails(_guardOrder(GuardAction(action), Rank.Senior), SignedAccount.NotAllowed.selector);
            }
        }
        _guard(7);
        GuardOrder memory o = _guardOrder(GuardAction.Collect, Rank.Senior);
        o.vault = address(bell);
        _guardFails(o, SignedAccount.NotAllowed.selector);
        // An order changed by its carrier.
        o = _guardOrder(GuardAction.Collect, Rank.Senior);
        bytes memory good = _walletSign(GUARD, byWallet.hashGuardOrder(o));
        o.rank = Rank.Reserve;
        vm.expectRevert(SignedAccount.NotAllowed.selector);
        byWallet.executeAsGuard(o, good);
        (o.rank, o.action) = (Rank.Senior, GuardAction.ConfirmShortfall);
        vm.expectRevert(SignedAccount.NotAllowed.selector);
        byWallet.executeAsGuard(o, good);
        // An action that does not exist.
        bytes memory call = abi.encodeCall(byWallet.executeAsGuard, (o, _walletSign(GUARD, bytes32(0))));
        call[4 + 64 + 32 + 31] = 0x03;
        (bool ok,) = address(byWallet).call(call);
        assertFalse(ok);
        // Its key opens nothing: not an order, not a reading permission.
        Order memory order = _ring(byWallet);
        _refused(byWallet, order, _walletKey(GUARD), _walletSign(GUARD, byWallet.hashOrder(order)));
        // And an order for the owner is not one for the guard.
        o = _guardOrder(GuardAction.Collect, Rank.Senior);
        bytes memory signature = _walletSign(GUARD, byWallet.hashOrder(order));
        vm.expectRevert(SignedAccount.NotAllowed.selector);
        byWallet.executeAsGuard(o, signature);
        signature = _walletSign(WALLET, byWallet.hashGuardOrder(o)); // nor does a key of the owner act as a guard
        vm.expectRevert(SignedAccount.NotAllowed.selector);
        byWallet.executeAsGuard(o, signature);
    }

    function test_a_guard_ends_with_its_date_or_at_once() public {
        _lendByOrder();
        address guard = _guard(7);
        GuardOrder memory o = _guardOrder(GuardAction.ConfirmShortfall, Rank.Senior);
        o.deadline = block.timestamp + 60 days;
        uint256 snapshot = vm.snapshotState();
        vm.warp(byWallet.guardOf(guard).until);
        _guardFails(o, SignedAccount.NotAllowed.selector);
        vm.revertToState(snapshot);
        _self(byWallet, abi.encodeCall(byWallet.removeGuard, (guard)));
        _guardFails(o, SignedAccount.NotAllowed.selector); // signed before
        _guard(7);
        _holds();
        o.deadline = block.timestamp;
        vm.warp(block.timestamp + 1);
        _guardFails(o, SignedAccount.OrderExpired.selector);
    }

    /// Chosen again, a guard does not bring its old orders back to life.
    function test_the_numbers_of_a_guard_never_start_again() public {
        _lendByOrder();
        address guard = _guard(7);
        _setPrice(30);
        _holds();
        vm.warp(block.timestamp + 1 days);
        GuardOrder memory o = _guardOrder(GuardAction.ConfirmShortfall, Rank.Senior);
        o.deadline = block.timestamp + 20 days;
        uint256 owner = byWallet.nonce();
        _asGuard(o);
        assertEq(byWallet.guardOf(guard).nonce, o.nonce + 1);
        assertEq(byWallet.nonce(), owner, "the number of the owner does not move");
        _self(byWallet, abi.encodeCall(byWallet.removeGuard, (guard)));
        _guard(7);
        assertGt(byWallet.guardOf(guard).nonce, o.nonce);
        _guardFails(o, SignedAccount.WrongNonce.selector);
    }

    /// Signed and never sent: the end of the guard ends it too, even if the same guard is chosen again.
    function test_an_unused_order_dies_with_its_guard() public {
        _lendByOrder();
        address guard = _guard(7);
        GuardOrder memory o = _guardOrder(GuardAction.ConfirmShortfall, Rank.Senior);
        o.deadline = block.timestamp + 20 days;
        uint256 snapshot = vm.snapshotState();
        _self(byWallet, abi.encodeCall(byWallet.removeGuard, (guard)));
        _holds();
        vm.warp(block.timestamp + 1 days);
        _guard(7);
        _guardFails(o, SignedAccount.WrongNonce.selector);
        vm.revertToState(snapshot);
        _guard(1); // chosen again without a removal
        _guardFails(o, SignedAccount.WrongNonce.selector);
    }

    function test_a_guard_is_chosen_with_care() public {
        address guard = vm.addr(GUARD);
        uint40 now_ = uint40(block.timestamp);
        bytes4 no = SignedAccount.InvalidGuard.selector;
        bytes[8] memory bad = [
            abi.encodeCall(byWallet.setGuard, (address(0), address(vault), now_ + 1 days, 1)),
            abi.encodeCall(byWallet.setGuard, (guard, address(0x1234), now_ + 1 days, 1)),
            abi.encodeCall(byWallet.setGuard, (guard, address(byWallet), now_ + 1 days, 1)),
            abi.encodeCall(byWallet.setGuard, (guard, address(vault), now_, 1)),
            abi.encodeCall(byWallet.setGuard, (guard, address(vault), now_ + 366 days, 1)),
            abi.encodeCall(byWallet.setGuard, (guard, address(vault), now_ + 1 days, 0)),
            abi.encodeCall(byWallet.setGuard, (guard, address(vault), now_ + 1 days, 8)),
            abi.encodeCall(byWallet.setGuard, (guard, address(vault), now_ + 1 days, 128))
        ];
        for (uint256 i; i < bad.length; i++) {
            _selfFails(byWallet, bad[i], no);
        }
    }

    /// A false vault gets one call without value, and cannot use the account meanwhile.
    function test_a_false_vault_gains_nothing() public {
        uint40 until = uint40(block.timestamp + 1 days);
        address guard = vm.addr(GUARD);
        _self(byWallet, abi.encodeCall(byWallet.setGuard, (guard, address(bell), until, 7)));
        Order memory inner = _ring(byWallet);
        bell.setCallback(
            abi.encodeCall(
                byWallet.execute, (inner, _walletKey(WALLET), _walletSign(WALLET, byWallet.hashOrder(inner)))
            )
        );
        GuardOrder memory o = _guardOrder(GuardAction.ConfirmShortfall, Rank.Senior);
        o.vault = address(bell);
        bytes memory signature = _walletSign(GUARD, byWallet.hashGuardOrder(o));
        vm.expectRevert(bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        byWallet.executeAsGuard(o, signature);
    }

    // ---------------------------------------------------------------- reading

    function _permitOf(SignedAccount account) private view returns (UserDecryptPermitV2 memory) {
        address[] memory contracts = new address[](1);
        contracts[0] = address(vault);
        return UserDecryptPermitV2(address(account), new bytes(800), contracts, block.timestamp, 1 days, hex"02");
    }

    function _request(UserDecryptPermitV2 memory p) private view returns (bytes32 struct_, bytes32 request) {
        struct_ = keccak256(
            abi.encode(
                LibKmsVerifier.USER_DECRYPT_REQUEST_V2_TYPEHASH,
                p.userAddress,
                keccak256(p.publicKey),
                keccak256(abi.encodePacked(p.allowedContracts)),
                p.startTimestamp,
                p.durationSeconds,
                keccak256(p.extraData)
            )
        );
        request = keccak256(abi.encodePacked(hex"1901", _zama(), struct_));
    }

    function _zama() private view returns (bytes32) {
        return LibKmsVerifier.hostDomainSeparator(ZamaConfig.getBscCoprocessorConfig().KMSVerifierAddress);
    }

    /// Zama's own rule, as its test library writes it: 250,000 gas at most for the answer of the contract.
    function zamaChecks(UserDecryptPermitV2 memory p, bytes memory signature) public view {
        LibKmsVerifier.requireUserSignatureV2(_zama(), p, signature);
    }

    function test_zama_accepts_the_permission_of_each_kind_of_key() public {
        for (uint256 i; i < 2; i++) {
            SignedAccount account = i == 0 ? byWallet : byPasskey;
            SignedAccount other = i == 0 ? byPasskey : byWallet;
            bytes memory key = i == 0 ? _walletKey(WALLET) : _passkey(PASSKEY);
            UserDecryptPermitV2 memory p = _permitOf(account);
            (bytes32 struct_, bytes32 request) = _request(p);
            bytes32 message = i == 0 ? request : account.hashReadPermission(request);
            bytes memory proof = abi.encodePacked(struct_, key, _sig(key, message));
            this.zamaChecks(p, proof);
            uint256 before = gasleft();
            assertEq(account.isValidSignature(request, proof), YES);
            assertLt(before - gasleft(), 100_000, "far under the gas that Zama gives");
            assertEq(other.isValidSignature(request, proof), NO);
            p.durationSeconds++;
            vm.expectRevert();
            this.zamaChecks(p, proof);
            assertEq(account.isValidSignature(request, ""), NO);
            assertEq(account.isValidSignature(request, abi.encodePacked(struct_, key)), NO);
        }
    }

    function test_who_cannot_give_a_reading_permission() public {
        _guard(7);
        (bytes32 struct_, bytes32 request) = _request(_permitOf(byWallet));
        bytes memory proof = abi.encodePacked(struct_, _walletKey(GUARD), _walletSign(GUARD, request));
        assertEq(byWallet.isValidSignature(request, proof), NO);
        proof = abi.encodePacked(struct_, _passkey(PASSKEY), _passkeySign(PASSKEY, request)); // the bare request
        (struct_, request) = _request(_permitOf(byPasskey));
        assertEq(byPasskey.isValidSignature(request, proof), NO);
        // A removed key.
        bytes memory key = _walletKey(5);
        (struct_, request) = _request(_permitOf(byWallet));
        proof = abi.encodePacked(struct_, key, _walletSign(5, request));
        assertEq(byWallet.isValidSignature(request, proof), NO);
        _self(byWallet, _joinData(byWallet, key, _walletSign(5, byWallet.hashJoin(keccak256(key)))));
        assertEq(byWallet.isValidSignature(request, proof), YES);
        _self(byWallet, abi.encodeCall(byWallet.removeKey, (keccak256(key))));
        assertEq(byWallet.isValidSignature(request, proof), NO);
    }

    /// Other contracts trust ERC-1271 too: a token for an approval, a market for a sale.
    function test_a_permission_is_good_for_zama_only() public view {
        bytes32 approval = keccak256("Permit(...)");
        bytes32 request = keccak256(abi.encodePacked(hex"1901", keccak256("the domain of a token"), approval));
        bytes memory proof = abi.encodePacked(approval, _walletKey(WALLET), _walletSign(WALLET, request));
        assertEq(byWallet.isValidSignature(request, proof), NO);
        bytes32 permission = byPasskey.hashReadPermission(request);
        proof = abi.encodePacked(approval, _passkey(PASSKEY), _passkeySign(PASSKEY, permission));
        assertEq(byPasskey.isValidSignature(request, proof), NO);
    }

    // ---------------------------------------------------------------- opening

    function test_anyone_opens_an_account_only_for_its_key() public {
        bytes memory key = _walletKey(77);
        SignedAccount account = SignedAccount(payable(accounts.accountOf(keccak256(key), 0)));
        Order memory o = _ring(account);
        bytes32 hash = _digest(address(account), o);
        vm.expectRevert(SignedAccount.WrongSignature.selector);
        accounts.createAndExecute(0, o, key, _walletSign(78, hash));
        assertEq(address(account).code.length, 0);
        vm.prank(OUTSIDER);
        assertEq(accounts.createAndExecute(0, o, key, _walletSign(77, hash)), address(account));
        assertTrue(account.isKey(keccak256(key)));
        assertEq(account.keyCount(), 1);
        o = _ring(account); // the same door works again
        accounts.createAndExecute(0, o, key, _walletSign(77, account.hashOrder(o)));
    }

    /// One key can hold several accounts, for example a fund and a lender. An order is good for one of them.
    function test_one_key_opens_several_accounts() public {
        bytes memory key = _walletKey(77);
        SignedAccount one = SignedAccount(payable(accounts.accountOf(keccak256(key), 1)));
        SignedAccount two = SignedAccount(payable(accounts.accountOf(keccak256(key), 2)));
        assertTrue(address(one) != address(two));
        Order memory o = _ring(one);
        bytes memory signature = _walletSign(77, _digest(address(one), o));
        vm.expectRevert(SignedAccount.WrongSignature.selector);
        accounts.createAndExecute(2, o, key, signature);
        assertEq(accounts.createAndExecute(1, o, key, signature), address(one));
        assertEq(address(two).code.length, 0);
        accounts.createAndExecute(2, o, key, _walletSign(77, _digest(address(two), o)));
        assertEq(two.nonce(), 1);
    }

    /// A chain without the P-256 verifier: the library computes it itself.
    function test_a_passkey_works_without_the_verifier_of_the_chain() public {
        Order memory o = _ring(byPasskey);
        bytes memory signature = _passkeySign(PASSKEY, byPasskey.hashOrder(o));
        vm.mockCall(address(0x100), bytes(""), bytes(""));
        byPasskey.execute(o, _passkey(PASSKEY), signature);
        o = _ring(byPasskey);
        _refused(byPasskey, o, _passkey(PASSKEY), signature);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Test} from "forge-std/Test.sol";
import {PostQuantumAccountFactory} from "../src/account/PostQuantumAccountFactory.sol";
import "./utils/PostQuantum.sol";

contract Counter {
    uint256 public calls;

    function hit() external {
        calls++;
    }

    function fail() external pure {
        revert();
    }
}

/// @dev Says yes to whatever it receives.
contract YesToAll {
    fallback(bytes calldata) external returns (bytes memory) {
        return abi.encode(1);
    }
}

/// @dev Answers only to messages of the right length, as the real one could.
contract Strict {
    fallback(bytes calldata input) external returns (bytes memory) {
        require(input.length == 0 || input.length == 32 + 32 + SLHDSA128s.SIGNATURE);
        return abi.encode(input.length != 0 && bytes32(input) != 0 ? 1 : 0);
    }
}

/// @dev A lost key, a stolen key, a stolen recovery key. The signatures are those of the stand-in: the real verifiers are
///      tested on testnet.
contract RecoveryTest is Test, PostQuantum {
    PostQuantumAccountFactory private accounts;
    PostQuantumAccount private account;
    Counter private counter;
    bytes private key;
    bytes private newKey;
    bytes32 private first;
    bytes32 private constant RECOVERY = keccak256("recovery key");
    bytes32 private constant THIEF = keccak256("another recovery key");

    function setUp() public {
        vm.warp(1_800_000_000);
        _standIn();
        accounts = new PostQuantumAccountFactory(RECOVERY_DELAY);
        counter = new Counter();
        key = _publicKey(address(0xA11CE));
        newKey = _publicKey(address(0xA11CE2));
        first = keccak256(key);
        account = PostQuantumAccount(payable(accounts.accountOf(first)));
        vm.etch(address(account), address(new PostQuantumAccount(first, RECOVERY_DELAY)).code); // to ask it for the hash
        Order memory hello = Order(address(account), 0, 30_000, 0, block.timestamp, "");
        bytes memory signature = _sign(key, account.hashOrder(hello));
        vm.etch(address(account), "");
        accounts.createAndExecute(hello, key, signature);
    }

    function _do(bytes memory by, address target, bytes memory data) private {
        Order memory order = _order(account, target, data);
        account.execute(order, by, _sign(by, account.hashOrder(order)));
    }

    function _hit(bytes memory by) private {
        _do(by, address(counter), abi.encodeCall(counter.hit, ()));
    }

    function _choose(bytes32 recovery) private {
        bytes memory signature = recovery == 0 ? bytes("") : _signRecovery(recovery, account.hashRecoveryKey(recovery));
        _do(key, address(account), abi.encodeCall(account.setRecoveryKey, (recovery, signature)));
    }

    /// The signatures are made before `expectRevert`, which looks at the next call only.
    function _request(bytes32 recovery, bytes memory to) private view returns (bytes memory) {
        uint256 deadline = block.timestamp + 10 minutes;
        bytes32 message = account.hashReplaceKey(keccak256(to), account.recoveryNumber(), deadline);
        return
            abi.encodeCall(account.startRecovery, (deadline, to, _sign(to, message), _signRecovery(recovery, message)));
    }

    function _bring(bytes memory call) private {
        vm.prank(CARRIER);
        (bool ok, bytes memory out) = address(account).call(call);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
    }

    function _start(bytes32 recovery, bytes memory to) private {
        _bring(_request(recovery, to));
    }

    function bring(bytes memory call) external {
        _bring(call);
    }

    function hit(bytes memory by) external {
        _hit(by);
    }

    function choose(bytes32 recovery) external {
        _choose(recovery);
    }

    function _readyAt() private view returns (uint256 at) {
        (, at) = account.pending();
    }

    // ---------------------------------------------------------------- what it is for

    function test_a_lost_key_is_replaced_after_the_delay() public {
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        uint256 readyAt = block.timestamp + RECOVERY_DELAY;
        assertEq(_readyAt(), readyAt);
        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.TooEarly.selector, readyAt));
        accounts.finishRecovery(address(account));
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector); // not one order before
        this.hit(newKey);
        vm.warp(readyAt);
        vm.expectEmit(address(account));
        emit PostQuantumAccount.KeyReplaced(first, keccak256(newKey));
        vm.prank(CARRIER);
        accounts.finishRecovery(address(account));
        assertEq(account.keyHash(), keccak256(newKey));
        assertEq(_readyAt(), 0);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.hit(key);
        _hit(newKey);
        assertEq(counter.calls(), 1);
        assertEq(accounts.accountOf(keccak256(newKey)), address(account));
        Order memory order = _order(account, address(counter), abi.encodeCall(counter.hit, ()));
        accounts.createAndExecute(order, newKey, _sign(newKey, account.hashOrder(order)));
        assertEq(counter.calls(), 2);
    }

    /// An order and a read permission of the old key are dead once the new one is there.
    function test_what_the_old_key_signed_dies_with_it() public {
        _choose(RECOVERY);
        Order memory order = _order(account, address(counter), abi.encodeCall(counter.hit, ()));
        order.deadline = block.timestamp + 30 days;
        bytes memory signature = _sign(key, account.hashOrder(order));
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        account.finishRecovery();
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        account.execute(order, key, signature);
    }

    function test_the_recovery_key_works_again_after_a_recovery() public {
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
        bytes memory third = _publicKey(address(0xA11CE3));
        _start(RECOVERY, third);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
        _hit(third);
        assertEq(accounts.accountOf(keccak256(third)), address(account));
    }

    function test_back_to_the_first_key() public {
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
        _start(RECOVERY, key);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
        _hit(key);
        assertEq(accounts.accountOf(first), address(account));
    }

    /// Someone finishes the recovery without the factory: it still learns where the account is.
    /// The new key had an address of its own, with money in it and no account yet. It is not lost.
    function test_the_own_account_of_a_new_key_can_still_be_opened() public {
        bytes32 hash = keccak256(newKey);
        address own = accounts.accountOf(hash);
        vm.deal(own, 1 ether);
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
        assertEq(accounts.accountOf(hash), address(account));

        vm.etch(own, address(new PostQuantumAccount(hash, RECOVERY_DELAY)).code); // to ask it for the hash
        Order memory out = Order(address(0xCAFE), 1 ether, 30_000, 0, block.timestamp, "");
        bytes memory signature = _sign(newKey, PostQuantumAccount(payable(own)).hashOrder(out));
        vm.etch(own, "");
        assertEq(accounts.createOwnAndExecute(out, newKey, signature), own);
        assertEq(address(0xCAFE).balance, 1 ether);
        assertEq(accounts.accountOf(hash), address(account)); // the key still opens the account it took over
    }

    /// @dev The first order of the account whose address follows from `by`, even if `by` took over another one.
    function _openOwn(bytes memory by) private returns (PostQuantumAccount own) {
        bytes32 hash = keccak256(by);
        own = PostQuantumAccount(payable(_own(by)));
        vm.etch(address(own), address(new PostQuantumAccount(hash, RECOVERY_DELAY)).code); // to ask it for the hash
        Order memory hello = Order(address(own), 0, 30_000, 0, block.timestamp, "");
        bytes memory signature = _sign(by, own.hashOrder(hello));
        vm.etch(address(own), "");
        assertEq(accounts.createOwnAndExecute(hello, by, signature), address(own));
    }

    /// @dev Not `pure`: research/mutation.py builds the tests apart from the contracts, and this then reads a file.
    function _code(bytes32 hash) private returns (bytes memory) {
        return abi.encodePacked(type(PostQuantumAccount).creationCode, abi.encode(hash, RECOVERY_DELAY));
    }

    function _takeOver(bytes memory by) private {
        _start(RECOVERY, by);
        skip(RECOVERY_DELAY);
        accounts.finishRecovery(address(account));
    }

    /// A key that took over an account, and opened its own address too. Nobody else decides which one it finds.
    function test_attack_a_stranger_cannot_hide_a_recovered_account() public {
        bytes32 hash = keccak256(newKey);
        _choose(RECOVERY);
        _takeOver(newKey);
        PostQuantumAccount own = _openOwn(newKey);
        vm.prank(CARRIER);
        accounts.finishRecovery(address(own));
        assertEq(accounts.accountOf(hash), address(account));
        Order memory order = _order(account, address(counter), abi.encodeCall(counter.hit, ()));
        assertEq(accounts.createAndExecute(order, newKey, _sign(newKey, account.hashOrder(order))), address(account));
    }

    /// The same, when the address of the new key was opened before the recovery.
    function test_a_key_that_had_an_account_finds_the_one_it_took_over() public {
        PostQuantumAccount own = _openOwn(newKey);
        _choose(RECOVERY);
        _takeOver(newKey);
        for (uint256 i; i < 2; i++) {
            accounts.finishRecovery(i == 0 ? address(own) : address(account));
            assertEq(accounts.accountOf(keccak256(newKey)), address(account));
        }
    }

    /// One key takes over two accounts: it finds the first one, whatever a stranger calls. The other one still obeys it.
    function test_a_key_that_took_over_two_accounts_always_finds_the_same() public {
        bytes32 hash = keccak256(newKey);
        bytes memory other = _publicKey(address(0xB0B));
        PostQuantumAccount first_ = account;
        _choose(RECOVERY);
        _takeOver(newKey);
        PostQuantumAccount second = _openOwn(other);
        (account, key) = (second, other);
        _choose(RECOVERY);
        _takeOver(newKey);
        assertEq(second.keyHash(), hash);
        for (uint256 i; i < 4; i++) {
            vm.prank(CARRIER);
            accounts.finishRecovery(i % 2 == 0 ? address(second) : address(first_));
            assertEq(accounts.accountOf(hash), address(first_));
        }
        _hit(newKey); // `account` is the second one
        assertEq(counter.calls(), 1);
        // The first one goes to another key: now the key finds the second one.
        account = first_;
        _takeOver(_publicKey(address(0xA11CE3)));
        accounts.finishRecovery(address(second));
        assertEq(accounts.accountOf(hash), address(second));
    }

    /// The first one is the first that the factory heard of, whoever told it. The other stays with the key all the same.
    function test_a_stranger_may_name_the_second_account_first() public {
        bytes memory other = _publicKey(address(0xB0B));
        PostQuantumAccount first_ = account;
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        PostQuantumAccount second = _openOwn(other);
        (account, key) = (second, other);
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        first_.finishRecovery();
        vm.prank(CARRIER);
        accounts.finishRecovery(address(second));
        accounts.finishRecovery(address(first_));
        assertEq(accounts.accountOf(keccak256(newKey)), address(second));
        _hit(newKey);
        account = first_;
        _hit(newKey);
        assertEq(counter.calls(), 2);
    }

    /// Two recoveries in a row: the key in the middle obeys nobody any more, and no longer finds the account.
    function test_a_key_that_was_replaced_finds_its_own_address_again() public {
        _choose(RECOVERY);
        _takeOver(newKey);
        bytes memory third = _publicKey(address(0xA11CE3));
        _takeOver(third);
        assertEq(accounts.accountOf(keccak256(third)), address(account));
        PostQuantumAccount own = _openOwn(newKey);
        assertEq(accounts.accountOf(keccak256(newKey)), address(own));
        // Back to the key in the middle: it finds the account again, and not its own address.
        _takeOver(newKey);
        accounts.finishRecovery(address(own));
        assertEq(accounts.accountOf(keccak256(newKey)), address(account));
        assertEq(accounts.accountOf(keccak256(third)), _own(third));
    }

    /// The first key of an account took over another one, then comes back to the first.
    function test_back_to_the_first_key_with_another_account() public {
        bytes memory other = _publicKey(address(0xB0B));
        PostQuantumAccount mine = account;
        _choose(RECOVERY);
        PostQuantumAccount taken = _openOwn(other);
        bytes memory firstKey = key;
        (account, key) = (taken, other);
        _choose(RECOVERY);
        _takeOver(firstKey);
        account = mine;
        _takeOver(newKey);
        _takeOver(firstKey);
        assertEq(mine.keyHash(), first);
        assertEq(accounts.accountOf(first), address(taken));
        assertEq(accounts.accountOf(keccak256(newKey)), _own(newKey));
    }

    function _own(bytes memory by) private returns (address) {
        return vm.computeCreate2Address(0, keccak256(_code(keccak256(by))), address(accounts));
    }

    function test_the_factory_learns_it_later() public {
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY);
        account.finishRecovery();
        assertTrue(accounts.accountOf(keccak256(newKey)) != address(account));
        accounts.finishRecovery(address(account));
        assertEq(accounts.accountOf(keccak256(newKey)), address(account));
    }

    // ---------------------------------------------------------------- a stolen recovery key

    function test_a_stolen_recovery_key_is_stopped_by_any_order() public {
        _choose(RECOVERY);
        _start(RECOVERY, _publicKey(address(0xBAD)));
        skip(RECOVERY_DELAY - 1);
        vm.expectEmit(address(account));
        emit PostQuantumAccount.RecoveryCancelled(keccak256(_publicKey(address(0xBAD))));
        _do(key, address(account), "");
        skip(RECOVERY_DELAY);
        vm.expectRevert(PostQuantumAccount.NoRecovery.selector);
        account.finishRecovery();
        _choose(0); // and the stolen key is removed
        assertEq(account.recoveryKey(), 0);
        bytes memory call = _request(RECOVERY, _publicKey(address(0xBAD)));
        vm.expectRevert(PostQuantumAccount.NoRecovery.selector);
        this.bring(call);
        _hit(key);
    }

    /// Alone, it gives no order, reads nothing, and cannot choose another recovery key.
    function test_a_recovery_key_can_only_ask() public {
        _choose(RECOVERY);
        vm.expectRevert(PostQuantumAccount.OnlyByOrder.selector);
        vm.prank(CARRIER);
        account.setRecoveryKey(THIEF, "");
        Order memory order = _order(account, address(counter), abi.encodeCall(counter.hit, ()));
        bytes memory signature = _signRecovery(RECOVERY, account.hashOrder(order));
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        account.execute(order, abi.encodePacked(RECOVERY), signature);
    }

    /// An order that fails is as if it was never there: the recovery still waits.
    function test_an_order_that_fails_cancels_nothing() public {
        _choose(RECOVERY);
        _start(RECOVERY, newKey);
        Order memory order = _order(account, address(counter), abi.encodeCall(counter.fail, ()));
        bytes memory signature = _sign(key, account.hashOrder(order));
        vm.expectRevert();
        account.execute(order, key, signature);
        assertGt(_readyAt(), 0);
    }

    // ---------------------------------------------------------------- what is refused

    function test_no_recovery_without_a_recovery_key() public {
        bytes memory call = _request(0, newKey);
        vm.expectRevert(PostQuantumAccount.NoRecovery.selector);
        this.bring(call);
        vm.expectRevert(PostQuantumAccount.NoRecovery.selector);
        account.finishRecovery();
    }

    function test_another_recovery_key_is_refused() public {
        _choose(RECOVERY);
        bytes memory call = _request(THIEF, newKey);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
        assertEq(_readyAt(), 0);
    }

    /// Nobody puts the key of someone else in charge of an account.
    function test_the_new_key_must_agree() public {
        _choose(RECOVERY);
        uint256 deadline = block.timestamp;
        bytes32 message = account.hashReplaceKey(keccak256(newKey), account.recoveryNumber(), deadline);
        bytes memory other = _publicKey(address(0xBAD));
        bytes[3] memory signatures = [bytes(""), _sign(other, message), _sign(newKey, keccak256("something else"))];
        bytes memory recovery = _signRecovery(RECOVERY, message);
        for (uint256 i; i < 3; i++) {
            vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
            account.startRecovery(deadline, newKey, signatures[i], recovery);
        }
        account.startRecovery(deadline, newKey, _sign(newKey, message), recovery);
    }

    function test_a_replay_is_refused() public {
        _choose(RECOVERY);
        bytes memory call = _request(RECOVERY, newKey);
        _bring(call);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
        _hit(key); // the owner cancels: the old request does not come back either
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
    }

    /// Choosing the recovery key again, even the same one, kills what it signed before.
    function test_a_request_kept_for_later_dies_with_the_choice() public {
        _choose(RECOVERY);
        bytes memory call = _request(RECOVERY, newKey);
        _choose(RECOVERY);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
    }

    function test_an_expired_request_is_refused() public {
        _choose(RECOVERY);
        uint256 deadline = block.timestamp + 10 minutes;
        bytes memory call = _request(RECOVERY, newKey);
        vm.warp(deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.OrderExpired.selector, deadline));
        this.bring(call);
        vm.warp(deadline);
        _bring(call);
    }

    /// Every account of one owner can have the same recovery key: a request for one is nothing to the other.
    function test_a_request_for_another_account_or_chain_is_refused() public {
        _choose(RECOVERY);
        PostQuantumAccount twin = _become(address(0x7714));
        Order memory order = _order(
            twin,
            address(twin),
            abi.encodeCall(twin.setRecoveryKey, (RECOVERY, _signRecovery(RECOVERY, twin.hashRecoveryKey(RECOVERY))))
        );
        bytes memory owner = _publicKey(address(twin));
        twin.execute(order, owner, _sign(owner, twin.hashOrder(order)));
        assertEq(twin.recoveryNumber(), account.recoveryNumber());
        bytes memory call = _request(RECOVERY, newKey);
        (bool ok,) = address(twin).call(call);
        assertFalse(ok);
        vm.chainId(56);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
    }

    /// The last request waits again, in full.
    function test_a_second_request_replaces_the_first_one() public {
        _choose(RECOVERY);
        _start(RECOVERY, _publicKey(address(0xBAD)));
        skip(RECOVERY_DELAY - 1);
        _start(RECOVERY, newKey);
        skip(RECOVERY_DELAY - 1);
        vm.expectRevert();
        account.finishRecovery();
        skip(1);
        account.finishRecovery();
        assertEq(account.keyHash(), keccak256(newKey));
    }

    /// A key one byte too long, and a signature one byte too short: together they have the length that the verifier expects,
    /// which then reads other bytes as the key. The account would end up with a key that opens nothing.
    function test_a_key_and_a_signature_of_odd_lengths_are_refused() public {
        _choose(RECOVERY);
        bytes memory long = abi.encodePacked(newKey, uint8(7));
        for (uint256 deadline = block.timestamp;; deadline++) {
            bytes32 message = account.hashReplaceKey(keccak256(long), account.recoveryNumber(), deadline);
            bytes memory whole = _sign(newKey, bytes32((uint256(7) << 248) | (uint256(message) >> 8)));
            if (whole[0] != message[31]) continue; // the signer tries until the bytes fall into place
            bytes memory short = new bytes(whole.length - 1);
            for (uint256 i; i < short.length; i++) {
                short[i] = whole[i + 1];
            }
            bytes memory recovery = _signRecovery(RECOVERY, message);
            vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
            account.startRecovery(deadline, long, short, recovery);
            return;
        }
    }

    /// The page follows the life of an account by its events.
    function test_every_step_is_announced() public {
        vm.expectEmit(address(account));
        emit PostQuantumAccount.RecoveryKeySet(RECOVERY);
        _choose(RECOVERY);
        bytes memory call = _request(RECOVERY, newKey);
        vm.expectEmit(address(account));
        emit PostQuantumAccount.RecoveryStarted(keccak256(newKey), block.timestamp + RECOVERY_DELAY);
        this.bring(call);

        bytes memory third = _publicKey(address(0xA11CE3));
        PostQuantumAccount next = PostQuantumAccount(payable(accounts.accountOf(keccak256(third))));
        vm.etch(address(next), address(account).code); // to ask it for the hash
        Order memory hello = Order(address(next), 0, 30_000, 0, block.timestamp, "");
        bytes memory signature = _sign(third, next.hashOrder(hello));
        vm.etch(address(next), "");
        vm.expectEmit(address(accounts));
        emit PostQuantumAccountFactory.AccountCreated(address(next), keccak256(third));
        accounts.createAndExecute(hello, third, signature);
    }

    // ---------------------------------------------------------------- the choice of the key, and its verifier

    function test_the_verifier_is_asked_with_the_right_length() public {
        vm.etch(SLHDSA128s.VERIFIER, type(Strict).runtimeCode);
        _choose(RECOVERY);
        assertEq(account.recoveryKey(), RECOVERY);
    }

    /// A recovery key that cannot sign would be found out on the day it is needed.
    function test_a_recovery_key_that_does_not_work_is_not_taken() public {
        bytes32 message = account.hashRecoveryKey(RECOVERY);
        bytes[3] memory signatures = [bytes(""), _signRecovery(THIEF, message), _signRecovery(RECOVERY, bytes32(0))];
        for (uint256 i; i < 3; i++) {
            Order memory order =
                _order(account, address(account), abi.encodeCall(account.setRecoveryKey, (RECOVERY, signatures[i])));
            bytes memory signature = _sign(key, account.hashOrder(order));
            vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
            account.execute(order, key, signature);
        }
        assertEq(account.recoveryKey(), 0);
    }

    function test_a_missing_or_odd_verifier_gives_no_recovery() public {
        _choose(RECOVERY);
        bytes memory call = _request(RECOVERY, newKey);
        vm.etch(SLHDSA128s.VERIFIER, "");
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        this.bring(call);
        vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
        this.choose(THIEF);
        vm.etch(SLHDSA128s.VERIFIER, type(YesToAll).runtimeCode);
        vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
        this.choose(THIEF);
    }

    function testFuzz_an_altered_request_is_refused(uint256 at, uint8 bit) public {
        _choose(RECOVERY);
        bytes memory call = _request(RECOVERY, newKey);
        at = bound(at, 4, call.length - 1);
        call[at] ^= bytes1(uint8(1 << (bit % 8)));
        (bool ok,) = address(account).call(call);
        // The zeros after each signature belong to the encoding, not to what is signed.
        if (ok) assertEq(_pendingKey(), keccak256(newKey));
        else assertEq(_readyAt(), 0);
    }

    function _pendingKey() private view returns (bytes32 hash) {
        (hash,) = account.pending();
    }

    // ---------------------------------------------------------------- the factory

    function test_the_factory_finishes_nothing_by_itself() public {
        PostQuantumAccount stranger = _become(address(0xBAD)); // the right code, but made elsewhere, and it could lie
        vm.expectRevert(PostQuantumAccountFactory.UnknownAccount.selector);
        accounts.finishRecovery(address(stranger));
        accounts.finishRecovery(address(account)); // nothing waits: nothing changes
        assertEq(accounts.accountOf(first), address(account));
        assertEq(account.keyHash(), first);
    }

    /// The price of each step, without the verifiers, which cost 9,000 and 30,000 gas more on BNB Chain (BEP-736).
    function test_gas_of_a_recovery() public {
        bytes memory signature = _signRecovery(RECOVERY, account.hashRecoveryKey(RECOVERY));
        Order memory order =
            _order(account, address(account), abi.encodeCall(account.setRecoveryKey, (RECOVERY, signature)));
        signature = _sign(key, account.hashOrder(order));
        uint256 before = gasleft();
        account.execute(order, key, signature);
        emit log_named_uint("choose", before - gasleft());
        bytes memory call = _request(RECOVERY, newKey);
        before = gasleft();
        (bool ok,) = address(account).call(call);
        emit log_named_uint("start", before - gasleft());
        assertTrue(ok);
        skip(RECOVERY_DELAY);
        before = gasleft();
        accounts.finishRecovery(address(account));
        emit log_named_uint("finish", before - gasleft());
    }
}

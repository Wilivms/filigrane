// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {UserDecryptPermitV2, LibKmsVerifier} from "@fhevm/forge/_host/shared/LibKmsVerifier.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {PostQuantumAccountFactory} from "../src/account/PostQuantumAccountFactory.sol";
import "./utils/PostQuantum.sol";
import "./utils/VaultTest.sol";

/// @dev Answers whatever a test wants, to play a verifier that misbehaves.
contract OddVerifier {
    bytes private _answer;
    bool private _fails;

    function set(bytes memory answer, bool fails) external {
        (_answer, _fails) = (answer, fails);
    }

    fallback(bytes calldata) external returns (bytes memory) {
        require(!_fails);
        return _answer;
    }
}

/// @dev Says yes to one length of input and no to the rest.
contract YesTo {
    uint256 private immutable LENGTH;

    constructor(uint256 length) {
        LENGTH = length;
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        return abi.encode(input.length == LENGTH ? 1 : 0);
    }
}

/// @dev A target that notes what it received, fails on demand, or calls back with the next order of the account.
contract Target {
    error No(uint256 why);

    uint256 public calls;
    uint256 public gasSeen;
    uint256 public received;
    bytes public callback;
    bool public open;

    function hit() external payable {
        gasSeen = gasleft();
        calls++;
        received += msg.value;
    }

    function fail() external pure {
        revert No(7);
    }

    function setCallback(bytes calldata data) external {
        callback = data;
    }

    function setOpen(bool open_) external {
        open = open_;
    }

    function whenOpen() external {
        require(open);
        calls++;
    }

    function callBack() external {
        (bool ok, bytes memory out) = msg.sender.call(callback);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
    }
}

/// @dev Carries an order in a state that it arranges for it.
contract Arranger {
    function carry(Target target, address account, bytes calldata call) external returns (bool ok) {
        target.setOpen(true);
        (ok,) = account.call(call);
        target.setOpen(false);
    }
}

/// @dev Every attack on the account. The signatures are those of the stand-in: the real verifier is tested on testnet.
contract PostQuantumAccountTest is VaultTest {
    bytes4 private constant YES = 0x1626ba7e;
    bytes4 private constant NO = 0xffffffff;

    PostQuantumAccountFactory private accounts;
    PostQuantumAccount private account;
    Target private target;
    bytes private key;

    function setUp() public override {
        super.setUp();
        _standIn();
        accounts = new PostQuantumAccountFactory(RECOVERY_DELAY);
        target = new Target();
        key = _publicKey(address(0xA11CE));
        account = PostQuantumAccount(payable(accounts.accountOf(keccak256(key))));
        Order memory first = _hit();
        first.nonce = 0;
        accounts.createAndExecute(first, key, _sign(key, _digest(address(account), first)));
        assertEq(target.calls(), 1);
        assertEq(account.nonce(), 1);
    }

    /// The same hash as the account, computed apart: it also works before the account exists.
    function _digest(address who, Order memory o) private view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Filigrane Post-Quantum Account"),
                keccak256("1"),
                block.chainid,
                who
            )
        );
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

    function _hit() private view returns (Order memory) {
        uint256 nonce = address(account).code.length == 0 ? 0 : account.nonce();
        return Order(address(target), 0, 200_000, nonce, block.timestamp + 10 minutes, abi.encodeCall(target.hit, ()));
    }

    function _signed(Order memory order) private view returns (bytes memory) {
        return _sign(key, account.hashOrder(order));
    }

    function _refused(Order memory order, bytes memory publicKey, bytes memory signature) private {
        uint256 nonce = account.nonce();
        uint256 calls = target.calls();
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        account.execute(order, publicKey, signature);
        assertEq(account.nonce(), nonce);
        assertEq(target.calls(), calls);
    }

    // ---------------------------------------------------------------- orders

    function test_anyone_carries_an_order_and_gains_nothing() public {
        Order memory order = _hit();
        assertEq(account.hashOrder(order), _digest(address(account), order));
        bytes memory signature = _signed(order);
        vm.prank(OUTSIDER);
        account.execute(order, key, signature);
        assertEq(target.calls(), 2);
        order.nonce++;
        vm.prank(OUTSIDER); // the one who carried the last order cannot give one
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        account.execute(order, key, signature);
    }

    /// One change in any field and the signature is worth nothing.
    function test_an_altered_order_is_refused() public {
        bytes memory signature = _signed(_hit());
        Order memory order = _hit();
        order.target = address(vault);
        _refused(order, key, signature);
        order = _hit();
        order.value = 1;
        _refused(order, key, signature);
        order = _hit();
        order.gas--;
        _refused(order, key, signature);
        order = _hit();
        order.deadline++;
        _refused(order, key, signature);
        order = _hit();
        order.data = abi.encodeCall(target.fail, ());
        _refused(order, key, signature);
        order = _hit();
        account.execute(order, key, signature); // the next number, with the signature of the last one
        order.nonce++;
        _refused(order, key, signature);
    }

    function testFuzz_an_altered_signature_is_refused(uint256 at, uint8 bit) public {
        bytes memory signature = _signed(_hit());
        at = bound(at, 0, signature.length - 1);
        signature[at] ^= bytes1(uint8(1 << (bit % 8)));
        _refused(_hit(), key, signature);
    }

    function test_another_key_is_refused() public {
        Order memory order = _hit();
        bytes memory other = _publicKey(OUTSIDER);
        _refused(order, other, _sign(other, account.hashOrder(order)));
        _refused(order, key, _sign(other, account.hashOrder(order)));
    }

    function test_a_replay_is_refused() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        account.execute(order, key, signature);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.WrongNonce.selector, 2));
        account.execute(order, key, signature);
        order.nonce = 9; // nor out of its turn
        signature = _signed(order);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.WrongNonce.selector, 2));
        account.execute(order, key, signature);
    }

    function test_an_order_for_another_chain_is_refused() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        vm.chainId(56);
        _refused(order, key, signature);
    }

    /// Two accounts with the same key: an order for one is nothing to the other.
    function test_an_order_for_another_account_is_refused() public {
        PostQuantumAccount twin = new PostQuantumAccount(account.keyHash(), RECOVERY_DELAY);
        Order memory order = _order(twin, address(target), abi.encodeCall(target.hit, ()));
        order.nonce = account.nonce();
        bytes memory signature = _sign(key, twin.hashOrder(order));
        _refused(order, key, signature);
    }

    function test_an_expired_order_is_refused() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        vm.warp(order.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.OrderExpired.selector, order.deadline));
        account.execute(order, key, signature);
        vm.warp(order.deadline);
        account.execute(order, key, signature);
    }

    function test_a_shorter_or_longer_signature_or_key_is_refused() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        _refused(order, key, "");
        _refused(order, key, abi.encodePacked(signature, uint8(0)));
        assembly ("memory-safe") {
            mstore(signature, 3308)
        }
        _refused(order, key, signature);
        _refused(order, "", signature);
    }

    /// The last byte of the key moved to the front of the message: the verifier would read the same 5,293 bytes.
    function test_the_lengths_are_checked_before_the_verifier() public {
        bytes memory short = new bytes(1951);
        PostQuantumAccount odd = new PostQuantumAccount(keccak256(short), RECOVERY_DELAY);
        Order memory order = _order(odd, address(target), abi.encodeCall(target.hit, ()));
        vm.etch(MLDSA65.VERIFIER, type(OddVerifier).runtimeCode);
        OddVerifier(MLDSA65.VERIFIER).set(abi.encode(1), false);
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        odd.execute(order, short, new bytes(3310));
    }

    function test_a_failed_order_says_why_and_changes_nothing() public {
        Order memory order = _hit();
        order.data = abi.encodeCall(target.fail, ());
        bytes memory signature = _signed(order);
        vm.expectRevert(abi.encodeWithSelector(Target.No.selector, 7));
        account.execute(order, key, signature);
        assertEq(account.nonce(), 1);
        Order memory next = _hit(); // another order takes its number, and the failed one is dead
        account.execute(next, key, _signed(next));
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.WrongNonce.selector, 2));
        account.execute(order, key, signature);
    }

    /// An order that failed is still a signed order: whoever kept it can bring it back in a state they arrange. The owner
    /// ends that with another order of the same number.
    function test_a_failed_order_can_come_back_until_another_takes_its_number() public {
        Order memory order = _hit();
        order.data = abi.encodeCall(target.whenOpen, ());
        bytes memory call = abi.encodeCall(account.execute, (order, key, _signed(order)));
        (bool ok,) = address(account).call(call);
        assertFalse(ok);
        Arranger arranger = new Arranger();
        uint256 snapshot = vm.snapshotState();
        assertTrue(arranger.carry(target, address(account), call));
        vm.revertToState(snapshot);
        Order memory nothing = Order(address(account), 0, 30_000, order.nonce, block.timestamp, "");
        account.execute(nothing, key, _signed(nothing));
        assertFalse(arranger.carry(target, address(account), call));
    }

    /// Someone brings the order before the carrier. The carrier's transaction fails, and this event says that the order was
    /// carried out all the same, so that nobody signs it a second time.
    function test_the_event_names_the_order_that_was_carried_out() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        vm.expectEmit(address(account));
        emit PostQuantumAccount.Executed(1, address(target), account.hashOrder(order));
        vm.prank(OUTSIDER);
        account.execute(order, key, signature);
        vm.prank(CARRIER);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.WrongNonce.selector, 2));
        account.execute(order, key, signature);
    }

    /// The same with a large order and small steps: what the CALL itself costs, and the 1/63 that the EVM keeps, both count.
    function test_the_carrier_cannot_shave_a_large_order() public {
        Order memory order = _hit();
        (order.gas, order.value) = (6_000_000, 1);
        vm.deal(address(account), 1);
        bytes memory call = abi.encodeCall(account.execute, (order, key, _signed(order)));
        uint256 passed;
        for (uint256 gas_ = 6_000_000; gas_ < 6_250_000; gas_ += 1_000) {
            uint256 snapshot = vm.snapshotState();
            vm.cool(address(target));
            (bool ok,) = address(account).call{gas: gas_}(call);
            if (ok) {
                passed++;
                assertGe(target.gasSeen(), order.gas - 200, "the call received less than what was signed");
            }
            vm.revertToState(snapshot);
        }
        assertGt(passed, 10);
    }

    /// A carrier who pays for too little gas cannot turn an order into another result.
    function test_the_carrier_cannot_starve_an_order() public {
        Order memory order = _hit();
        bytes memory call = abi.encodeCall(account.execute, (order, key, _signed(order)));
        for (uint256 gas_ = 60_000; gas_ < 400_000; gas_ += 5_000) {
            uint256 snapshot = vm.snapshotState();
            (bool ok,) = address(account).call{gas: gas_}(call);
            if (ok) assertGe(target.gasSeen(), order.gas - 200, "the call received less than what was signed");
            assertEq(account.nonce(), ok ? 2 : 1);
            vm.revertToState(snapshot);
        }
        (bool done,) = address(account).call{gas: 400_000}(call);
        assertTrue(done);
    }

    function test_an_order_cannot_be_given_during_another() public {
        Order memory inner = _hit();
        inner.nonce = 2;
        bytes memory next = abi.encodeCall(account.execute, (inner, key, _signed(inner)));
        target.setCallback(next);
        Order memory order = _hit();
        (order.gas, order.data) = (2_000_000, abi.encodeCall(target.callBack, ()));
        bytes memory signature = _signed(order);
        vm.expectRevert(bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        account.execute(order, key, signature);
    }

    function test_the_value_is_the_one_signed() public {
        vm.deal(address(account), 3 ether);
        Order memory order = _hit();
        order.value = 1 ether;
        account.execute(order, key, _signed(order));
        assertEq(target.received(), 1 ether);
        assertEq(address(account).balance, 2 ether);
        order = Order(OUTSIDER, 1 ether, 0, 2, block.timestamp, "");
        account.execute(order, key, _signed(order));
        assertEq(OUTSIDER.balance, 1 ether);
    }

    function test_data_needs_a_contract() public {
        Order memory order = _hit();
        order.target = OUTSIDER;
        bytes memory signature = _signed(order);
        vm.expectRevert(abi.encodeWithSelector(PostQuantumAccount.NoContract.selector, OUTSIDER));
        account.execute(order, key, signature);
    }

    // ---------------------------------------------------------------- the verifier

    function test_an_odd_answer_of_the_verifier_is_a_refusal() public {
        Order memory order = _hit();
        bytes memory signature = _signed(order);
        bytes[6] memory answers =
            [bytes(""), abi.encode(0), abi.encode(2), abi.encode(type(uint256).max), new bytes(31), abi.encode(1, 1)];
        vm.etch(MLDSA65.VERIFIER, type(OddVerifier).runtimeCode);
        for (uint256 i; i < answers.length; i++) {
            OddVerifier(MLDSA65.VERIFIER).set(answers[i], false);
            _refused(order, key, signature);
        }
        OddVerifier(MLDSA65.VERIFIER).set(abi.encode(1), true);
        _refused(order, key, signature);
        vm.etch(MLDSA65.VERIFIER, "");
        _refused(order, key, signature);
    }

    function test_no_account_without_a_verifier() public {
        bytes memory other = _publicKey(OUTSIDER);
        bytes32 hash = keccak256(other);
        address there = accounts.accountOf(hash);
        Order memory order = _hit();
        order.nonce = 0;
        bytes memory signature = _sign(other, _digest(there, order));
        vm.etch(MLDSA65.VERIFIER, "");
        vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
        accounts.createAndExecute(order, other, signature);
        vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
        new PostQuantumAccount(hash, RECOVERY_DELAY);
        vm.etch(MLDSA65.VERIFIER, type(OddVerifier).runtimeCode);
        OddVerifier(MLDSA65.VERIFIER).set(abi.encode(1), false); // one that says yes to everything
        vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
        accounts.createAndExecute(order, other, signature);
        // or to one of the two questions
        for (uint256 i; i < 2; i++) {
            vm.etch(MLDSA65.VERIFIER, address(new YesTo(i * 5293)).code);
            vm.expectRevert(PostQuantumAccount.VerifierMissing.selector);
            accounts.createAndExecute(order, other, signature);
        }
        vm.etch(MLDSA65.VERIFIER, type(OddVerifier).runtimeCode);
        OddVerifier(MLDSA65.VERIFIER).set(abi.encode(0), false); // one that never says yes
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        accounts.createAndExecute(order, other, signature);
        assertEq(there.code.length, 0);
    }

    function test_only_the_key_opens_its_account() public {
        bytes memory other = _publicKey(OUTSIDER);
        Order memory order = _hit();
        order.nonce = 0;
        bytes memory wrong = _sign(key, _digest(accounts.accountOf(keccak256(other)), order));
        vm.expectRevert(PostQuantumAccount.WrongSignature.selector);
        accounts.createAndExecute(order, other, wrong);
        order = _hit(); // the factory also carries later orders
        assertEq(accounts.createAndExecute(order, key, _signed(order)), address(account));
        assertEq(target.calls(), 2);
    }

    /// A refused loan and an accepted one cost the same when an order carries them, from the same state.
    function test_a_refused_loan_carried_by_an_order_costs_the_same_gas() public {
        _deposit(0, 100e8);
        _become(L1);
        uint256 id = _propose(Rank.Senior, L1, 0, due, 0);
        uint256 snapshot = vm.snapshotState();
        (uint256 accepted, uint256 yes) = _lendGas(id, 1 * M);
        vm.revertToState(snapshot);
        (uint256 refused, uint256 no) = _lendGas(id, 90_000_000 * M);
        assertEq(yes, DONE);
        assertEq(no, NOT_COVERED);
        assertEq(accepted, refused);
    }

    function _lendGas(uint256 id, uint64 x) private returns (uint256 used, uint256 outcome) {
        (externalEuint64 h, bytes memory p) = _enc(L1, x);
        PostQuantumAccount lender = PostQuantumAccount(payable(L1));
        Order memory order = _order(lender, address(vault), abi.encodeCall(vault.lend, (id, h, p)));
        bytes memory signature = _sign(_publicKey(L1), lender.hashOrder(order));
        bytes memory data = abi.encodeCall(lender.execute, (order, _publicKey(L1), signature));
        uint256 before = gasleft();
        (bool ok, bytes memory out) = L1.call(data);
        used = before - gasleft();
        assertTrue(ok);
        for (uint256 i; i < data.length; i++) {
            used -= data[i] == 0 ? 4 : 16;
        }
        outcome = _outcome(abi.decode(abi.decode(out, (bytes)), (uint256)));
    }

    // ---------------------------------------------------------------- read permissions

    function _zama() private view returns (bytes32) {
        return LibKmsVerifier.hostDomainSeparator(ZamaConfig.getBscCoprocessorConfig().KMSVerifierAddress);
    }

    function _permit() private view returns (UserDecryptPermitV2 memory p) {
        address[] memory contracts = new address[](1);
        contracts[0] = address(vault);
        p = UserDecryptPermitV2(address(account), new bytes(800), contracts, block.timestamp, 1 days, hex"02");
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

    /// Zama's own rule, as its test library writes it: 250,000 gas at most for the answer of the contract.
    function zamaChecks(UserDecryptPermitV2 memory p, bytes memory signature) public view {
        LibKmsVerifier.requireUserSignatureV2(_zama(), p, signature);
    }

    function test_zama_accepts_the_read_permission_of_the_key() public {
        UserDecryptPermitV2 memory p = _permit();
        (bytes32 struct_, bytes32 request) = _request(p);
        (, string memory name, string memory version, uint256 chainId, address where,,) = account.eip712Domain();
        bytes32 permission = keccak256(abi.encode(keccak256("ReadPermission(bytes32 request)"), request));
        bytes32 domain = LibKmsVerifier.domainSeparatorFrom(name, version, chainId, where);
        permission = keccak256(abi.encodePacked(hex"1901", domain, permission));
        bytes memory proof = abi.encodePacked(struct_, key, _sign(key, permission));
        this.zamaChecks(p, proof);
        assertEq(account.isValidSignature(request, proof), YES);
        p.durationSeconds++; // the request is not the one that was signed
        vm.expectRevert();
        this.zamaChecks(p, proof);
        PostQuantumAccount twin = new PostQuantumAccount(account.keyHash(), RECOVERY_DELAY);
        assertEq(twin.isValidSignature(request, proof), NO);
        bytes memory other = _publicKey(OUTSIDER);
        proof = abi.encodePacked(struct_, other, _sign(other, account.hashReadPermission(request)));
        assertEq(account.isValidSignature(request, proof), NO);
        proof = abi.encodePacked(struct_, key, _sign(key, account.hashReadPermission(request)));
        assertEq(account.isValidSignature(request, abi.encodePacked(proof, uint8(0))), NO);
        assertEq(account.isValidSignature(request, ""), NO);
        vm.chainId(56);
        vm.expectRevert(); // Zama's contract is elsewhere on that chain
        account.isValidSignature(request, proof);
    }

    function test_an_order_and_a_read_permission_never_replace_each_other() public {
        Order memory order = _hit();
        bytes32 hash = account.hashOrder(order);
        _refused(order, key, _sign(key, account.hashReadPermission(hash)));
        (bytes32 struct_, bytes32 request) = _request(_permit());
        bytes memory proof = abi.encodePacked(struct_, key, _signed(order));
        assertEq(account.isValidSignature(hash, proof), NO);
        assertEq(account.isValidSignature(request, proof), NO);
        proof = abi.encodePacked(struct_, key, _sign(key, request)); // the bare hash is not a permission either
        assertEq(account.isValidSignature(request, proof), NO);
    }

    /// Other contracts trust ERC-1271 too: tokens for an approval, markets for a sale. The key cannot sign for them even
    /// if someone makes it sign the wrong hash.
    function test_a_read_permission_is_good_for_zama_only() public view {
        bytes32 approval = keccak256("Permit(...)");
        bytes32 token = keccak256("the domain of a token");
        bytes32 request = keccak256(abi.encodePacked(hex"1901", token, approval));
        bytes memory proof = abi.encodePacked(approval, key, _sign(key, account.hashReadPermission(request)));
        assertEq(account.isValidSignature(request, proof), NO);
    }
}

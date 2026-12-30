// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC5267} from "@openzeppelin/contracts/interfaces/IERC5267.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {WebAuthn} from "@openzeppelin/contracts/utils/cryptography/WebAuthn.sol";
import {Rank} from "../VaultTypes.sol";
import {Order} from "./PostQuantumAccount.sol";

/// @notice The only three things a guard can ask for.
enum GuardAction {
    ConfirmShortfall,
    ConfirmOverdue,
    Collect
}

interface IGuardedVault {
    function confirmShortfall() external;
    function confirmOverdue(Rank rank) external;
    function collect(Rank rank) external;
}

/// @notice An ordinary key that watches one vault for the owner of the account.
struct Guard {
    address vault;
    uint40 until;
    uint8 powers; // one bit per GuardAction
    uint48 nonce; // of its next order. Choosing the guard again moves it, so its last order does not come back
}

/// @param rank Ignored for a shortfall.
struct GuardOrder {
    address vault;
    GuardAction action;
    Rank rank;
    uint256 nonce;
    uint256 deadline;
}

/// @title An account that obeys the wallets and the passkeys of its owner, who only sign: anyone brings the order.
/// @dev The address follows from the first key. Every key has full power: it can add a key and remove another. The rules
///      of an order are those of PostQuantumAccount. That contract is not shared here: accounts exist whose address
///      follows from its exact code.
///      A key is 32 bytes for a wallet (its address) and 64 bytes for a passkey (the two halves of its P-256 point).
contract SignedAccount is EIP712, IERC1271, ReentrancyGuardTransient {
    error OrderExpired(uint256 deadline);
    error WrongNonce(uint256 expected);
    error WrongSignature();
    error NotEnoughGas(uint256 needed);
    error NoContract(address target);
    error OnlyByOrder();
    error KeyExists();
    error UnknownKey();
    error TooManyKeys();
    error LastKey();
    error InvalidGuard();
    error NotAllowed();

    /// @param order What was signed. If someone else brought the order first, this shows that it was carried out.
    event Executed(uint256 indexed nonce, address indexed target, bytes32 order);
    event KeyAdded(bytes32 indexed keyHash);
    event KeyRemoved(bytes32 indexed keyHash);
    event GuardSet(address indexed guard, address indexed vault, uint40 until, uint8 powers);
    event GuardRemoved(address indexed guard);
    event GuardExecuted(address indexed guard, uint256 indexed nonce, GuardAction action, Rank rank);

    bytes32 private constant ORDER =
        keccak256("Order(address target,uint256 value,uint256 gas,uint256 nonce,uint256 deadline,bytes data)");
    /// @dev Each one is a type of its own, so that none can be used as another.
    bytes32 private constant READ_PERMISSION = keccak256("ReadPermission(bytes32 request)");
    bytes32 private constant JOIN = keccak256("JoinAccount(bytes32 keyHash)");
    bytes32 private constant GUARD_ORDER =
        keccak256("GuardOrder(address vault,uint8 action,uint8 rank,uint256 nonce,uint256 deadline)");
    bytes32 private constant DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant WALLET = 32;
    uint256 private constant PASSKEY = 64;
    uint256 private constant MAX_KEYS = 8;
    uint256 private constant MAX_GUARD_TIME = 365 days;
    /// @dev What CALL itself may cost: a cold address, some value, an address never used before.
    uint256 private constant CALL_COST = 40_000;

    /// @notice The number that the next order must carry.
    uint256 public nonce;
    uint256 public keyCount;
    /// @notice By keccak256 of the key.
    mapping(bytes32 => bool) public isKey;
    mapping(address => Guard) private _guards;

    /// @dev Only an order of this account, to itself.
    modifier onlyByOrder() {
        require(msg.sender == address(this), OnlyByOrder());
        _;
    }

    constructor(bytes32 firstKeyHash) EIP712("Filigrane Account", "1") {
        _add(firstKeyHash);
    }

    receive() external payable {}

    // ---------------------------------------------------------------- orders of the owner

    /// @notice Carries out one order. Reverts with the reason of the call if the call fails.
    function execute(Order calldata order, bytes calldata key, bytes calldata signature)
        external
        nonReentrant
        returns (bytes memory answer)
    {
        require(block.timestamp <= order.deadline, OrderExpired(order.deadline));
        require(order.nonce == nonce, WrongNonce(nonce));
        bytes32 hash = hashOrder(order);
        require(isKey[keccak256(key)] && _signed(hash, key, signature), WrongSignature());
        require(order.data.length == 0 || order.target.code.length != 0, NoContract(order.target));
        nonce = order.nonce + 1;

        bytes memory data = order.data;
        uint256 needed = order.gas + order.gas / 63 + CALL_COST;
        require(gasleft() >= needed, NotEnoughGas(needed));
        bool done;
        (done, answer) = order.target.call{value: order.value, gas: order.gas}(data);
        if (!done) {
            assembly ("memory-safe") {
                revert(add(answer, 32), mload(answer))
            }
        }
        emit Executed(order.nonce, order.target, hash);
    }

    // ---------------------------------------------------------------- keys

    /// @notice Adds a key with full power.
    /// @param signature The new key says that it joins this account (`hashJoin`). Without it, someone could put the key
    ///        of a victim in its own account, for the victim to find it there and fund it. It also proves that the key works.
    function addKey(bytes calldata key, bytes calldata signature) external onlyByOrder {
        bytes32 keyHash = keccak256(key);
        require(keyCount < MAX_KEYS, TooManyKeys());
        require(_signed(hashJoin(keyHash), key, signature), WrongSignature());
        _add(keyHash);
    }

    function removeKey(bytes32 keyHash) external onlyByOrder {
        require(isKey[keyHash], UnknownKey());
        require(keyCount > 1, LastKey());
        isKey[keyHash] = false;
        keyCount--;
        emit KeyRemoved(keyHash);
    }

    function _add(bytes32 keyHash) private {
        require(!isKey[keyHash], KeyExists());
        isKey[keyHash] = true;
        keyCount++;
        emit KeyAdded(keyHash);
    }

    // ---------------------------------------------------------------- guard

    /// @notice Lets an ordinary key ask one vault for a few things, until a date. Replaces what it could do before.
    /// @param powers One bit per GuardAction.
    function setGuard(address guard, address vault, uint40 until, uint8 powers) external onlyByOrder {
        require(guard != address(0) && vault != address(this) && vault.code.length != 0, InvalidGuard());
        require(until > block.timestamp && until <= block.timestamp + MAX_GUARD_TIME, InvalidGuard());
        require(powers != 0 && powers >> (uint8(type(GuardAction).max) + 1) == 0, InvalidGuard());
        Guard storage g = _guards[guard];
        (g.vault, g.until, g.powers) = (vault, until, powers);
        g.nonce++;
        emit GuardSet(guard, vault, until, powers);
    }

    /// @notice At once: what the guard has already signed is refused too.
    function removeGuard(address guard) external onlyByOrder {
        _guards[guard].until = 0;
        emit GuardRemoved(guard);
    }

    function guardOf(address guard) external view returns (Guard memory) {
        return _guards[guard];
    }

    /// @notice Carries out one order of a guard. What a sale pays comes to this account and nowhere else.
    function executeAsGuard(GuardOrder calldata order, bytes calldata signature) external nonReentrant {
        (address guard, ECDSA.RecoverError error,) = ECDSA.tryRecoverCalldata(hashGuardOrder(order), signature);
        Guard storage g = _guards[guard];
        require(error == ECDSA.RecoverError.NoError && block.timestamp < g.until, NotAllowed());
        require(g.vault == order.vault && (g.powers >> uint8(order.action)) & 1 == 1, NotAllowed());
        require(block.timestamp <= order.deadline, OrderExpired(order.deadline));
        require(order.nonce == g.nonce, WrongNonce(g.nonce));
        g.nonce++;
        IGuardedVault vault = IGuardedVault(order.vault);
        if (order.action == GuardAction.ConfirmShortfall) vault.confirmShortfall();
        else if (order.action == GuardAction.ConfirmOverdue) vault.confirmOverdue(order.rank);
        else vault.collect(order.rank);
        emit GuardExecuted(guard, order.nonce, order.action, order.rank);
    }

    // ---------------------------------------------------------------- what is signed

    function hashOrder(Order calldata o) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(ORDER, o.target, o.value, o.gas, o.nonce, o.deadline, keccak256(o.data)))
        );
    }

    /// @notice What a new key signs to join this account.
    function hashJoin(bytes32 keyHash) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(JOIN, keyHash)));
    }

    function hashGuardOrder(GuardOrder calldata o) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(GUARD_ORDER, o.vault, o.action, o.rank, o.nonce, o.deadline)));
    }

    /// @notice What a passkey signs to let Zama's network decrypt for this account. A wallet signs the request itself, so
    ///         that its owner can read it: that request names this account.
    /// @param request The EIP-712 hash of the decryption request.
    function hashReadPermission(bytes32 request) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(READ_PERMISSION, request)));
    }

    // ---------------------------------------------------------------- reading

    /// @notice ERC-1271, for Zama's decryption requests only.
    /// @dev `proof` is the struct hash of the request, the key and the signature. The struct hash shows that the request
    ///      belongs to Zama's decryption domain on this chain: no other contract can take this answer for an approval.
    function isValidSignature(bytes32 request, bytes calldata proof) external view returns (bytes4) {
        uint256 keyEnd = 32 + (proof.length == 32 + WALLET + 65 ? WALLET : PASSKEY);
        if (proof.length <= keyEnd) return 0xffffffff;
        bytes32 expected = keccak256(abi.encodePacked(hex"1901", _decryptionDomain(), bytes32(proof[:32])));
        bytes calldata key = proof[32:keyEnd];
        if (request != expected || !isKey[keccak256(key)]) return 0xffffffff;
        bytes32 message = key.length == WALLET ? request : hashReadPermission(request);
        return _signed(message, key, proof[keyEnd:]) ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }

    /// @dev Says nothing about the rights of the key.
    function _signed(bytes32 message, bytes calldata key, bytes calldata signature) private view returns (bool) {
        if (key.length == WALLET) {
            (address signer, ECDSA.RecoverError error,) = ECDSA.tryRecoverCalldata(message, signature);
            return error == ECDSA.RecoverError.NoError && uint256(bytes32(key)) == uint160(signer);
        }
        if (key.length != PASSKEY) return false;
        (bool readable, WebAuthn.WebAuthnAuth calldata auth) = WebAuthn.tryDecodeAuth(signature);
        // Asks for the check of the user, by a finger, a face or a code. The browser binds the passkey to the site.
        return readable && WebAuthn.verify(abi.encodePacked(message), auth, bytes32(key[:32]), bytes32(key[32:]));
    }

    /// @dev Read from Zama's contract, so that it follows Zama. A request carries the id of this chain instead of the id of
    ///      Zama's own chain.
    function _decryptionDomain() private view returns (bytes32) {
        address zama = ZamaConfig.getBscCoprocessorConfig().KMSVerifierAddress;
        (, string memory name, string memory version,, address decryption,,) = IERC5267(zama).eip712Domain();
        return
            keccak256(abi.encode(DOMAIN, keccak256(bytes(name)), keccak256(bytes(version)), block.chainid, decryption));
    }
}

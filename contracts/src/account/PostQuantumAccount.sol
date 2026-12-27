// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC5267} from "@openzeppelin/contracts/interfaces/IERC5267.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {MLDSA65} from "./MLDSA65.sol";

/// @notice What the account must do once. The signature covers every field, the account and the chain.
/// @param gas What the call receives, no less: a carrier cannot make it fail by paying for too little.
struct Order {
    address target;
    uint256 value;
    uint256 gas;
    uint256 nonce;
    uint256 deadline;
    bytes data;
}

/// @title An account that obeys one ML-DSA-65 key and nothing else.
/// @dev No owner, no upgrade, no recovery: a lost key is a lost account. Anyone may bring a signed order and pay its gas,
///      without changing it. They choose the moment: an order that fails changes nothing, and whoever kept it can bring it
///      again until its deadline, in a state they arrange. Another order with the same number ends it, even an empty one.
contract PostQuantumAccount is EIP712, IERC1271, ReentrancyGuardTransient {
    error VerifierMissing();
    error OrderExpired(uint256 deadline);
    error WrongNonce(uint256 expected);
    error WrongSignature();
    error NotEnoughGas(uint256 needed);
    error NoContract(address target);

    /// @param order What was signed. If someone else brought the order first, this shows that it was carried out.
    event Executed(uint256 indexed nonce, address indexed target, bytes32 order);

    bytes32 private constant ORDER =
        keccak256("Order(address target,uint256 value,uint256 gas,uint256 nonce,uint256 deadline,bytes data)");
    /// @dev Another type than an order, so that neither can be used as the other.
    bytes32 private constant READ_PERMISSION = keccak256("ReadPermission(bytes32 request)");
    bytes32 private constant DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    /// @dev What CALL itself may cost: a cold address, some value, an address never used before.
    uint256 private constant CALL_COST = 40_000;

    /// @notice keccak256 of the only public key this account accepts.
    bytes32 public immutable keyHash;
    /// @notice The number that the next order must carry.
    uint256 public nonce;

    constructor(bytes32 keyHash_) EIP712("Filigrane Post-Quantum Account", "1") {
        require(MLDSA65.available(), VerifierMissing());
        keyHash = keyHash_;
    }

    receive() external payable {}

    /// @notice Carries out one order. Reverts with the reason of the call if the call fails.
    function execute(Order calldata order, bytes calldata publicKey, bytes calldata signature)
        external
        nonReentrant
        returns (bytes memory answer)
    {
        require(block.timestamp <= order.deadline, OrderExpired(order.deadline));
        require(order.nonce == nonce, WrongNonce(nonce));
        bytes32 hash = hashOrder(order);
        require(_signed(hash, publicKey, signature), WrongSignature());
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

    /// @notice What the key signs for an order.
    function hashOrder(Order calldata o) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(ORDER, o.target, o.value, o.gas, o.nonce, o.deadline, keccak256(o.data)))
        );
    }

    /// @notice What the key signs to let Zama's network decrypt for this account.
    /// @param request The EIP-712 hash of the decryption request.
    function hashReadPermission(bytes32 request) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(READ_PERMISSION, request)));
    }

    /// @notice ERC-1271, for Zama's decryption requests only.
    /// @dev `proof` is the struct hash of the request, the public key and the signature. The struct hash shows that the
    ///      request belongs to Zama's decryption domain on this chain. Without it, a read permission could be a token
    ///      approval in disguise, for any contract that trusts ERC-1271.
    function isValidSignature(bytes32 request, bytes calldata proof) external view returns (bytes4) {
        uint256 keyEnd = 32 + MLDSA65.PUBLIC_KEY;
        if (proof.length != keyEnd + MLDSA65.SIGNATURE) return 0xffffffff;
        bytes32 expected = keccak256(abi.encodePacked(hex"1901", _decryptionDomain(), bytes32(proof[:32])));
        if (request != expected) return 0xffffffff;
        bool valid = _signed(hashReadPermission(request), proof[32:keyEnd], proof[keyEnd:]);
        return valid ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }

    function _signed(bytes32 message, bytes calldata publicKey, bytes calldata signature) private view returns (bool) {
        return keccak256(publicKey) == keyHash && MLDSA65.verify(publicKey, message, signature);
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

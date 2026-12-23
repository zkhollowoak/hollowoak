// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PoseidonT3} from "poseidon-solidity/PoseidonT3.sol";

interface IVerifier {
    function verifyProof(
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[8] calldata signals
    ) external view returns (bool);
}

/// @title Hollowoak shielded pool
/// @notice No owner, no pause, no upgrade. Deposits end on a fixed date; withdrawals never do.
contract Hollowoak is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 public constant LEVELS = 32;
    uint256 public constant MAX_AMOUNT = 2 ** 119;
    /// XWing ciphertext (1120) + nonce (24) + sealed note (68) + tag (16)
    uint256 public constant NOTE_BYTES = 1228;

    struct Proof {
        uint256[2] a;
        uint256[2][2] b;
        uint256[2] c;
        uint256 root;
        uint256[2] nullifiers;
        uint256[2] commitments;
    }

    struct ExtData {
        address asset; // address(0) is ETH
        int256 amount; // > 0 deposit, < 0 withdrawal, 0 private transfer
        address recipient;
        address relayer;
        uint256 fee;
        bytes note0;
        bytes note1;
    }

    IVerifier public immutable verifier;
    address public immutable token;
    uint256 public immutable ethCap;
    uint256 public immutable tokenCap;
    uint256 public immutable depositsUntil;

    uint256 public nextIndex;
    uint256 public root;
    /// @dev Roots never expire: the tree only grows, so an old root proves nothing false.
    mapping(uint256 => bool) public knownRoot;
    mapping(uint256 => bool) public spent;
    mapping(address => uint256) public held;
    uint256[LEVELS] private filled;
    uint256[LEVELS] private zeros;

    event NoteAdded(uint256 indexed index, uint256 commitment, bytes note);
    event NoteSpent(uint256 indexed nullifier);
    event Moved(address indexed asset, int256 amount, address recipient, address relayer, uint256 fee);

    error BadAsset();
    error BadAmount();
    error BadFee();
    error BadNote();
    error BadProof();
    error BadRecipient();
    error BadValue();
    error CapReached();
    error DepositsClosed();
    error PaymentFailed();
    error Spent();
    error TreeFull();
    error UnknownRoot();

    constructor(IVerifier verifier_, address token_, uint256 ethCap_, uint256 tokenCap_, uint256 depositsUntil_) {
        if (token_ == address(0) || depositsUntil_ <= block.timestamp) revert BadValue();
        verifier = verifier_;
        token = token_;
        ethCap = ethCap_;
        tokenCap = tokenCap_;
        depositsUntil = depositsUntil_;

        uint256 z = uint256(keccak256("hollowoak.empty")) % FIELD;
        for (uint256 i; i < LEVELS; ++i) {
            zeros[i] = z;
            z = PoseidonT3.hash([z, z]);
        }
        root = z;
        knownRoot[z] = true;
    }

    function extDataHash(ExtData calldata ext) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, address(this), ext))) % FIELD;
    }

    function transact(Proof calldata p, ExtData calldata ext) external payable nonReentrant {
        if (ext.note0.length != NOTE_BYTES || ext.note1.length != NOTE_BYTES) revert BadNote();
        if (!knownRoot[p.root]) revert UnknownRoot();

        uint256 publicAmount = _checkAmounts(ext);

        for (uint256 i; i < 2; ++i) {
            if (spent[p.nullifiers[i]]) revert Spent();
            spent[p.nullifiers[i]] = true;
            emit NoteSpent(p.nullifiers[i]);
        }

        // The generated verifier rejects any signal >= FIELD, so nullifiers have one encoding.
        uint256[8] memory s = [
            p.root,
            publicAmount,
            uint256(uint160(ext.asset)),
            extDataHash(ext),
            p.nullifiers[0],
            p.nullifiers[1],
            p.commitments[0],
            p.commitments[1]
        ];
        if (!verifier.verifyProof(p.a, p.b, p.c, s)) revert BadProof();

        _insert(p.commitments[0], p.commitments[1], ext.note0, ext.note1);
        _settle(ext);
    }

    function _checkAmounts(ExtData calldata ext) private view returns (uint256) {
        if (ext.asset != address(0) && ext.asset != token) revert BadAsset();
        if (ext.fee >= MAX_AMOUNT || (ext.fee > 0 && ext.relayer == address(0))) revert BadFee();

        if (ext.amount > 0) {
            if (block.timestamp >= depositsUntil) revert DepositsClosed();
            if (ext.fee != 0) revert BadFee();
            uint256 amount = uint256(ext.amount);
            if (amount >= MAX_AMOUNT) revert BadAmount();
            if (msg.value != (ext.asset == address(0) ? amount : 0)) revert BadValue();
            if (held[ext.asset] + amount > (ext.asset == address(0) ? ethCap : tokenCap)) revert CapReached();
            return amount;
        }

        if (msg.value != 0) revert BadValue();
        if (ext.amount <= -int256(MAX_AMOUNT)) revert BadAmount();
        uint256 out = uint256(-ext.amount) + ext.fee;
        if (ext.amount < 0 && (ext.recipient == address(0) || ext.recipient == address(this))) revert BadRecipient();
        // asset 0 is also ETH, so a pure transfer always presents 0 and says nothing about the asset.
        if (out == 0) {
            if (ext.asset != address(0)) revert BadAsset();
            return 0;
        }
        return FIELD - out;
    }

    function _settle(ExtData calldata ext) private {
        if (ext.amount > 0) {
            uint256 amount = uint256(ext.amount);
            held[ext.asset] += amount;
            if (ext.asset != address(0)) {
                uint256 before = IERC20(token).balanceOf(address(this));
                IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
                if (IERC20(token).balanceOf(address(this)) - before != amount) revert BadAmount();
            }
        } else {
            uint256 amount = uint256(-ext.amount);
            held[ext.asset] -= amount + ext.fee;
            _pay(ext.asset, ext.recipient, amount);
            _pay(ext.asset, ext.relayer, ext.fee);
        }
        emit Moved(ext.asset, ext.amount, ext.recipient, ext.relayer, ext.fee);
    }

    function _pay(address asset, address to, uint256 amount) private {
        if (amount == 0) return;
        if (asset == address(0)) {
            (bool ok, ) = to.call{value: amount}("");
            if (!ok) revert PaymentFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }

    /// @dev Leaves enter in pairs, so the first level needs no storage.
    function _insert(uint256 left, uint256 right, bytes calldata note0, bytes calldata note1) private {
        uint256 index = nextIndex;
        if (index + 2 > 2 ** LEVELS) revert TreeFull();
        nextIndex = index + 2;

        uint256 node = PoseidonT3.hash([left, right]);
        uint256 pos = index >> 1;
        for (uint256 i = 1; i < LEVELS; ++i) {
            if (pos & 1 == 0) {
                filled[i] = node;
                node = PoseidonT3.hash([node, zeros[i]]);
            } else {
                node = PoseidonT3.hash([filled[i], node]);
            }
            pos >>= 1;
        }
        root = node;
        knownRoot[node] = true;
        emit NoteAdded(index, left, note0);
        emit NoteAdded(index + 1, right, note1);
    }
}

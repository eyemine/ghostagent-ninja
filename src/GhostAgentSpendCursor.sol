// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title GhostAgentSpendCursor — ERC-8312 spend cursor
 * @notice Enforces xDAI spend limits for GhostAgent autonomous workers.
 *
 * Architecture
 * ─────────────────────────────────────────────────────────────────────────────
 * Each cursor "scope" (e.g. erc8048:fakenormie:0) has exactly one registered
 * capabilityRoot — the keccak256 hash of a Leaf struct committed at registration
 * time. Single-leaf trees use capRoot = leafHash directly (capProof = []).
 *
 * Leaf { scopeId, subCap, asset, issuer }
 *   leafHash  = keccak256(abi.encode(scopeId, subCap, asset, issuer))
 *   capRoot   = merkleRoot(leaves) — single-leaf: capRoot = leafHash
 *
 * advanceCursor verifies:
 *   1. Merkle membership of the supplied Leaf against the registered capRoot
 *   2. Headroom: leafSpent + amount <= subCap
 *   3. Nullifier: keccak256(encodedWitness) not previously consumed
 *      (double-draw prevention — hardening fix per casaislabs audit, 2026-06-30)
 *
 * NOTE: BIP-340 Schnorr signature verification against `issuer` is performed
 * off-chain by the WitnessChamber oracle. On-chain enforcement focuses on the
 * Merkle capRoot and headroom metering. Full on-chain BIP-340 verification is
 * a planned upgrade (post-Chiado → mainnet hardening sprint).
 *
 * @dev Reconstructed from ABI + script artefacts. Source was not committed
 *      during initial testnet deploy. This is the authoritative source for the
 *      hardened redeployment.
 */
contract GhostAgentSpendCursor {

    // ── Data structures ────────────────────────────────────────────────────────

    struct Leaf {
        bytes32 scopeId;
        uint256 subCap;
        address asset;
        bytes32 issuer;
    }

    /**
     * @dev AdvanceWitness is ABI-encoded and passed as `encodedWitness`.
     *   receiptProof = abi.encode(px, rx, s, cursorId, nonce, payee, safeAddress)
     *   receiptId    = nonce (off-chain draw-once identifier, included for indexing)
     */
    struct AdvanceWitness {
        Leaf      leaf;
        bytes32[] capProof;
        uint256   amount;
        bytes32   receiptId;
        bytes     receiptProof;
    }

    // ── State ──────────────────────────────────────────────────────────────────

    /** cursorId => capabilityRoot (Merkle root of allowed spend leaves). Immutable after registration. */
    mapping(bytes32 => bytes32) public capabilityRoot;

    /** cursorId => leafScopeId => cumulative amount spent (wei) */
    mapping(bytes32 => mapping(bytes32 => uint256)) public leafSpent;

    /**
     * @notice Spent nullifiers (keccak256 of encodedWitness).
     * @dev Hardening fix: prevents double-draw if the off-chain envelope store
     *      is replayed or forked. Previously enforced only by the session envelope.
     *      Audit finding: casaislabs / babyblueviper1, 2026-06-30.
     */
    mapping(bytes32 => bool) public nullifierSpent;

    // ── Events ─────────────────────────────────────────────────────────────────

    event Register(bytes32 indexed id, bytes32 capRoot);
    event AdvanceCursor(bytes32 indexed id, bytes32 indexed receiptId, uint256 amount, bytes32 nullifier);

    // ── Errors ─────────────────────────────────────────────────────────────────

    error AlreadyRegistered();
    error InvalidLeafProof();
    error HeadroomExceeded();
    error NullifierAlreadySpent(bytes32 nullifier);

    // ── Registration ───────────────────────────────────────────────────────────

    /**
     * @notice Register an immutable capability root for a cursor scope.
     * @param id      Cursor scope identifier (e.g. keccak256("erc8048:fakenormie:0"))
     * @param capRoot Merkle root of the leaf set. Single-leaf: capRoot = leafHash.
     */
    function register(bytes32 id, bytes32 capRoot) external {
        if (capabilityRoot[id] != bytes32(0)) revert AlreadyRegistered();
        capabilityRoot[id] = capRoot;
        emit Register(id, capRoot);
    }

    // ── Draw ───────────────────────────────────────────────────────────────────

    /**
     * @notice Execute a spend draw against a registered cursor.
     * @param id              Cursor scope identifier (must be registered).
     * @param encodedWitness  ABI-encoded AdvanceWitness struct.
     */
    function advanceCursor(bytes32 id, bytes calldata encodedWitness) external {
        AdvanceWitness memory w = abi.decode(encodedWitness, (AdvanceWitness));

        // 1. Nullifier check — prevents double-draw (casaislabs hardening)
        bytes32 nullifier = keccak256(encodedWitness);
        if (nullifierSpent[nullifier]) revert NullifierAlreadySpent(nullifier);

        // 2. Verify leaf membership against registered capabilityRoot
        bytes32 leafHash = keccak256(abi.encode(
            w.leaf.scopeId, w.leaf.subCap, w.leaf.asset, w.leaf.issuer
        ));
        bytes32 root = _computeRoot(leafHash, w.capProof);
        if (root != capabilityRoot[id]) revert InvalidLeafProof();

        // 3. Headroom enforcement
        uint256 currentSpent = leafSpent[id][w.leaf.scopeId];
        if (currentSpent + w.amount > w.leaf.subCap) revert HeadroomExceeded();

        // 4. Commit nullifier and increment spend meter (CEI pattern)
        nullifierSpent[nullifier] = true;
        leafSpent[id][w.leaf.scopeId] = currentSpent + w.amount;

        emit AdvanceCursor(id, w.receiptId, w.amount, nullifier);
    }

    // ── Internal ───────────────────────────────────────────────────────────────

    /** Standard sorted-pair Merkle root computation. capProof = [] for single-leaf trees. */
    function _computeRoot(bytes32 leaf, bytes32[] memory proof) internal pure returns (bytes32) {
        bytes32 current = leaf;
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 sibling = proof[i];
            current = current < sibling
                ? keccak256(abi.encodePacked(current, sibling))
                : keccak256(abi.encodePacked(sibling, current));
        }
        return current;
    }
}

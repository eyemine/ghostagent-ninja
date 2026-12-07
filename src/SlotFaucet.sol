// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ERC-721 interface — the faucet only ever transfers.
interface IERC721Minimal {
    function transferFrom(address from, address to, uint256 tokenId) external;
    function safeTransferFrom(address from, address to, uint256 tokenId) external;
    function ownerOf(uint256 tokenId) external view returns (address);
}

/// @title SlotFaucet
/// @notice Permissionless NFT dispenser for live events. The owner loads inventory
///         (approve + deposit), opens the faucet at the moment of the demo, and
///         visitors claim one item each, paying their own gas. Selection is
///         pseudo-random (slot-machine flavour) from the remaining inventory.
///         One per address. No fees, no admin beyond loading/opening/sweeping.
///
///         Threat honesty: prevrandao is validator-influenceable and irrelevant
///         here — the prizes are a handful of giveaway NFTs at a meetup, not a
///         jackpot. The one-per-address rule is sybilable in theory; in practice
///         the inventory is gone before anyone farms it meaningfully at a live event.
contract SlotFaucet {
    address public immutable owner;
    IERC721Minimal public immutable collection;

    uint256[] private _inventory;
    mapping(address => bool) public hasClaimed;
    bool public open;

    event Deposited(uint256 indexed tokenId);
    event Claimed(address indexed who, uint256 indexed tokenId);
    event Swept(uint256 indexed tokenId, address indexed to);
    event Opened(bool open);

    error NotOwner();
    error Closed();
    error Empty();
    error AlreadyClaimed();
    error NotHeld();

    constructor(address _collection) {
        require(_collection != address(0), "SlotFaucet: zero collection");
        owner = msg.sender;
        collection = IERC721Minimal(_collection);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ── loading ─────────────────────────────────────────────────────────────

    /// @notice Pull one token into the inventory. Requires prior approval of
    ///         this contract on the collection. Plain transferFrom is used so
    ///         depositing never reenters a malicious receiver — there is none.
    function deposit(uint256 tokenId) external onlyOwner {
        collection.transferFrom(msg.sender, address(this), tokenId);
        _inventory.push(tokenId);
        emit Deposited(tokenId);
    }

    function depositBatch(uint256[] calldata tokenIds) external onlyOwner {
        for (uint256 i; i < tokenIds.length; i++) {
            collection.transferFrom(msg.sender, address(this), tokenIds[i]);
            _inventory.push(tokenIds[i]);
            emit Deposited(tokenIds[i]);
        }
    }

    // ── dispensing ──────────────────────────────────────────────────────────

    function setOpen(bool _open) external onlyOwner {
        open = _open;
        emit Opened(_open);
    }

    /// @notice Claim one random item from the remaining inventory.
    ///         State is fully updated before the transfer, so the safe-transfer
    ///         callback into the recipient cannot reenter a second claim.
    function claim() external {
        if (!open) revert Closed();
        if (hasClaimed[msg.sender]) revert AlreadyClaimed();
        uint256 n = _inventory.length;
        if (n == 0) revert Empty();

        // effects first
        hasClaimed[msg.sender] = true;

        // pseudo-random pick, swap-and-pop removal
        uint256 idx = uint256(
            keccak256(abi.encode(block.prevrandao, msg.sender, n, block.timestamp))
        ) % n;
        uint256 tokenId = _inventory[idx];
        _inventory[idx] = _inventory[n - 1];
        _inventory.pop();

        // interaction last
        collection.safeTransferFrom(address(this), msg.sender, tokenId);
        emit Claimed(msg.sender, tokenId);
    }

    // ── recovery ────────────────────────────────────────────────────────────

    /// @notice Take back one inventory item (e.g. leftovers after the event).
    function sweep(uint256 tokenId, address to) external onlyOwner {
        uint256 n = _inventory.length;
        for (uint256 i; i < n; i++) {
            if (_inventory[i] == tokenId) {
                _inventory[i] = _inventory[n - 1];
                _inventory.pop();
                collection.safeTransferFrom(address(this), to, tokenId);
                emit Swept(tokenId, to);
                return;
            }
        }
        revert NotHeld();
    }

    /// @notice Rescue a token the contract holds that never went through
    ///         deposit() (e.g. someone safe-transferred one in directly).
    function rescue(uint256 tokenId, address to) external onlyOwner {
        collection.safeTransferFrom(address(this), to, tokenId);
        emit Swept(tokenId, to);
    }

    // ── views for the claim UI ──────────────────────────────────────────────

    function inventorySize() external view returns (uint256) {
        return _inventory.length;
    }

    /// @notice Full remaining inventory — small by design (tens of items),
    ///         lets the UI show live "prizes left" without an indexer.
    function inventory() external view returns (uint256[] memory) {
        return _inventory;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @title FakeNormies
/// @notice Free-mint collection on Gnosis Chain. Owner sponsors all gas.
///         Users pay for tier upgrades in USDC on Base via FakeNormiesPayments.sol.
///         The ghostagent.ninja relay bridges payments: on confirmed Base payment
///         it calls setTier() here.
///
///         Tiers:
///           0 = Basic   — free with mint
///           1 = Pro     — 10 USDC on Base (one-time)
///           2 = Premium — 24 USDC on Base (annual)
///
///         Supply starts at 100. Owner can extend to 1000 via extendSupply().
///         Deployed on Gnosis Chain (chain 100).
contract FakeNormies is ERC721, Ownable {

    // ── Constants ─────────────────────────────────────────────────────────────

    uint256 public constant HARD_CAP = 1000;
    uint256 public maxSupply = 100;

    // ── Storage ──────────────────────────────────────────────────────────────

    uint256 private _totalMinted;

    mapping(uint256 => uint8)   public tokenTier;
    mapping(uint256 => uint256) public premiumExpiry;
    string private _baseTokenURI;

    // ── Events ────────────────────────────────────────────────────────────────

    /// @dev Relay listens to spawn ERC-6551 + Safe + beacon + ERC-8004.
    event AgentMinted(uint256 indexed tokenId, address indexed to);
    event TierSet(uint256 indexed tokenId, uint8 tier, uint256 premiumExpiry);
    event BaseURISet(string newBaseURI);

    // ── Constructor ───────────────────────────────────────────────────────────

    constructor() ERC721("FakeNormies", "FNORM") Ownable(msg.sender) {}

    // ── Minting (owner-sponsored) ─────────────────────────────────────────────

    /// @notice Owner mints one token to a recipient. We pay the xDAI gas.
    function mintTo(address to) external onlyOwner {
        require(_totalMinted < maxSupply, "sold out");
        uint256 tokenId = _totalMinted++;
        _safeMint(to, tokenId);
        emit AgentMinted(tokenId, to);
    }

    /// @notice Batch mint to multiple recipients in one tx.
    function batchMintTo(address[] calldata recipients) external onlyOwner {
        require(_totalMinted + recipients.length <= maxSupply, "exceeds supply");
        for (uint256 i = 0; i < recipients.length; i++) {
            uint256 tokenId = _totalMinted++;
            _safeMint(recipients[i], tokenId);
            emit AgentMinted(tokenId, recipients[i]);
        }
    }

    /// @notice Extend supply cap (incremental, up to HARD_CAP).
    function extendSupply(uint256 newMax) external onlyOwner {
        require(newMax > maxSupply, "must exceed current");
        require(newMax <= HARD_CAP, "exceeds hard cap");
        maxSupply = newMax;
    }

    // ── Tier management (relay-only via owner) ────────────────────────────────

    /// @notice Called by the relay after confirming Base USDC payment.
    ///         For Premium pass the new expiry timestamp; for Pro pass 0.
    function setTier(uint256 tokenId, uint8 tier, uint256 expiry) external onlyOwner {
        require(tier <= 2, "invalid tier");
        require(tokenId < _totalMinted, "token not minted");
        tokenTier[tokenId] = tier;
        if (tier == 2) premiumExpiry[tokenId] = expiry;
        emit TierSet(tokenId, tier, expiry);
    }

    // ── Effective tier (respects Premium expiry) ──────────────────────────────

    /// @notice Returns the live tier, downgrading expired Premium to Pro.
    function effectiveTier(uint256 tokenId) public view returns (uint8) {
        uint8 t = tokenTier[tokenId];
        if (t == 2 && block.timestamp > premiumExpiry[tokenId]) return 1;
        return t;
    }

    // ── Feature Gating ────────────────────────────────────────────────────────

    function canAccessFeature(uint256 tokenId, string calldata feature) external view returns (bool) {
        uint8 tier = effectiveTier(tokenId);
        bytes32 f = keccak256(bytes(feature));

        if (f == keccak256("email_send")) return true;
        if (f == keccak256("chat"))       return true;
        if (f == keccak256("delegation")) return true;  // demo Safe at Basic; real Safe at Pro+
        if (f == keccak256("api_access")) return tier >= 1;
        if (f == keccak256("treasury"))   return tier >= 2;
        if (f == keccak256("cdr_vault"))  return tier >= 2;

        return true;
    }

    // ── Metadata ──────────────────────────────────────────────────────────────

    function setBaseURI(string calldata newBaseURI) external onlyOwner {
        _baseTokenURI = newBaseURI;
        emit BaseURISet(newBaseURI);
    }

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function totalMinted() external view returns (uint256) {
        return _totalMinted;
    }

}

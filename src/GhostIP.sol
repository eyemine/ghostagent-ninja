// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { ERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @title GhostIP
/// @notice Self-sovereign IP registry + license tokens. Replaces Story Protocol's
///         IP asset + LicenseToken with one immutable, admin-free contract.
///
///         - register():  bind a contentHash (the attestation document) + terms URI
///           to an owner (agent Safe or EOA). Provenance lives in the attestation;
///           this contract is the enforceable on-chain index.
///         - issue():     IP owner grants a license NFT directly.
///         - mint():      public paid mint when price > 0 — proceeds forwarded to
///           the asset's splits address (GhostSplits or any recipient).
///         - licensedBalanceOf(): read used by Lit evmContractConditions to gate
///           decryption of encrypted content for license holders.
///
///         No owner role, no pause, no upgrade. Terms URIs point at IPFS documents.
contract GhostIP is ERC721 {
    struct IPAsset {
        address owner;
        bytes32 contentHash; // keccak256 of the canonical attestation document
        string termsURI;     // ipfs://… license terms document
        address splits;      // proceeds recipient (GhostSplits or plain address)
        uint256 price;       // public mint price in native token; 0 = owner-only
    }

    struct License {
        uint256 ipId;
        string termsURI;     // per-license terms override ("" = inherit asset terms)
    }

    uint256 public nextIpId = 1;
    uint256 public nextLicenseId = 1;

    mapping(uint256 => IPAsset) public assets;
    mapping(uint256 => License) public licenses;
    mapping(uint256 => mapping(address => uint256)) internal _licensedBalance;

    event IPRegistered(
        uint256 indexed ipId,
        address indexed owner,
        bytes32 contentHash,
        string termsURI
    );
    event LicenseIssued(
        uint256 indexed licenseId,
        uint256 indexed ipId,
        address indexed to,
        string termsURI
    );
    event IPTermsUpdated(uint256 indexed ipId, string termsURI, address splits, uint256 price);

    constructor() ERC721("GhostIP License", "GLICENSE") {}

    // ── IP registration ──────────────────────────────────────────────────
    function register(
        bytes32 contentHash,
        string calldata termsURI,
        address splits,
        uint256 price
    ) external returns (uint256 ipId) {
        ipId = nextIpId++;
        assets[ipId] = IPAsset(msg.sender, contentHash, termsURI, splits, price);
        emit IPRegistered(ipId, msg.sender, contentHash, termsURI);
    }

    function setTerms(uint256 ipId, string calldata termsURI, address splits, uint256 price) external {
        IPAsset storage a = assets[ipId];
        require(a.owner == msg.sender, "GhostIP: not asset owner");
        a.termsURI = termsURI;
        a.splits = splits;
        a.price = price;
        emit IPTermsUpdated(ipId, termsURI, splits, price);
    }

    function transferIP(uint256 ipId, address to) external {
        IPAsset storage a = assets[ipId];
        require(a.owner == msg.sender, "GhostIP: not asset owner");
        require(to != address(0), "GhostIP: zero address");
        a.owner = to;
    }

    // ── Licenses ─────────────────────────────────────────────────────────
    function issue(uint256 ipId, address to, string calldata termsURI) external returns (uint256) {
        require(assets[ipId].owner == msg.sender, "GhostIP: not asset owner");
        return _mintLicense(ipId, to, termsURI);
    }

    function mint(uint256 ipId) external payable returns (uint256) {
        IPAsset memory a = assets[ipId];
        require(a.owner != address(0), "GhostIP: unknown asset");
        require(a.price > 0, "GhostIP: not for sale");
        require(msg.value >= a.price, "GhostIP: underpaid");
        address payTo = a.splits == address(0) ? a.owner : a.splits;
        (bool ok, ) = payTo.call{ value: msg.value }("");
        require(ok, "GhostIP: payout failed");
        return _mintLicense(ipId, msg.sender, "");
    }

    function _mintLicense(uint256 ipId, address to, string memory termsURI) internal returns (uint256 licenseId) {
        licenseId = nextLicenseId++;
        licenses[licenseId] = License(ipId, termsURI);
        _safeMint(to, licenseId);
        emit LicenseIssued(licenseId, ipId, to, termsURI);
    }

    // ── Lit gating read ──────────────────────────────────────────────────
    /// @notice License count per (asset, holder). Used as a Lit access condition:
    ///         licensedBalanceOf(ipId, :userAddress) > 0  →  allow decrypt.
    function licensedBalanceOf(uint256 ipId, address holder) external view returns (uint256) {
        return _licensedBalance[ipId][holder];
    }

    // keep per-asset license counts in sync across mint/burn/transfer
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        uint256 ipId = licenses[tokenId].ipId;
        if (from != address(0) && from != to) {
            unchecked { _licensedBalance[ipId][from]--; }
        }
        if (to != address(0) && from != to) {
            _licensedBalance[ipId][to]++;
        }
        return super._update(to, tokenId, auth);
    }
}

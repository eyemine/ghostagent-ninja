// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { ERC721 } from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import { Base64 } from "@openzeppelin/contracts/utils/Base64.sol";
import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";

/// @title FakeNormie
/// @notice Hackathon demo NFT for testing the GhostAgent delegate.xyz proxy flow.
///
///   • Free public mint — anyone can mint to themselves or a friend.
///   • Max 1 per wallet (to keep the demo clean; owner can override via adminMint).
///   • On-chain SVG art (odd/even pixel-art variants) — zero IPFS dependency.
///   • Deployed on Gnosis mainnet (cheap xDAI gas, same chain as the delegate registry).
///
/// Used exclusively for demonstrating:
///   1. token-level ERC-721 delegation via Delegate V2
///   2. nftmail.box proxy inbox access (cold vault → hot Farcaster wallet)
///
/// NOT a real NFT collection. No monetary value.
contract FakeNormie is ERC721 {
    using Strings for uint256;

    address public immutable owner;
    uint256 public totalMinted;
    uint256 public constant MAX_SUPPLY = 100;

    /// @dev Bitmap of claimed tokenIds 0-99. Bit i set = tokenId i is taken.
    uint128 public claimedBitmap;

    /// @dev 1 per wallet for public mint
    mapping(address => bool) public hasMinted;

    event Minted(address indexed to, uint256 indexed tokenId);

    error AlreadyMinted();
    error MaxSupplyReached();
    error NotOwner();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address _owner) ERC721("FakeNormie", "FNORM") {
        owner = _owner;
        // Collection is capped at 100 — no special token reservations needed
    }

    // ── Public mint (1 per wallet) ───────────────────────────────────────────

    function mint() external returns (uint256 tokenId) {
        if (hasMinted[msg.sender]) revert AlreadyMinted();
        tokenId = _randomId(msg.sender);
        hasMinted[msg.sender] = true;
        _mint(msg.sender, tokenId);
        emit Minted(msg.sender, tokenId);
    }

    /// @notice Mint to a specific address (for gasless treasury relay)
    function mintTo(address to) external returns (uint256 tokenId) {
        if (hasMinted[to]) revert AlreadyMinted();
        tokenId = _randomId(to);
        hasMinted[to] = true;
        _mint(to, tokenId);
        emit Minted(to, tokenId);
    }

    // ── Admin mint (owner only — mints any tokenId, bypasses 1-per-wallet) ──

    function adminMint(address to, uint256 tokenId) external onlyOwner {
        if (tokenId >= MAX_SUPPLY) revert MaxSupplyReached();
        uint128 bit = uint128(1) << uint128(tokenId);
        if (claimedBitmap & bit == 0) {
            claimedBitmap |= bit;
            totalMinted++;
        }
        _mint(to, tokenId);
        emit Minted(to, tokenId);
    }

    // ── Internal helpers ─────────────────────────────────────────────────────

    /// @dev Pseudo-random tokenId 0-99 using blockhash + sender + totalMinted.
    ///      Probes linearly from a random start until a free slot is found.
    ///      Safe for a 100-token hackathon demo — not suitable for high-value drops.
    function _randomId(address to) internal returns (uint256 id) {
        if (totalMinted >= MAX_SUPPLY) revert MaxSupplyReached();
        uint256 start = uint256(keccak256(abi.encodePacked(
            blockhash(block.number - 1), to, totalMinted
        ))) % MAX_SUPPLY;
        uint128 bitmap = claimedBitmap;
        for (uint256 i = 0; i < MAX_SUPPLY; i++) {
            uint256 candidate = (start + i) % MAX_SUPPLY;
            if (bitmap & (uint128(1) << uint128(candidate)) == 0) {
                claimedBitmap = bitmap | (uint128(1) << uint128(candidate));
                totalMinted++;
                return candidate;
            }
        }
        revert MaxSupplyReached();
    }

    // ── On-chain SVG art — pixel-art "FAKE NORMIE" ────────────────────────────
    // Odd tokenIds: dark-on-white. Even tokenIds: white-on-dark (inverted).
    // Paths use the original coordinate space from the Inkscape SVG (viewBox 0 0 640000 640000).

    string private constant _SVG_PATH_ODD =
        "m 18.93,126.97 h 160.45 v 60.17 H 79.1 V 167.08 H 59.04 v 20.06 H 79.1 v 60.17 H 59.04 v 60.17 H 79.1 v 20.06 H 59.04 v 40.11 H 79.1 v 60.17 H 38.99 V 387.71 H 18.93 V 307.48 H 38.99 V 267.37 H 18.93 Z m 220.62,0 h 60.17 v 40.11 h 20.06 v 60.17 h 20.06 v 20.06 h -20.06 v 60.17 h 20.06 v -20.06 h 20.06 v 40.11 h -20.06 v 20.06 h -40.11 v 20.06 h -20.06 v 20.06 H 219.5 v 40.11 h -20.06 v -20.06 h -20.06 v 20.06 h -20.06 v -60.17 h 20.06 v -60.17 h 40.11 v -20.06 h -20.06 v -40.11 h 20.06 v 20.06 h 20.06 v -20.06 h 20.06 v 40.11 h -20.06 v 40.11 h 20.06 v 20.06 h -20.06 v 20.06 h 20.06 v -20.06 h 20.06 v -20.06 h 20.06 V 267.36 H 279.67 V 247.3 h -20.06 v -40.11 h -20.06 v 20.06 h -20.06 v -40.11 h 40.11 v -20.06 h -20.06 v -40.11 z m 160.45,0 h 40.11 v 20.06 h -20.06 v 20.06 h 20.06 v -20.06 h 20.06 v 80.23 h 20.06 V 207.2 h 40.11 v -40.11 h 20.06 v -40.11 h 60.17 v 60.17 h -20.06 v 20.06 h -20.06 v 20.06 h -20.06 v 20.06 h -40.11 v 80.23 h -20.06 v 20.06 H 460.16 V 307.51 H 440.1 v 60.17 h -20.06 v 20.06 h 20.06 v 40.11 H 399.99 V 307.51 h 20.06 V 287.45 H 399.99 V 126.97 Z m 220.62,0 H 720.9 v 20.06 h 40.11 v 20.06 h 20.06 v 20.06 H 680.79 v 60.17 h 20.06 v 20.06 h 20.06 v 20.06 h 40.11 v 20.06 h -80.23 v 60.17 h 100.28 v 20.06 h -40.11 v 20.06 h 40.11 v 20.06 H 620.62 V 307.51 h 20.06 v -20.06 h -20.06 z m 140.4,0 h 20.06 v 20.06 H 761.02 Z M 420.06,227.25 v 40.11 h 60.17 V 247.3 h -40.11 v -20.06 h -20.06 z m -300.85,20.06 h 40.11 v 60.17 H 79.09 v -40.11 h 40.11 v -20.06 z m 381.07,80.23 h 40.11 v 20.06 h 20.06 v 40.11 h 20.06 v -20.06 h 20.06 v 60.17 H 560.46 V 407.76 H 540.4 v 20.06 h -20.06 v -40.11 h -20.06 v -20.06 h 20.06 v -20.06 h -20.06 v -20.06 z m -160.45,20.05 h 20.06 v 20.06 h -20.06 z m -40.11,20.06 h 40.11 v 20.06 h 40.11 v 40.11 H 359.88 V 407.76 H 319.77 V 387.7 h -20.06 v -20.06 z m 140.39,0 h 20.06 v 20.06 H 440.11 Z M 38.98,467.93 h 20.06 v 40.11 H 79.1 v 40.11 h 20.06 v -80.23 h 40.11 v 120.34 h -20.06 v 20.06 H 99.15 V 588.26 H 59.04 v 80.23 H 18.93 V 568.21 H 38.99 V 548.15 H 18.93 v -40.11 h 20.06 v -40.11 z m 120.34,0 h 20.06 v 20.06 h 20.06 v -20.06 h 40.11 v 20.06 h 20.06 v -20.06 h 20.06 V 668.5 H 159.33 V 467.93 Z m 140.4,0 h 60.17 v 20.06 h 20.06 v -20.06 h 20.06 v 60.17 h -20.06 v -20.06 h -40.11 v 20.06 h -20.06 v -20.06 h -20.06 z m 120.34,0 h 20.06 v 20.06 h 20.06 v 20.06 h -20.06 v 20.06 h -20.06 v -60.17 z m 120.34,0 h 40.11 V 568.21 H 540.4 v 20.06 H 520.34 V 668.5 H 480.23 V 588.27 H 460.17 V 668.5 H 359.89 v -60.17 h -20.06 v -20.06 h 20.06 v -20.06 h -20.06 v 20.06 h -20.06 v 20.06 h 20.06 V 668.5 H 299.72 V 528.1 h 20.06 v 20.06 h 40.11 V 528.1 h 20.06 v 60.17 h 20.06 v 40.11 h 20.06 v -80.23 h 60.17 v 20.06 h 20.06 v -20.06 h -20.06 v -20.06 h 40.11 v -40.11 h 20.06 v -20.06 z m 60.17,0 h 60.17 v 20.06 h 20.06 v 20.06 h -20.06 v 140.4 h 20.06 v 20.06 h -40.11 v -20.06 h -20.06 v -140.4 h -20.06 v -40.11 z m 100.28,0 h 80.23 v 40.11 h -20.06 v -20.06 h -20.06 v 40.11 H 720.9 v -20.06 h -20.06 v -40.11 z m -501.42,40.12 v 140.4 h 20.06 v -20.06 h 20.06 V 508.05 h -40.11 z m 501.42,20.05 h 20.06 v 40.11 h 40.11 v -20.06 h 20.06 v 40.11 h -40.11 v 40.11 H 700.86 V 528.09 Z M 540.4,588.27 h 40.11 v 60.17 h -20.06 v 20.06 h -20.06 v -40.11 h 20.06 v -20.06 h -20.06 v -20.06 z m -421.19,20.06 h 20.06 V 668.5 H 99.16 v -40.11 h 20.06 v -20.06 z m 641.81,20.05 h 20.06 v 40.11 h -60.17 v -20.06 h 40.11 v -20.06 z m -160.45,20.06 h 20.06 v 20.06 h -20.06 z";

    string private constant _SVG_PATH_EVEN =
        "m 18.93,126.97 h 160.45 v 60.17 H 79.1 V 167.08 H 59.04 v 20.06 H 79.1 v 60.17 H 59.04 v 60.17 H 79.1 v 20.06 H 59.04 v 40.11 H 79.1 v 60.17 H 38.99 V 387.71 H 18.93 V 307.48 H 38.99 V 267.37 H 18.93 Z m 220.62,0 h 60.17 v 40.11 h 20.06 v 60.17 h 20.06 v 20.06 h -20.06 v 60.17 h 20.06 v -20.06 h 20.06 v 40.11 h -20.06 v 20.06 h -40.11 v 20.06 h -20.06 v 20.06 H 219.5 v 40.11 h -20.06 v -20.06 h -20.06 v 20.06 h -20.06 v -60.17 h 20.06 v -60.17 h 40.11 v -20.06 h -20.06 v -40.11 h 20.06 v 20.06 h 20.06 v -20.06 h 20.06 v 40.11 h -20.06 v 40.11 h 20.06 v 20.06 h -20.06 v 20.06 h 20.06 v -20.06 h 20.06 v -20.06 h 20.06 V 267.36 H 279.67 V 247.3 h -20.06 v -40.11 h -20.06 v 20.06 h -20.06 v -40.11 h 40.11 v -20.06 h -20.06 v -40.11 z m 160.45,0 h 40.11 v 20.06 h -20.06 v 20.06 h 20.06 v -20.06 h 20.06 v 80.23 h 20.06 V 207.2 h 40.11 v -40.11 h 20.06 v -40.11 h 60.17 v 60.17 h -20.06 v 20.06 h -20.06 v 20.06 h -20.06 v 20.06 h -40.11 v 80.23 h -20.06 v 20.06 H 460.16 V 307.51 H 440.1 v 60.17 h -20.06 v 20.06 h 20.06 v 40.11 H 399.99 V 307.51 h 20.06 V 287.45 H 399.99 V 126.97 Z m 220.62,0 H 720.9 v 20.06 h 40.11 v 20.06 h 20.06 v 20.06 H 680.79 v 60.17 h 20.06 v 20.06 h 20.06 v 20.06 h 40.11 v 20.06 h -80.23 v 60.17 h 100.28 v 20.06 h -40.11 v 20.06 h 40.11 v 20.06 H 620.62 V 307.51 h 20.06 v -20.06 h -20.06 z m 140.4,0 h 20.06 v 20.06 H 761.02 Z M 420.06,227.25 v 40.11 h 60.17 V 247.3 h -40.11 v -20.06 h -20.06 z m -300.85,20.06 h 40.11 v 60.17 H 79.09 v -40.11 h 40.11 v -20.06 z m 381.07,80.23 h 40.11 v 20.06 h 20.06 v 40.11 h 20.06 v -20.06 h 20.06 v 60.17 H 560.46 V 407.76 H 540.4 v 20.06 h -20.06 v -40.11 h -20.06 v -20.06 h 20.06 v -20.06 h -20.06 v -20.06 z m -160.45,20.05 h 20.06 v 20.06 h -20.06 z m -40.11,20.06 h 40.11 v 20.06 h 40.11 v 40.11 H 359.88 V 407.76 H 319.77 V 387.7 h -20.06 v -20.06 z m 140.39,0 h 20.06 v 20.06 H 440.11 Z M 38.98,467.93 h 20.06 v 40.11 H 79.1 v 40.11 h 20.06 v -80.23 h 40.11 v 120.34 h -20.06 v 20.06 H 99.15 V 588.26 H 59.04 v 80.23 H 18.93 V 568.21 H 38.99 V 548.15 H 18.93 v -40.11 h 20.06 v -40.11 z m 120.34,0 h 20.06 v 20.06 h 20.06 v -20.06 h 40.11 v 20.06 h 20.06 v -20.06 h 20.06 V 668.5 H 159.33 V 467.93 Z m 140.4,0 h 60.17 v 20.06 h 20.06 v -20.06 h 20.06 v 60.17 h -20.06 v -20.06 h -40.11 v 20.06 h -20.06 v -20.06 h -20.06 z m 120.34,0 h 20.06 v 20.06 h 20.06 v 20.06 h -20.06 v 20.06 h -20.06 v -60.17 z m 120.34,0 h 40.11 V 568.21 H 540.4 v 20.06 H 520.34 V 668.5 H 480.23 V 588.27 H 460.17 V 668.5 H 359.89 v -60.17 h -20.06 v -20.06 h 20.06 v -20.06 h -20.06 v 20.06 h -20.06 v 20.06 h 20.06 V 668.5 H 299.72 V 528.1 h 20.06 v 20.06 h 40.11 V 528.1 h 20.06 v 60.17 h 20.06 v 40.11 h 20.06 v -80.23 h 60.17 v 20.06 h 20.06 v -20.06 h -20.06 v -20.06 h 40.11 v -40.11 h 20.06 v -20.06 z m 60.17,0 h 60.17 v 20.06 h 20.06 v 20.06 h -20.06 v 140.4 h 20.06 v 20.06 h -40.11 v -20.06 h -20.06 v -140.4 h -20.06 v -40.11 z m 100.28,0 h 80.23 v 40.11 h -20.06 v -20.06 h -20.06 v 40.11 H 720.9 v -20.06 h -20.06 v -40.11 z m -501.42,40.12 v 140.4 h 20.06 v -20.06 h 20.06 V 508.05 h -40.11 z m 501.42,20.05 h 20.06 v 40.11 h 40.11 v -20.06 h 20.06 v 40.11 h -40.11 v 40.11 H 700.86 V 528.09 Z M 540.4,588.27 h 40.11 v 60.17 h -20.06 v 20.06 h -20.06 v -40.11 h 20.06 v -20.06 h -20.06 v -20.06 z m -421.19,20.06 h 20.06 V 668.5 H 99.16 v -40.11 h 20.06 v -20.06 z m 641.81,20.05 h 20.06 v 40.11 h -60.17 v -20.06 h 40.11 v -20.06 z m -160.45,20.06 h 20.06 V 668.5 H 600.57 Z M 800,0 H 0 v 800 h 800 z";

    string private constant _SVG_OPEN_ODD =
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 840' width='400' height='400'>"
        "<rect width='800' height='840' fill='white'/>"
        "<path fill='#49494b' d='";

    string private constant _SVG_OPEN_EVEN =
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 800' width='400' height='400'>"
        "<rect width='800' height='800' fill='#49494b'/>"
        "<path fill='white' d='";

    string private constant _SVG_CLOSE = "'/></svg>";

    // ── Metadata ──────────────────────────────────────────────────────────────

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        bool isOdd = (tokenId % 2 == 1);

        string memory name = string(abi.encodePacked("FakeNormie #", tokenId.toString()));

        string memory svg = string(abi.encodePacked(
            isOdd ? _SVG_OPEN_ODD : _SVG_OPEN_EVEN,
            isOdd ? _SVG_PATH_ODD : _SVG_PATH_EVEN,
            _SVG_CLOSE
        ));

        string memory json = string(abi.encodePacked(
            '{"name":"', name, '",',
            '"description":"Hackathon demo NFT for testing token-level ERC-721 delegation via delegate.xyz V2 and the GhostAgent nftmail.box proxy inbox. Not a real Normie. No monetary value.",',
            '"image":"data:image/svg+xml;base64,', Base64.encode(bytes(svg)), '",',
            '"attributes":[',
                '{"trait_type":"Collection","value":"FakeNormie"},',
                '{"trait_type":"Purpose","value":"Hackathon Demo"},',
                '{"trait_type":"Chain","value":"Gnosis"},',
                '{"trait_type":"Variant","value":"', isOdd ? "Dark on White" : "White on Dark", '"}',
            ']}'
        ));

        return string(abi.encodePacked(
            "data:application/json;base64,",
            Base64.encode(bytes(json))
        ));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title FakeNormiesPayments
/// @notice Accepts Base USDC payments for FakeNormies tier upgrades.
///         Deployed on Base (chain 8453).
///
///         Flow:
///           1. User approves this contract to spend their USDC on Base.
///           2. User calls payForTier(tokenId, tier).
///           3. TierPayment event emitted on Base.
///           4. ghostagent.ninja relay detects event, calls setTier() on
///              FakeNormies.sol (Gnosis) to activate the upgrade.
///
///         Prices:
///           Pro     — 10 USDC (one-time)
///           Premium — 24 USDC (1 year; relay extends existing expiry)
contract FakeNormiesPayments is Ownable {

    // Base USDC (6 decimals)
    address public constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    uint256 public constant PRO_PRICE     = 10 * 10 ** 6; // 10 USDC
    uint256 public constant PREMIUM_PRICE = 24 * 10 ** 6; // 24 USDC/year

    // ── Events ────────────────────────────────────────────────────────────────

    /// @dev Relay watches this event to call setTier() on Gnosis.
    event TierPayment(
        uint256 indexed tokenId,
        address indexed payer,
        uint8 indexed tier,
        uint256 amount,
        uint256 timestamp
    );

    // ── Constructor ───────────────────────────────────────────────────────────

    constructor() Ownable(msg.sender) {}

    // ── Payment ───────────────────────────────────────────────────────────────

    /// @notice Pay for a tier upgrade. Approve USDC first.
    /// @param tokenId The FakeNormies token ID on Gnosis.
    /// @param tier    1 = Pro, 2 = Premium.
    function payForTier(uint256 tokenId, uint8 tier) external {
        require(tier == 1 || tier == 2, "invalid tier: use 1=Pro 2=Premium");

        uint256 price = tier == 1 ? PRO_PRICE : PREMIUM_PRICE;
        IERC20(USDC).transferFrom(msg.sender, address(this), price);

        emit TierPayment(tokenId, msg.sender, tier, price, block.timestamp);
    }

    // ── Treasury ──────────────────────────────────────────────────────────────

    function withdrawUSDC(address to) external onlyOwner {
        uint256 balance = IERC20(USDC).balanceOf(address(this));
        require(IERC20(USDC).transfer(to, balance), "withdraw failed");
    }
}

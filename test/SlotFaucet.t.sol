// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { Test } from "forge-std/Test.sol";
import { SlotFaucet } from "../src/SlotFaucet.sol";

/// @notice Minimal mock ERC-721 for faucet testing.
contract Mock721 {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public approvedForAll;
    string public lastTransferKind;

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function setApprovalForAll(address op, bool ok) external {
        approvedForAll[msg.sender][op] = ok;
    }

    function transferFrom(address from, address, uint256 id) external {
        require(ownerOf[id] == from, "not owner");
        require(approvedForAll[from][msg.sender] || msg.sender == from, "not approved");
        ownerOf[id] = address(0xdead); // simplistic burn-to-recipient tracking
        lastTransferKind = "plain";
    }

    function safeTransferFrom(address, address to, uint256 id) external {
        ownerOf[id] = to;
        lastTransferKind = "safe";
    }
}

contract SlotFaucetTest is Test {
    SlotFaucet faucet;
    Mock721 nft;
    address owner = address(this);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        nft = new Mock721();
        faucet = new SlotFaucet(address(nft));
    }

    function _load(uint256 count) internal {
        nft.setApprovalForAll(address(faucet), true);
        uint256[] memory ids = new uint256[](count);
        for (uint256 i; i < count; i++) {
            ids[i] = i + 1;
            nft.mint(owner, ids[i]);
        }
        faucet.depositBatch(ids);
    }

    function testDepositAndInventory() public {
        _load(3);
        assertEq(faucet.inventorySize(), 3);
        uint256[] memory inv = faucet.inventory();
        assertEq(inv.length, 3);
        assertEq(inv[0], 1);
    }

    function testClaimDrainsOnePerAddress() public {
        _load(2);
        faucet.setOpen(true);

        vm.prank(alice);
        faucet.claim();
        assertTrue(faucet.hasClaimed(alice));
        assertEq(faucet.inventorySize(), 1);

        vm.prank(alice);
        vm.expectRevert(SlotFaucet.AlreadyClaimed.selector);
        faucet.claim();

        vm.prank(bob);
        faucet.claim();
        assertEq(faucet.inventorySize(), 0);
    }

    function testClaimClosedAndEmpty() public {
        _load(1);
        vm.prank(alice);
        vm.expectRevert(SlotFaucet.Closed.selector);
        faucet.claim();

        faucet.setOpen(true);
        vm.prank(alice);
        faucet.claim();

        vm.prank(bob);
        vm.expectRevert(SlotFaucet.Empty.selector);
        faucet.claim();
    }

    function testSweepLeftovers() public {
        _load(2);
        faucet.sweep(2, owner);
        assertEq(faucet.inventorySize(), 1);

        vm.expectRevert(SlotFaucet.NotHeld.selector);
        faucet.sweep(99, owner);
    }

    function testOnlyOwnerGuards() public {
        vm.prank(alice);
        vm.expectRevert(SlotFaucet.NotOwner.selector);
        faucet.setOpen(true);

        vm.prank(alice);
        vm.expectRevert(SlotFaucet.NotOwner.selector);
        faucet.sweep(1, alice);
    }
}

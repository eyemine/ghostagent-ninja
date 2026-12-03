// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { Test } from "forge-std/Test.sol";
import { GhostIP } from "../src/GhostIP.sol";
import { GhostSplits } from "../src/GhostSplits.sol";

contract GhostIPTest is Test {
    GhostIP ip;
    address alice = address(0xA11CE); // IP owner
    address bob = address(0xB0B);
    address carol = address(0xCA401);

    function setUp() public {
        ip = new GhostIP();
    }

    function testRegisterAndIssue() public {
        vm.prank(alice);
        uint256 ipId = ip.register(keccak256("doc"), "ipfs://terms", address(0), 0);
        assertEq(ipId, 1);
        (address owner,,,,) = ip.assets(ipId);
        assertEq(owner, alice);

        vm.prank(alice);
        uint256 licId = ip.issue(ipId, bob, "");
        assertEq(ip.ownerOf(licId), bob);
        assertEq(ip.licensedBalanceOf(ipId, bob), 1);
        assertEq(ip.licensedBalanceOf(ipId, alice), 0);
    }

    function testLicenseCountsFollowTransfers() public {
        vm.startPrank(alice);
        uint256 ipId = ip.register(bytes32(0), "", address(0), 0);
        uint256 licId = ip.issue(ipId, bob, "");
        vm.stopPrank();

        vm.prank(bob);
        ip.transferFrom(bob, carol, licId);
        assertEq(ip.licensedBalanceOf(ipId, bob), 0);
        assertEq(ip.licensedBalanceOf(ipId, carol), 1);
    }

    function testIssueOnlyByOwner() public {
        vm.prank(alice);
        uint256 ipId = ip.register(bytes32(0), "", address(0), 0);
        vm.prank(bob);
        vm.expectRevert("GhostIP: not asset owner");
        ip.issue(ipId, bob, "");
    }

    function testPaidMintRoutesToSplits() public {
        address[] memory recips = new address[](2);
        recips[0] = alice;
        recips[1] = carol;
        uint256[] memory bps = new uint256[](2);
        bps[0] = 7000;
        bps[1] = 3000;
        GhostSplits splits = new GhostSplits(recips, bps);

        vm.prank(alice);
        uint256 ipId = ip.register(bytes32(0), "ipfs://terms", address(splits), 0.01 ether);

        vm.deal(bob, 1 ether);
        vm.prank(bob);
        uint256 licId = ip.mint{ value: 0.01 ether }(ipId);

        assertEq(ip.ownerOf(licId), bob);
        assertEq(ip.licensedBalanceOf(ipId, bob), 1);
        assertEq(address(splits).balance, 0.01 ether);
        assertEq(splits.pending(alice), 0.007 ether);
        assertEq(splits.pending(carol), 0.003 ether);

        uint256 before = alice.balance;
        vm.prank(alice);
        splits.withdraw();
        assertEq(alice.balance, before + 0.007 ether);
    }

    function testMintUnderpaidReverts() public {
        vm.prank(alice);
        uint256 ipId = ip.register(bytes32(0), "", address(0), 0.01 ether);
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        vm.expectRevert("GhostIP: underpaid");
        ip.mint{ value: 0.001 ether }(ipId);
    }

    function testMintNotForSaleReverts() public {
        vm.prank(alice);
        uint256 ipId = ip.register(bytes32(0), "", address(0), 0);
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        vm.expectRevert("GhostIP: not for sale");
        ip.mint{ value: 0.01 ether }(ipId);
    }

    function testSplitsRoundingDustToFirstRecipient() public {
        address[] memory recips = new address[](3);
        recips[0] = alice; recips[1] = bob; recips[2] = carol;
        uint256[] memory bps = new uint256[](3);
        bps[0] = 3333; bps[1] = 3333; bps[2] = 3334;
        GhostSplits splits = new GhostSplits(recips, bps);
        (bool ok, ) = address(splits).call{ value: 100 }("");
        assertTrue(ok);
        // 33 + 33 + 33 = 99 → dust 1 to recipients[0]
        assertEq(splits.pending(alice), 34);
        assertEq(splits.pending(bob), 33);
        assertEq(splits.pending(carol), 33);
        assertEq(splits.pending(alice) + splits.pending(bob) + splits.pending(carol), 100);
    }
}

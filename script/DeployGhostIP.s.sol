// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { Script } from "forge-std/Script.sol";
import { GhostIP } from "../src/GhostIP.sol";
import { GhostSplitsFactory } from "../src/GhostSplitsFactory.sol";

/// @notice Deploys the GhostIP registry/license contract + splits factory.
///   forge script script/DeployGhostIP.s.sol --rpc-url base --broadcast
///   Requires PRIVATE_KEY in env. Both contracts are immutable + admin-free.
contract DeployGhostIP is Script {
    function run() external returns (address ghostIp, address splitsFactory) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        vm.startBroadcast(pk);
        GhostIP ip = new GhostIP();
        GhostSplitsFactory factory = new GhostSplitsFactory();
        vm.stopBroadcast();
        ghostIp = address(ip);
        splitsFactory = address(factory);
    }
}

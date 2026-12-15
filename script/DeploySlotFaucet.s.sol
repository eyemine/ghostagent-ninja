// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import { SlotFaucet } from "../src/SlotFaucet.sol";

/// @notice Deploy SlotFaucet for POW NFT atoms on Ethereum mainnet (chainId 1).
///         The deployer becomes owner: deposits inventory, opens at demo time,
///         sweeps leftovers afterwards.
///
///         forge script script/DeploySlotFaucet.s.sol \
///           --rpc-url $ETH_RPC_URL --broadcast --verify
///
///         env: PRIVATE_KEY — deployer/owner key (ghostagent.eth ops wallet)
contract DeploySlotFaucet is Script {
    // POW NFT — https://pownft.com
    address constant POWNFT_COLLECTION = 0x9Abb7BdDc43FA67c76a62d8C016513827f59bE1b;

    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");

        vm.startBroadcast(pk);

        SlotFaucet faucet = new SlotFaucet(POWNFT_COLLECTION);
        console.log("SlotFaucet:", address(faucet));
        console.log("collection:", address(faucet.collection()));
        console.log("owner:", faucet.owner());

        vm.stopBroadcast();
    }
}

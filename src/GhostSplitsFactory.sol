// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { GhostSplits } from "./GhostSplits.sol";

/// @title GhostSplitsFactory
/// @notice Deploys GhostSplits instances so the portal can create revenue splits
///         with a single contract call (no client-side bytecode needed).
contract GhostSplitsFactory {
    event SplitsCreated(address indexed splits, address indexed creator, address[] recipients, uint256[] bps);

    function createSplits(address[] memory recipients, uint256[] memory bps) external returns (address splits) {
        splits = address(new GhostSplits(recipients, bps));
        emit SplitsCreated(splits, msg.sender, recipients, bps);
    }
}

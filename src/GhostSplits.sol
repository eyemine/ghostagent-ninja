// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title GhostSplits
/// @notice Minimal immutable revenue splitter. Recipients + basis points fixed at
///         construction; pull-based withdrawals (no reentrancy on receive).
///         Replaces Story's RoyaltyModule with ~70 lines and zero dependencies.
contract GhostSplits {
    address[] public recipients;
    uint256[] public sharesBps;
    mapping(address => uint256) public pending;

    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    constructor(address[] memory _recipients, uint256[] memory _sharesBps) {
        require(_recipients.length == _sharesBps.length, "GhostSplits: length mismatch");
        require(_recipients.length > 0, "GhostSplits: empty");
        uint256 sum;
        for (uint256 i; i < _recipients.length; i++) {
            require(_recipients[i] != address(0), "GhostSplits: zero recipient");
            require(_sharesBps[i] > 0, "GhostSplits: zero share");
            recipients.push(_recipients[i]);
            sharesBps.push(_sharesBps[i]);
            sum += _sharesBps[i];
        }
        require(sum == 10_000, "GhostSplits: shares must total 10000 bps");
    }

    receive() external payable {
        uint256 allocated;
        uint256 n = recipients.length;
        for (uint256 i; i < n; i++) {
            uint256 share = (msg.value * sharesBps[i]) / 10_000;
            pending[recipients[i]] += share;
            allocated += share;
        }
        // rounding dust goes to the first recipient
        if (msg.value > allocated) {
            pending[recipients[0]] += msg.value - allocated;
        }
        emit Deposited(msg.sender, msg.value);
    }

    function withdraw() external {
        uint256 amt = pending[msg.sender];
        require(amt > 0, "GhostSplits: nothing to withdraw");
        pending[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{ value: amt }("");
        require(ok, "GhostSplits: transfer failed");
        emit Withdrawn(msg.sender, amt);
    }

    function withdrawTo(address payable to) external {
        uint256 amt = pending[to];
        require(amt > 0, "GhostSplits: nothing to withdraw");
        pending[to] = 0;
        (bool ok, ) = to.call{ value: amt }("");
        require(ok, "GhostSplits: transfer failed");
        emit Withdrawn(to, amt);
    }

    function recipientsCount() external view returns (uint256) {
        return recipients.length;
    }
}

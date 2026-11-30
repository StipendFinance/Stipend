// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Kinetiq's kHYPE -> HYPE rate (18 decimals), relayed from the StakingAccountant on HyperEVM
/// (0x9209648Ec9D448EF57116B73A2f081835643dc7A, kHYPEToHYPE(1e18)) by a keeper.
/// The rate normally only rises. A post below the last rate is stored and flags `dropped`,
/// which stops harvests and advances in the vault until the owner clears it.
contract RateOracle {
    address public owner;
    address public keeper;
    uint256 public rate;
    uint256 public updatedAt;
    bool public dropped;
    /// largest allowed rise per post, in 1e18 (default 0.5%)
    uint256 public maxStep = 5e15;

    event RatePosted(uint256 rate, uint256 at, bool dropped);
    event KeeperSet(address keeper);
    event OwnerSet(address owner);
    event DropCleared(uint256 rate);

    error NotOwner();
    error NotKeeper();
    error StepTooLarge();
    error BadRate();

    constructor(address keeper_, uint256 rate_) {
        if (rate_ < 1e18 || rate_ > 2e18) revert BadRate();
        owner = msg.sender;
        keeper = keeper_;
        rate = rate_;
        updatedAt = block.timestamp;
        emit RatePosted(rate_, block.timestamp, false);
    }

    function post(uint256 r) external {
        if (msg.sender != keeper) revert NotKeeper();
        if (r == 0) revert BadRate();
        if (r < rate) {
            dropped = true;
        } else if (r > rate + (rate * maxStep) / 1e18) {
            revert StepTooLarge();
        }
        rate = r;
        updatedAt = block.timestamp;
        emit RatePosted(r, block.timestamp, dropped);
    }

    function clearDrop() external {
        if (msg.sender != owner) revert NotOwner();
        dropped = false;
        emit DropCleared(rate);
    }

    function setKeeper(address k) external {
        if (msg.sender != owner) revert NotOwner();
        keeper = k;
        emit KeeperSet(k);
    }

    function setMaxStep(uint256 s) external {
        if (msg.sender != owner) revert NotOwner();
        if (s > 5e16) revert StepTooLarge();
        maxStep = s;
    }

    function setOwner(address o) external {
        if (msg.sender != owner) revert NotOwner();
        owner = o;
        emit OwnerSet(o);
    }

    function latest() external view returns (uint256, uint256, bool) {
        return (rate, updatedAt, dropped);
    }
}

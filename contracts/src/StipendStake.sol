// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IStakeToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// Non-inflationary $STIPEND staking & lock vault on Elysium.
/// Lock $STIPEND for 7d (1.0x), 30d (1.5x), or 90d (2.5x) weight.
/// Real protocol HYPE revenue streams pro-rata to stakers via notifyReward().
/// Stakers can claim native HYPE or route rewards directly into Stipend AI credits
/// via claimToCredits(). Zero token minting; staked balances count toward all holder tiers.
contract StipendStake {
    IStakeToken public immutable token;

    address public owner;
    address payable public treasury;

    struct Position {
        uint256 amount;
        uint256 weight;
        uint64 unlockAt;
        uint8 tier;
        bool active;
    }

    uint256 public totalStaked;
    uint256 public totalWeight;
    uint256 public accRewardPerWeight; // scaled 1e18
    uint256 public totalRewardsDistributed;
    uint256 public undistributedHype;

    mapping(address => Position[]) private _positions;
    mapping(address => uint256) public stakedBalance;
    mapping(address => uint256) public userWeight;
    mapping(address => uint256) public userRewardDebt;
    mapping(address => uint256) public userPending;

    uint256 private locked = 1;

    event Staked(address indexed user, uint256 indexed positionId, uint256 amount, uint8 tier, uint64 unlockAt, uint256 weight);
    event Unstaked(address indexed user, uint256 indexed positionId, uint256 amount);
    event RewardNotified(address indexed from, uint256 amount, uint256 accRewardPerWeight);
    event RewardClaimed(address indexed user, uint256 hypeAmount);
    event RewardCredited(address indexed user, uint256 hypeAmount);
    event TreasurySet(address indexed treasury);
    event OwnerSet(address indexed owner);

    error NotOwner();
    error Zero();
    error BadTier();
    error Locked();
    error Inactive();
    error TransferFailed();
    error Reentry();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (locked != 1) revert Reentry();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(address token_, address payable treasury_) {
        if (token_ == address(0) || treasury_ == address(0)) revert Zero();
        token = IStakeToken(token_);
        treasury = treasury_;
        owner = msg.sender;
    }

    receive() external payable {
        if (msg.value > 0) _notify(msg.sender, msg.value);
    }

    function notifyReward() external payable nonReentrant {
        if (msg.value == 0) revert Zero();
        _notify(msg.sender, msg.value);
    }

    function flushUndistributed() external nonReentrant {
        if (undistributedHype == 0 || totalWeight == 0) revert Zero();
        uint256 amt = undistributedHype;
        undistributedHype = 0;
        accRewardPerWeight += (amt * 1e18) / totalWeight;
        totalRewardsDistributed += amt;
        emit RewardNotified(msg.sender, amt, accRewardPerWeight);
    }

    function tierParams(uint8 tier) public pure returns (uint64 duration, uint256 multBps) {
        if (tier == 0) return (7 days, 100);
        if (tier == 1) return (30 days, 150);
        if (tier == 2) return (90 days, 250);
        revert BadTier();
    }

    function stake(uint256 amount, uint8 tier) external nonReentrant returns (uint256 positionId) {
        if (amount == 0) revert Zero();
        (uint64 dur, uint256 mult) = tierParams(tier);
        _accrue(msg.sender);

        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();

        uint256 w = (amount * mult) / 100;
        uint64 unlockAt = uint64(block.timestamp + dur);
        positionId = _positions[msg.sender].length;
        _positions[msg.sender].push(Position({
            amount: amount,
            weight: w,
            unlockAt: unlockAt,
            tier: tier,
            active: true
        }));

        stakedBalance[msg.sender] += amount;
        userWeight[msg.sender] += w;
        totalStaked += amount;
        totalWeight += w;
        userRewardDebt[msg.sender] = (userWeight[msg.sender] * accRewardPerWeight) / 1e18;

        emit Staked(msg.sender, positionId, amount, tier, unlockAt, w);
    }

    function unstake(uint256 positionId) external nonReentrant {
        Position[] storage list = _positions[msg.sender];
        if (positionId >= list.length) revert Inactive();
        Position storage p = list[positionId];
        if (!p.active) revert Inactive();
        if (block.timestamp < p.unlockAt) revert Locked();

        _accrue(msg.sender);

        uint256 amt = p.amount;
        uint256 w = p.weight;
        p.active = false;

        stakedBalance[msg.sender] -= amt;
        userWeight[msg.sender] -= w;
        totalStaked -= amt;
        totalWeight -= w;
        userRewardDebt[msg.sender] = (userWeight[msg.sender] * accRewardPerWeight) / 1e18;

        if (!token.transfer(msg.sender, amt)) revert TransferFailed();
        emit Unstaked(msg.sender, positionId, amt);
    }

    function claim() external nonReentrant returns (uint256 hypeOut) {
        _accrue(msg.sender);
        hypeOut = userPending[msg.sender];
        if (hypeOut == 0) revert Zero();
        userPending[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: hypeOut}("");
        if (!ok) revert TransferFailed();
        emit RewardClaimed(msg.sender, hypeOut);
    }

    /// Route accrued HYPE staking rewards straight to Stipend treasury for instant USD AI credits.
    function claimToCredits() external nonReentrant returns (uint256 hypeOut) {
        _accrue(msg.sender);
        hypeOut = userPending[msg.sender];
        if (hypeOut == 0) revert Zero();
        userPending[msg.sender] = 0;
        (bool ok,) = treasury.call{value: hypeOut}("");
        if (!ok) revert TransferFailed();
        emit RewardCredited(msg.sender, hypeOut);
    }

    function pendingReward(address user) public view returns (uint256) {
        uint256 acc = (userWeight[user] * accRewardPerWeight) / 1e18;
        uint256 earned = acc > userRewardDebt[user] ? acc - userRewardDebt[user] : 0;
        return userPending[user] + earned;
    }

    function positionsOf(address user) external view returns (Position[] memory) {
        return _positions[user];
    }

    function advanceMultiplierBps(address user) external view returns (uint256) {
        uint256 bal = stakedBalance[user];
        if (bal >= 500_000e18) return 300;
        if (bal >= 100_000e18) return 200;
        return 100;
    }

    function setTreasury(address payable t) external onlyOwner {
        if (t == address(0)) revert Zero();
        treasury = t;
        emit TreasurySet(t);
    }

    function setOwner(address o) external onlyOwner {
        if (o == address(0)) revert Zero();
        owner = o;
        emit OwnerSet(o);
    }

    function _accrue(address user) private {
        uint256 w = userWeight[user];
        if (w > 0) {
            uint256 acc = (w * accRewardPerWeight) / 1e18;
            if (acc > userRewardDebt[user]) {
                userPending[user] += acc - userRewardDebt[user];
            }
        }
        userRewardDebt[user] = (w * accRewardPerWeight) / 1e18;
    }

    function _notify(address from, uint256 amt) private {
        if (totalWeight == 0) {
            undistributedHype += amt;
            emit RewardNotified(from, amt, accRewardPerWeight);
            return;
        }
        uint256 dist = amt + undistributedHype;
        undistributedHype = 0;
        accRewardPerWeight += (dist * 1e18) / totalWeight;
        totalRewardsDistributed += dist;
        emit RewardNotified(from, dist, accRewardPerWeight);
    }
}

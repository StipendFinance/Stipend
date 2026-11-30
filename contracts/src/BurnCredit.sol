// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IBurnToken {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// Immutable burn-to-compute sink for $STIPEND on Elysium.
/// Any wallet or autonomous x402 agent can permanently burn $STIPEND to DEAD
/// to receive instant USD AI compute credits (indexed by the Stipend gateway).
/// No admin withdraw, no pause, no upgradability.
contract BurnCredit {
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    IBurnToken public immutable token;

    uint256 public burnCount;
    uint256 public totalBurned;
    mapping(address => uint256) public userBurned;

    uint256 private locked = 1;

    event CreditsBurned(
        address indexed user,
        uint256 indexed burnId,
        uint256 tokenAmount,
        bytes32 memo
    );

    error Zero();
    error TransferFailed();
    error Reentry();

    modifier nonReentrant() {
        if (locked != 1) revert Reentry();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert Zero();
        token = IBurnToken(token_);
    }

    function burnForCredits(uint256 amount) external returns (uint256 burnId) {
        return _burn(msg.sender, amount, bytes32(0));
    }

    function burnForCredits(uint256 amount, bytes32 memo) external returns (uint256 burnId) {
        return _burn(msg.sender, amount, memo);
    }

    function _burn(address user, uint256 amount, bytes32 memo) private nonReentrant returns (uint256 burnId) {
        if (amount == 0) revert Zero();
        if (!token.transferFrom(user, DEAD, amount)) revert TransferFailed();
        burnId = ++burnCount;
        totalBurned += amount;
        userBurned[user] += amount;
        emit CreditsBurned(user, burnId, amount, memo);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IFloorToken {
    function totalSupply() external view returns (uint256);
    function balanceOf(address a) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// Blessed-inspired immutable redemption floor treasury.
/// Protocol yield shares, gateway markups, and credit pool fees accumulate in native HYPE here.
/// There is no admin withdraw and no pause. Once the platform token is bound (one-shot),
/// any holder can burn tokens to DEAD and receive 98.5% of backing per token in HYPE,
/// subject to a 10% liquid-reserve cap per 1-hour epoch. Because 100% of redeemed tokens leave
/// circulation while only 98.5% of backing exits, every redemption raises backing per token.
contract FloorTreasury {
    uint256 public constant BPS = 10_000;
    uint256 public constant REDEEM_BPS = 9_850; // 98.5% of backing per token
    uint256 public constant EPOCH_CAP_BPS = 1_000; // 10% of reserve per hour
    uint256 public constant EPOCH_LEN = 1 hours;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    address public owner;
    IFloorToken public token;
    bool public tokenBound;

    uint256 public totalDeposited;
    uint256 public totalRedeemedHype;
    uint256 public totalBurnedTokens;

    uint256 public currentEpoch;
    uint256 public epochSnapshotReserve;
    uint256 public epochPaidHype;

    uint256 private locked = 1;

    event ReserveDeposited(address indexed from, uint256 amount, uint256 reserveAfter);
    event TokenBound(address indexed token);
    event Redeemed(address indexed user, uint256 tokenBurned, uint256 hypeOut, uint256 backingAfter);
    event OwnerSet(address indexed owner);

    error NotOwner();
    error Zero();
    error AlreadyBound();
    error NotBound();
    error Slippage();
    error EpochCapReached();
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

    constructor() {
        owner = msg.sender;
    }

    receive() external payable {
        if (msg.value == 0) return;
        totalDeposited += msg.value;
        emit ReserveDeposited(msg.sender, msg.value, address(this).balance);
    }

    function depositReserve() external payable {
        if (msg.value == 0) revert Zero();
        totalDeposited += msg.value;
        emit ReserveDeposited(msg.sender, msg.value, address(this).balance);
    }

    /// One-shot irreversible binding to the live ERC-20 token.
    function bindToken(address token_) external onlyOwner {
        if (tokenBound) revert AlreadyBound();
        if (token_ == address(0)) revert Zero();
        token = IFloorToken(token_);
        tokenBound = true;
        emit TokenBound(token_);
    }

    function setOwner(address o) external onlyOwner {
        if (o == address(0)) revert Zero();
        owner = o;
        emit OwnerSet(o);
    }

    function circulatingSupply() public view returns (uint256) {
        if (!tokenBound) return 0;
        uint256 sup = token.totalSupply();
        uint256 dead = token.balanceOf(DEAD) + token.balanceOf(address(this));
        return sup > dead ? sup - dead : 0;
    }

    /// HYPE backing per 1e18 tokens.
    function backingPerToken() public view returns (uint256) {
        uint256 circ = circulatingSupply();
        if (circ == 0) return 0;
        return (address(this).balance * 1e18) / circ;
    }

    function epochRemaining() public view returns (uint256) {
        uint256 ep = block.timestamp / EPOCH_LEN;
        uint256 snap = ep == currentEpoch ? epochSnapshotReserve : address(this).balance;
        uint256 cap = (snap * EPOCH_CAP_BPS) / BPS;
        uint256 paid = ep == currentEpoch ? epochPaidHype : 0;
        return cap > paid ? cap - paid : 0;
    }

    function quoteRedeem(uint256 tokenAmount) public view returns (uint256 hypeOut, uint256 remaining) {
        remaining = epochRemaining();
        uint256 circ = circulatingSupply();
        if (circ == 0 || tokenAmount == 0 || tokenAmount > circ) return (0, remaining);
        hypeOut = (tokenAmount * address(this).balance * REDEEM_BPS) / (circ * BPS);
    }

    function redeem(uint256 tokenAmount, uint256 minHypeOut) external nonReentrant returns (uint256 hypeOut) {
        if (!tokenBound) revert NotBound();
        if (tokenAmount == 0) revert Zero();
        uint256 circ = circulatingSupply();
        if (circ == 0 || tokenAmount > circ) revert Zero();

        uint256 ep = block.timestamp / EPOCH_LEN;
        if (ep != currentEpoch) {
            currentEpoch = ep;
            epochSnapshotReserve = address(this).balance;
            epochPaidHype = 0;
        }
        uint256 cap = (epochSnapshotReserve * EPOCH_CAP_BPS) / BPS;
        hypeOut = (tokenAmount * address(this).balance * REDEEM_BPS) / (circ * BPS);
        if (hypeOut == 0 || hypeOut < minHypeOut) revert Slippage();
        if (epochPaidHype + hypeOut > cap) revert EpochCapReached();

        epochPaidHype += hypeOut;
        totalRedeemedHype += hypeOut;
        totalBurnedTokens += tokenAmount;

        if (!token.transferFrom(msg.sender, DEAD, tokenAmount)) revert TransferFailed();
        (bool ok,) = payable(msg.sender).call{value: hypeOut}("");
        if (!ok) revert TransferFailed();

        emit Redeemed(msg.sender, tokenAmount, hypeOut, backingPerToken());
    }
}

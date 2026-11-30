// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address a) external view returns (uint256);
}

interface IRateOracle {
    function latest() external view returns (uint256 rate, uint256 updatedAt, bool dropped);
}

/// Holds kHYPE for each depositor and records what the deposit was worth in HYPE.
/// The depositor can always take back that HYPE value in kHYPE (less any open advance).
/// Everything above it is staking yield: `harvest` moves it to the treasury, which turns it
/// into AI credits off chain. `advance` lets a depositor draw future yield now, up to a cap
/// that is a share of their principal; harvests repay it first, withdrawals settle the rest.
contract StipendVault {
    IERC20 public immutable kHYPE;
    IRateOracle public oracle;

    address public owner;
    address public treasury;
    bool public paused;

    uint256 public maxRateAge = 3 hours;
    /// advance cap as a share of principal, in bps (100 = 1% of principal, ~6 months of yield at 2%)
    uint256 public maxAdvanceBps = 100;
    uint256 public userCap = 1_000e18; // kHYPE
    uint256 public totalCap = 10_000e18; // kHYPE

    struct Account {
        uint256 kBal; // kHYPE held for this user
        uint256 principal; // HYPE value the user can always take back (1e18)
        uint256 debt; // HYPE drawn early through advance (1e18)
    }

    mapping(address => Account) public accounts;
    uint256 public totalK;
    uint256 public totalHarvestedK;
    uint256 public totalHarvestedHype;
    uint256 public totalAdvancedHype;

    uint256 private locked = 1;

    event Deposited(address indexed user, uint256 kIn, uint256 hypeValue, uint256 rate);
    event Withdrawn(address indexed user, uint256 kOut, uint256 hypeValue, uint256 debtSettledK, uint256 rate);
    event Harvested(address indexed user, uint256 kOut, uint256 hypeValue, uint256 debtRepaid, uint256 rate);
    event Advanced(address indexed user, uint256 hypeAmount, uint256 debtAfter, uint256 rate);
    event Paused(bool paused);
    event TreasurySet(address treasury);
    event OracleSet(address oracle);
    event ParamsSet(uint256 maxRateAge, uint256 maxAdvanceBps, uint256 userCap, uint256 totalCap);
    event OwnerSet(address owner);

    error NotOwner();
    error IsPaused();
    error StaleRate();
    error RateDropped();
    error Zero();
    error CapReached();
    error TooMuch();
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

    constructor(address kHYPE_, address oracle_, address treasury_) {
        kHYPE = IERC20(kHYPE_);
        oracle = IRateOracle(oracle_);
        treasury = treasury_;
        owner = msg.sender;
    }

    // ---------- views ----------

    function freshRate() public view returns (uint256 r) {
        (uint256 rate, uint256 at, bool dropped) = oracle.latest();
        if (dropped) revert RateDropped();
        if (block.timestamp > at + maxRateAge) revert StaleRate();
        return rate;
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    /// kHYPE needed to cover `hype` at `rate`, rounded up so the user is never short
    function _kFor(uint256 hype, uint256 rate) private pure returns (uint256) {
        return _ceilDiv(hype * 1e18, rate);
    }

    /// kHYPE above the user's principal at `rate`
    function surplusAt(address user, uint256 rate) public view returns (uint256) {
        Account storage a = accounts[user];
        uint256 need = _kFor(a.principal, rate);
        return a.kBal > need ? a.kBal - need : 0;
    }

    function maxAdvance(address user) public view returns (uint256) {
        Account storage a = accounts[user];
        uint256 cap = (a.principal * maxAdvanceBps) / 10_000;
        return cap > a.debt ? cap - a.debt : 0;
    }

    /// what a full withdrawal would pay right now, in kHYPE
    function withdrawable(address user) external view returns (uint256) {
        (uint256 rate,,) = oracle.latest();
        Account storage a = accounts[user];
        uint256 k = a.kBal - surplusAt(user, rate);
        uint256 debtK = _kFor(a.debt, rate);
        return k > debtK ? k - debtK : 0;
    }

    // ---------- user actions ----------

    function deposit(uint256 kIn) external nonReentrant {
        if (paused) revert IsPaused();
        if (kIn == 0) revert Zero();
        uint256 rate = freshRate();
        Account storage a = accounts[msg.sender];
        _harvest(msg.sender, rate);
        if (a.kBal + kIn > userCap || totalK + kIn > totalCap) revert CapReached();
        if (!kHYPE.transferFrom(msg.sender, address(this), kIn)) revert TransferFailed();
        uint256 value = (kIn * rate) / 1e18;
        a.kBal += kIn;
        a.principal += value;
        totalK += kIn;
        emit Deposited(msg.sender, kIn, value, rate);
    }

    /// Withdraw `kOut` kHYPE of principal (type(uint256).max = everything).
    /// Open advance debt is settled from the balance first. Works while paused and with a
    /// stale or dropped rate (then nothing is harvested and the last posted rate is used).
    function withdraw(uint256 kOut) external nonReentrant {
        Account storage a = accounts[msg.sender];
        if (a.kBal == 0) revert Zero();
        (uint256 rate, uint256 at, bool dropped) = oracle.latest();
        bool usable = !dropped && block.timestamp <= at + maxRateAge;
        if (usable && !paused) _harvest(msg.sender, rate);

        uint256 debtK;
        if (a.debt > 0) {
            debtK = _kFor(a.debt, rate);
            if (debtK > a.kBal) debtK = a.kBal;
            uint256 p = a.principal > a.debt ? a.principal - a.debt : 0;
            a.principal = p;
            a.debt = 0;
            a.kBal -= debtK;
            totalK -= debtK;
            if (debtK > 0 && !kHYPE.transfer(treasury, debtK)) revert TransferFailed();
        }

        uint256 bal = a.kBal;
        if (kOut == type(uint256).max) kOut = bal;
        if (kOut == 0) revert Zero();
        if (kOut > bal) revert TooMuch();
        uint256 valueOut = kOut == bal ? a.principal : (a.principal * kOut) / bal;
        a.principal -= valueOut;
        a.kBal = bal - kOut;
        totalK -= kOut;
        if (!kHYPE.transfer(msg.sender, kOut)) revert TransferFailed();
        emit Withdrawn(msg.sender, kOut, valueOut, debtK, rate);
    }

    /// Draw future yield now, as HYPE value. Capped at `maxAdvanceBps` of principal.
    function advance(uint256 hypeAmount) external nonReentrant {
        if (paused) revert IsPaused();
        if (hypeAmount == 0) revert Zero();
        uint256 rate = freshRate();
        _harvest(msg.sender, rate);
        if (hypeAmount > maxAdvance(msg.sender)) revert TooMuch();
        Account storage a = accounts[msg.sender];
        a.debt += hypeAmount;
        totalAdvancedHype += hypeAmount;
        emit Advanced(msg.sender, hypeAmount, a.debt, rate);
    }

    /// Anyone can harvest; yield goes to the treasury, never to the caller.
    function harvest(address[] calldata users) external nonReentrant {
        if (paused) revert IsPaused();
        uint256 rate = freshRate();
        for (uint256 i; i < users.length; ++i) {
            _harvest(users[i], rate);
        }
    }

    function _harvest(address user, uint256 rate) private {
        uint256 s = surplusAt(user, rate);
        if (s == 0) return;
        Account storage a = accounts[user];
        a.kBal -= s;
        totalK -= s;
        uint256 value = (s * rate) / 1e18;
        uint256 repaid = value < a.debt ? value : a.debt;
        a.debt -= repaid;
        totalHarvestedK += s;
        totalHarvestedHype += value;
        if (!kHYPE.transfer(treasury, s)) revert TransferFailed();
        emit Harvested(user, s, value, repaid, rate);
    }

    // ---------- owner ----------

    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit Paused(p);
    }

    function setTreasury(address t) external onlyOwner {
        if (t == address(0)) revert Zero();
        treasury = t;
        emit TreasurySet(t);
    }

    function setOracle(address o) external onlyOwner {
        if (o == address(0)) revert Zero();
        oracle = IRateOracle(o);
        emit OracleSet(o);
    }

    function setParams(uint256 maxRateAge_, uint256 maxAdvanceBps_, uint256 userCap_, uint256 totalCap_)
        external
        onlyOwner
    {
        if (maxAdvanceBps_ > 500 || maxRateAge_ < 10 minutes) revert TooMuch();
        maxRateAge = maxRateAge_;
        maxAdvanceBps = maxAdvanceBps_;
        userCap = userCap_;
        totalCap = totalCap_;
        emit ParamsSet(maxRateAge_, maxAdvanceBps_, userCap_, totalCap_);
    }

    function setOwner(address o) external onlyOwner {
        owner = o;
        emit OwnerSet(o);
    }
}

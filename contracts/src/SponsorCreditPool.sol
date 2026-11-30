// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Priors-inspired sponsor-backed compute credit lines on Elysium.
/// A sponsor locks native HYPE as first-loss collateral for a borrower/agent.
/// Draws emit CreditDrawn (indexed into Stipend USD credits). Repayments return
/// principal + 25% of fee to the sponsor, route 75% of fee to the FloorTreasury,
/// and build the borrower's public on-chain credit record. Expired overdue draws
/// can be settled permissionlessly: sponsor stake covers the loss and pays a small
/// keeper bounty.
contract SponsorCreditPool {
    uint256 public constant BPS = 10_000;
    uint256 public constant SPONSOR_FEE_BPS = 2_500; // 25% of interest to sponsor, 75% to treasury
    uint256 public constant MAX_FEE_BPS = 1_000; // 10% cap per draw
    uint256 public constant KEEPER_BOUNTY_BPS = 100; // 1% of slashed principal
    uint256 public constant MAX_BOUNTY = 0.05 ether;

    address payable public immutable treasury;

    struct CreditLine {
        address sponsor;
        address borrower;
        uint256 limitHype;
        uint256 collateral;
        uint256 drawn;
        uint256 feeDue;
        uint16 feeBps;
        uint32 periodSec;
        uint64 dueAt;
        bool active;
    }

    struct CreditRecord {
        uint32 repaidCount;
        uint32 defaultCount;
        uint256 repaidHype;
        uint256 defaultedHype;
    }

    uint256 public nextLineId = 1;
    mapping(uint256 => CreditLine) public lines;
    mapping(address => CreditRecord) public records;

    uint256 public totalCollateral;
    uint256 public totalDrawn;
    uint256 public totalRepaid;
    uint256 public totalFeesToTreasury;

    uint256 private locked = 1;

    event LineOpened(
        uint256 indexed lineId,
        address indexed sponsor,
        address indexed borrower,
        uint256 limitHype,
        uint16 feeBps,
        uint32 periodSec
    );
    event LineClosed(uint256 indexed lineId, address indexed sponsor, uint256 refunded);
    event CreditDrawn(
        uint256 indexed lineId,
        address indexed borrower,
        address indexed sponsor,
        uint256 amountHype,
        uint256 feeHype,
        uint64 dueAt
    );
    event CreditRepaid(
        uint256 indexed lineId,
        address indexed borrower,
        address indexed sponsor,
        uint256 principalHype,
        uint256 feeHype
    );
    event DefaultSettled(
        uint256 indexed lineId,
        address indexed borrower,
        address indexed sponsor,
        uint256 slashedHype,
        uint256 bountyHype,
        address keeper
    );

    error Zero();
    error BadParams();
    error NotAuthorized();
    error LineInactive();
    error HasDebt();
    error ExceedsLimit();
    error NotOverdue();
    error WrongValue();
    error TransferFailed();
    error Reentry();

    modifier nonReentrant() {
        if (locked != 1) revert Reentry();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(address payable treasury_) {
        if (treasury_ == address(0)) revert Zero();
        treasury = treasury_;
    }

    function openLine(address borrower, uint16 feeBps, uint32 periodSec)
        external
        payable
        nonReentrant
        returns (uint256 lineId)
    {
        if (borrower == address(0) || msg.value == 0) revert Zero();
        if (feeBps > MAX_FEE_BPS || periodSec < 1 hours || periodSec > 90 days) revert BadParams();
        lineId = nextLineId++;
        lines[lineId] = CreditLine({
            sponsor: msg.sender,
            borrower: borrower,
            limitHype: msg.value,
            collateral: msg.value,
            drawn: 0,
            feeDue: 0,
            feeBps: feeBps,
            periodSec: periodSec,
            dueAt: 0,
            active: true
        });
        totalCollateral += msg.value;
        emit LineOpened(lineId, msg.sender, borrower, msg.value, feeBps, periodSec);
    }

    function closeLine(uint256 lineId) external nonReentrant {
        CreditLine storage l = lines[lineId];
        if (!l.active) revert LineInactive();
        if (msg.sender != l.sponsor) revert NotAuthorized();
        if (l.drawn != 0) revert HasDebt();
        uint256 col = l.collateral;
        l.active = false;
        l.collateral = 0;
        totalCollateral -= col;
        _send(payable(l.sponsor), col);
        emit LineClosed(lineId, l.sponsor, col);
    }

    function draw(uint256 lineId, uint256 amountHype) external nonReentrant {
        CreditLine storage l = lines[lineId];
        if (!l.active) revert LineInactive();
        if (msg.sender != l.borrower) revert NotAuthorized();
        if (amountHype == 0) revert Zero();
        if (l.drawn > 0 && block.timestamp > l.dueAt) revert BadParams();
        if (l.drawn + amountHype > l.limitHype) revert ExceedsLimit();

        uint256 fee = (amountHype * l.feeBps) / BPS;
        if (l.drawn == 0) {
            l.dueAt = uint64(block.timestamp + l.periodSec);
        }
        l.drawn += amountHype;
        l.feeDue += fee;
        totalDrawn += amountHype;
        emit CreditDrawn(lineId, l.borrower, l.sponsor, amountHype, fee, l.dueAt);
    }

    function repay(uint256 lineId) external payable nonReentrant {
        CreditLine storage l = lines[lineId];
        if (!l.active) revert LineInactive();
        uint256 principal = l.drawn;
        uint256 fee = l.feeDue;
        if (principal == 0) revert Zero();
        uint256 owed = principal + fee;
        if (msg.value != owed) revert WrongValue();

        l.drawn = 0;
        l.feeDue = 0;
        l.dueAt = 0;
        totalDrawn -= principal;
        totalRepaid += principal;

        CreditRecord storage rec = records[l.borrower];
        rec.repaidCount += 1;
        rec.repaidHype += principal;

        uint256 sponsorCut = (fee * SPONSOR_FEE_BPS) / BPS;
        uint256 treasuryCut = principal + (fee - sponsorCut);
        totalFeesToTreasury += (fee - sponsorCut);

        if (sponsorCut > 0) _send(payable(l.sponsor), sponsorCut);
        _send(treasury, treasuryCut);
        emit CreditRepaid(lineId, l.borrower, l.sponsor, principal, fee);
    }

    function settleDefault(uint256 lineId) external nonReentrant {
        CreditLine storage l = lines[lineId];
        if (!l.active) revert LineInactive();
        if (l.drawn == 0 || block.timestamp <= l.dueAt) revert NotOverdue();

        uint256 slash = l.drawn;
        uint256 col = l.collateral;
        if (slash > col) slash = col;
        uint256 rem = col - slash;

        uint256 bounty = (slash * KEEPER_BOUNTY_BPS) / BPS;
        if (bounty > MAX_BOUNTY) bounty = MAX_BOUNTY;
        uint256 toTreasury = slash - bounty;

        l.active = false;
        l.drawn = 0;
        l.feeDue = 0;
        l.collateral = 0;
        l.dueAt = 0;

        totalCollateral -= col;
        totalDrawn -= slash;

        CreditRecord storage rec = records[l.borrower];
        rec.defaultCount += 1;
        rec.defaultedHype += slash;

        if (bounty > 0) _send(payable(msg.sender), bounty);
        if (toTreasury > 0) _send(treasury, toTreasury);
        if (rem > 0) _send(payable(l.sponsor), rem);
        emit DefaultSettled(lineId, l.borrower, l.sponsor, slash, bounty, msg.sender);
    }

    /// Deterministic credit score in basis points (0..10000) from verified repayments vs defaults.
    function creditScore(address borrower)
        external
        view
        returns (uint32 repaidCount, uint256 repaidHype, uint32 defaultCount, uint256 scoreBps)
    {
        CreditRecord storage r = records[borrower];
        repaidCount = r.repaidCount;
        repaidHype = r.repaidHype;
        defaultCount = r.defaultCount;
        uint256 total = uint256(repaidCount) + uint256(defaultCount);
        if (total == 0) return (0, 0, 0, 5000);
        // Penalize defaults 3x relative to repayments
        uint256 denom = uint256(repaidCount) + uint256(defaultCount) * 3;
        scoreBps = (uint256(repaidCount) * BPS) / denom;
    }

    function _send(address payable to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SponsorCreditPool} from "../src/SponsorCreditPool.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {FloorTreasury} from "../src/FloorTreasury.sol";

contract MockToken {
    string public name = "Stipend";
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amt) external {
        totalSupply += amt;
        balanceOf[to] += amt;
    }

    function approve(address s, uint256 amt) external returns (bool) {
        allowance[msg.sender][s] = amt;
        return true;
    }

    function transferFrom(address from, address to, uint256 amt) external returns (bool) {
        require(balanceOf[from] >= amt && allowance[from][msg.sender] >= amt, "bal");
        allowance[from][msg.sender] -= amt;
        balanceOf[from] -= amt;
        balanceOf[to] += amt;
        return true;
    }
}

contract StipendUpgradesTest is Test {
    FloorTreasury floor;
    SponsorCreditPool pool;
    MandateRegistry reg;
    MockToken tok;

    address sponsor = address(0xA11CE);
    address borrower = address(0xB0B);
    address keeper = address(0xCAFE);
    address successor = address(0x50CC);

    function setUp() public {
        floor = new FloorTreasury();
        pool = new SponsorCreditPool(payable(address(floor)));
        reg = new MandateRegistry();
        tok = new MockToken();
        vm.deal(sponsor, 100 ether);
        vm.deal(borrower, 100 ether);
        vm.deal(keeper, 1 ether);
        vm.warp(1_700_000_000);
    }

    function testCreditLineDrawAndRepayBuildsScoreAndFeedsFloor() public {
        vm.prank(sponsor);
        uint256 id = pool.openLine{value: 5 ether}(borrower, 200, 7 days); // 2% fee

        vm.prank(borrower);
        pool.draw(id, 2 ether);

        uint256 sponsorBefore = sponsor.balance;
        uint256 floorBefore = address(floor).balance;

        // Owed = 2 ether + 0.04 ether fee
        vm.prank(borrower);
        pool.repay{value: 2.04 ether}(id);

        assertEq(sponsor.balance - sponsorBefore, 0.01 ether); // 25% of 0.04
        assertEq(address(floor).balance - floorBefore, 2.03 ether); // principal + 75% of fee

        (uint32 repCount, uint256 repHype, uint32 defCount, uint256 score) = pool.creditScore(borrower);
        assertEq(repCount, 1);
        assertEq(repHype, 2 ether);
        assertEq(defCount, 0);
        assertEq(score, 10_000);

        // Sponsor can now close line and recover collateral
        uint256 s2 = sponsor.balance;
        vm.prank(sponsor);
        pool.closeLine(id);
        assertEq(sponsor.balance - s2, 5 ether);
    }

    function testCreditDefaultSlashesSponsorAndPaysKeeper() public {
        vm.prank(sponsor);
        uint256 id = pool.openLine{value: 5 ether}(borrower, 200, 1 days);

        vm.prank(borrower);
        pool.draw(id, 2 ether);

        vm.warp(block.timestamp + 1 days + 1);
        uint256 keeperBefore = keeper.balance;
        uint256 sponsorBefore = sponsor.balance;
        uint256 floorBefore = address(floor).balance;

        vm.prank(keeper);
        pool.settleDefault(id);

        // 1% of 2 ether = 0.02 ether bounty; 1.98 ether to floor; 3 ether unslashed back to sponsor
        assertEq(keeper.balance - keeperBefore, 0.02 ether);
        assertEq(address(floor).balance - floorBefore, 1.98 ether);
        assertEq(sponsor.balance - sponsorBefore, 3 ether);

        (uint32 repCount,, uint32 defCount, uint256 score) = pool.creditScore(borrower);
        assertEq(repCount, 0);
        assertEq(defCount, 1);
        assertEq(score, 0);
    }

    function testMandateRegistryEnvelopeAndKillSwitch() public {
        bytes32 kh = keccak256("sk-stp-agent1");
        vm.prank(sponsor);
        reg.setMandate(kh, successor, 50_000, 500_000, 5_000_000, uint64(block.timestamp + 30 days), keccak256("claude"));
        assertTrue(reg.isActive(kh));

        // Unauthorized cannot revoke
        vm.prank(borrower);
        vm.expectRevert(MandateRegistry.NotAuthorized.selector);
        reg.revokeMandate(kh);

        // Successor can trigger kill switch immediately
        vm.prank(successor);
        reg.revokeMandate(kh);
        assertFalse(reg.isActive(kh));
    }

    function testFloorRedemptionStrictlyRaisesBacking(uint96 depositAmt, uint96 burnTokens) public {
        uint256 res = bound(uint256(depositAmt), 1 ether, 50 ether);
        uint256 totalSup = 1_000_000 ether;
        uint256 burn = bound(uint256(burnTokens), 100 ether, 90_000 ether); // within 10% epoch cap

        floor.depositReserve{value: res}();
        tok.mint(borrower, totalSup);
        floor.bindToken(address(tok));

        uint256 backingBefore = floor.backingPerToken();
        vm.startPrank(borrower);
        tok.approve(address(floor), burn);
        uint256 out = floor.redeem(burn, 1);
        vm.stopPrank();

        assertGt(out, 0);
        assertGe(floor.backingPerToken(), backingBefore);
        assertEq(tok.balanceOf(floor.DEAD()), burn);
    }

    function testFloorCannotBindTwice() public {
        floor.bindToken(address(tok));
        vm.expectRevert(FloorTreasury.AlreadyBound.selector);
        floor.bindToken(address(tok));
    }
}

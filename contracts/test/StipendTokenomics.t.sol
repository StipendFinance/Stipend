// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {BurnCredit} from "../src/BurnCredit.sol";
import {StipendStake} from "../src/StipendStake.sol";

contract MockStipendToken {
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

    function transfer(address to, uint256 amt) external returns (bool) {
        require(balanceOf[msg.sender] >= amt, "bal");
        balanceOf[msg.sender] -= amt;
        balanceOf[to] += amt;
        return true;
    }

    function transferFrom(address from, address to, uint256 amt) external returns (bool) {
        require(balanceOf[from] >= amt && allowance[from][msg.sender] >= amt, "allow");
        allowance[from][msg.sender] -= amt;
        balanceOf[from] -= amt;
        balanceOf[to] += amt;
        return true;
    }
}

contract StipendTokenomicsTest is Test {
    MockStipendToken tok;
    BurnCredit burnCredit;
    StipendStake stakeVault;

    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address payable treasury = payable(address(0x7EA5));

    function setUp() public {
        tok = new MockStipendToken();
        burnCredit = new BurnCredit(address(tok));
        stakeVault = new StipendStake(address(tok), treasury);
        tok.mint(alice, 5_000_000e18);
        tok.mint(bob, 5_000_000e18);
        vm.deal(address(this), 100 ether);
        vm.warp(1_750_000_000);
    }

    function testBurnCreditSendsToDeadAndTracksTotals(uint96 amt) public {
        uint256 a = bound(uint256(amt), 1e18, 1_000_000e18);
        vm.startPrank(alice);
        tok.approve(address(burnCredit), a);
        uint256 id = burnCredit.burnForCredits(a, keccak256("x402-req-1"));
        vm.stopPrank();

        assertEq(id, 1);
        assertEq(tok.balanceOf(burnCredit.DEAD()), a);
        assertEq(burnCredit.totalBurned(), a);
        assertEq(burnCredit.userBurned(alice), a);
    }

    function testStakeLockWeightsAndProRataRewards() public {
        // Alice locks 100k for 7d (1.0x -> 100k weight), Bob locks 100k for 90d (2.5x -> 250k weight)
        vm.startPrank(alice);
        tok.approve(address(stakeVault), 100_000e18);
        uint256 posA = stakeVault.stake(100_000e18, 0);
        vm.stopPrank();

        vm.startPrank(bob);
        tok.approve(address(stakeVault), 100_000e18);
        uint256 posB = stakeVault.stake(100_000e18, 2);
        vm.stopPrank();

        assertEq(stakeVault.advanceMultiplierBps(alice), 200);
        assertEq(stakeVault.totalWeight(), 350_000e18);

        // Stream 3.5 HYPE reward: Alice gets 1.0 HYPE, Bob gets 2.5 HYPE
        stakeVault.notifyReward{value: 3.5 ether}();
        assertApproxEqAbs(stakeVault.pendingReward(alice), 1 ether, 1e6);
        assertApproxEqAbs(stakeVault.pendingReward(bob), 2.5 ether, 1e6);

        // Alice claims as native HYPE; Bob claims directly to Stipend AI credits (treasury)
        uint256 aBefore = alice.balance;
        vm.prank(alice);
        stakeVault.claim();
        assertApproxEqAbs(alice.balance - aBefore, 1 ether, 1e6);

        uint256 tBefore = treasury.balance;
        vm.prank(bob);
        stakeVault.claimToCredits();
        assertApproxEqAbs(treasury.balance - tBefore, 2.5 ether, 1e6);

        // Early unstake reverts
        vm.prank(alice);
        vm.expectRevert(StipendStake.Locked.selector);
        stakeVault.unstake(posA);

        // After 7 days Alice unlocks; Bob still locked
        vm.warp(block.timestamp + 7 days);
        vm.prank(alice);
        stakeVault.unstake(posA);
        assertEq(stakeVault.stakedBalance(alice), 0);

        vm.prank(bob);
        vm.expectRevert(StipendStake.Locked.selector);
        stakeVault.unstake(posB);

        // After 90 days Bob unlocks
        vm.warp(block.timestamp + 83 days);
        vm.prank(bob);
        stakeVault.unstake(posB);
        assertEq(stakeVault.stakedBalance(bob), 0);
        assertEq(stakeVault.totalStaked(), 0);
    }

    function testUndistributedRewardsFlushOnceFirstStakerEnters() public {
        stakeVault.notifyReward{value: 1 ether}();
        assertEq(stakeVault.undistributedHype(), 1 ether);

        vm.startPrank(alice);
        tok.approve(address(stakeVault), 500_000e18);
        stakeVault.stake(500_000e18, 1);
        vm.stopPrank();

        assertEq(stakeVault.advanceMultiplierBps(alice), 300);
        stakeVault.flushUndistributed();
        assertApproxEqAbs(stakeVault.pendingReward(alice), 1 ether, 1e6);
    }
}

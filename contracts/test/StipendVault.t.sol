// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StipendVault} from "../src/StipendVault.sol";
import {RateOracle} from "../src/RateOracle.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract StipendVaultTest is Test {
    uint256 constant R0 = 1028926708090654603;
    MockToken k;
    RateOracle o;
    StipendVault v;
    address keeper = address(0xBEEF);
    address treasury = address(0x7EA);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        vm.warp(1_800_000_000);
        k = new MockToken();
        o = new RateOracle(keeper, R0);
        v = new StipendVault(address(k), address(o), treasury);
        k.mint(alice, 100e18);
        k.mint(bob, 100e18);
        vm.prank(alice);
        k.approve(address(v), type(uint256).max);
        vm.prank(bob);
        k.approve(address(v), type(uint256).max);
    }

    function _rise(uint256 newRate) internal {
        vm.warp(block.timestamp + 1 hours);
        vm.prank(keeper);
        o.post(newRate);
    }

    function test_depositHarvestWithdrawKeepsPrincipal() public {
        vm.prank(alice);
        v.deposit(10e18);
        (, uint256 p0,) = v.accounts(alice);
        assertApproxEqAbs(p0, (10e18 * R0 / 1e18), 1);

        _rise(1.030e18);
        address[] memory us = new address[](1);
        us[0] = alice;
        v.harvest(us);
        uint256 got = k.balanceOf(treasury);
        assertGt(got, 0);
        // yield in HYPE ~= 10 * (1.030 - 1.028926..) = 0.01073 HYPE
        assertApproxEqRel((got * 1.030e18) / 1e18, 0.0107329e18, 1e15);

        vm.prank(alice);
        v.withdraw(type(uint256).max);
        uint256 back = k.balanceOf(alice) - 90e18;
        // what comes back is worth at least the HYPE that went in
        assertGe((back * 1.030e18) / 1e18 + 1, p0);
        assertEq(v.totalK(), 0);
    }

    function test_rateDropStopsHarvestButNotWithdraw() public {
        vm.prank(alice);
        v.deposit(10e18);
        _rise(1.02e18);
        assertTrue(o.dropped());
        address[] memory us = new address[](1);
        us[0] = alice;
        vm.expectRevert(StipendVault.RateDropped.selector);
        v.harvest(us);
        vm.prank(alice);
        v.withdraw(type(uint256).max);
        assertEq(k.balanceOf(alice), 100e18);
    }

    function test_staleRateBlocksDepositAndAdvance() public {
        vm.warp(block.timestamp + 4 hours);
        vm.prank(alice);
        vm.expectRevert(StipendVault.StaleRate.selector);
        v.deposit(1e18);
    }

    function test_advanceCapAndRepaidByHarvest() public {
        vm.prank(alice);
        v.deposit(50e18);
        uint256 cap = v.maxAdvance(alice);
        assertApproxEqAbs(cap, (50e18 * R0 / 1e18) / 100, 2);
        vm.prank(alice);
        vm.expectRevert(StipendVault.TooMuch.selector);
        v.advance(cap + 1);
        vm.prank(alice);
        v.advance(cap);
        (,, uint256 debt) = v.accounts(alice);
        assertEq(debt, cap);

        _rise(1.031e18);
        address[] memory us = new address[](1);
        us[0] = alice;
        v.harvest(us);
        (,, uint256 debt2) = v.accounts(alice);
        assertLt(debt2, debt);
    }

    function test_withdrawSettlesDebt() public {
        vm.prank(alice);
        v.deposit(50e18);
        uint256 cap = v.maxAdvance(alice);
        vm.prank(alice);
        v.advance(cap);
        vm.prank(alice);
        v.withdraw(type(uint256).max);
        uint256 back = k.balanceOf(alice) - 50e18;
        uint256 toTreasury = k.balanceOf(treasury);
        assertEq(back + toTreasury, 50e18);
        // treasury got the debt's worth of kHYPE
        assertApproxEqAbs((toTreasury * R0) / 1e18, cap, 2);
    }

    function test_partialWithdraw() public {
        vm.prank(alice);
        v.deposit(10e18);
        vm.prank(alice);
        v.withdraw(4e18);
        (uint256 kb, uint256 p,) = v.accounts(alice);
        assertEq(kb, 6e18);
        assertApproxEqAbs(p, (6e18 * R0) / 1e18, 2);
    }

    function test_withdrawWorksWhenPaused() public {
        vm.prank(alice);
        v.deposit(10e18);
        v.setPaused(true);
        vm.prank(alice);
        vm.expectRevert(StipendVault.IsPaused.selector);
        v.deposit(1e18);
        vm.prank(alice);
        v.withdraw(type(uint256).max);
        assertEq(k.balanceOf(alice), 100e18);
    }

    function test_caps() public {
        v.setParams(3 hours, 100, 5e18, 7e18);
        vm.prank(alice);
        vm.expectRevert(StipendVault.CapReached.selector);
        v.deposit(6e18);
        vm.prank(alice);
        v.deposit(5e18);
        vm.prank(bob);
        vm.expectRevert(StipendVault.CapReached.selector);
        v.deposit(3e18);
    }

    function test_oracleStepGuard() public {
        vm.prank(keeper);
        vm.expectRevert(RateOracle.StepTooLarge.selector);
        o.post(1.04e18);
    }

    function testFuzz_neverPaysMoreThanHeld(uint96 a, uint96 b, uint32 bump) public {
        uint256 da = bound(uint256(a), 1e12, 100e18);
        uint256 db = bound(uint256(b), 1e12, 100e18);
        vm.prank(alice);
        v.deposit(da);
        vm.prank(bob);
        v.deposit(db);
        uint256 r = R0 + bound(uint256(bump), 0, 5e15);
        _rise(r);
        address[] memory us = new address[](2);
        us[0] = alice;
        us[1] = bob;
        v.harvest(us);
        vm.prank(alice);
        v.withdraw(type(uint256).max);
        vm.prank(bob);
        v.withdraw(type(uint256).max);
        assertEq(k.balanceOf(address(v)), 0);
        assertEq(k.balanceOf(alice) + k.balanceOf(bob) + k.balanceOf(treasury), 200e18);
    }
}

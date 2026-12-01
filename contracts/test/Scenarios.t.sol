// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "./Base.t.sol";
import {LockManager} from "../src/LockManager.sol";
import {OracleAdapter} from "../src/OracleAdapter.sol";
import {RiskManager} from "../src/RiskManager.sol";
import {CancelQuote, LockStatus, Quote, Side} from "../src/libraries/Types.sol";

/// @notice The brief's Phase 1 scenarios, with the mock oracle.
contract ScenariosTest is Base {
    uint256 internal constant NOTIONAL = 10_000 * USDC;

    function _lockThenMove(uint256 newRate) internal returns (uint256 id, uint256 got) {
        id = _create(_quote(alice, Side.SELL_BASE, NOTIONAL, 30 days));
        vm.warp(_lock(id).maturity);
        _setMarket(newRate);
        uint256 before = eurc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        got = eurc.balanceOf(alice) - before;
    }

    function test_scenario_rateUp5pct_customerStillGetsLockedAmount() public {
        (, uint256 got) = _lockThenMove((RATE * 105) / 100);
        assertEq(got, 9_180 * USDC);
    }

    function test_scenario_rateDown5pct_customerStillGetsLockedAmount() public {
        (, uint256 got) = _lockThenMove((RATE * 95) / 100);
        assertEq(got, 9_180 * USDC);
    }

    function test_scenario_feedStale_noNewLocks_existingSettle() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, NOTIONAL, 30 days));
        vm.warp(block.timestamp + 2 hours); // both feeds older than 1h max staleness
        Quote memory q = _quote(bob, Side.SELL_BASE, NOTIONAL, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(bob);
        vm.expectPartialRevert(OracleAdapter.StalePrice.selector);
        lm.createLock(q, sig);

        vm.warp(_lock(id).maturity);
        vm.prank(alice);
        settlement.settle(id); // settlement never reads the oracle
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }

    function test_scenario_feedsDisagree_noNewLocks() public {
        feedB.set(int256(92_000_000)); // 0.92 vs 0.918 → ~22 bps apart, limit 15
        Quote memory q = _quote(alice, Side.SELL_BASE, NOTIONAL, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectPartialRevert(OracleAdapter.PricesDisagree.selector);
        lm.createLock(q, sig);
    }

    function test_scenario_customerDefaults_depositCoversPool() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, NOTIONAL, 30 days));
        uint256 poolBefore = pool.totalAssets();
        vm.warp(_lock(id).maturity + GRACE);
        vm.prank(keeper);
        settlement.settleDefault(id);
        assertEq(pool.totalAssets() - poolBefore, 500 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Defaulted));
        assertEq(risk.customerExposure(alice), 0);
    }

    function test_scenario_earlyCancel_customerPaysTheDifference() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, NOTIONAL, 30 days));
        vm.warp(block.timestamp + 10 days);
        // rate moved 3% against us: unwind costs ~3% of 9,180 EUR ≈ $300
        CancelQuote memory c = CancelQuote(id, 300 * USDC, uint64(block.timestamp + 30), 999);
        bytes memory sig = _signCancel(c);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        lm.cancelLock(id, c, sig);
        assertEq(usdc.balanceOf(alice) - aliceBefore, 200 * USDC); // 500 deposit - 300 cost
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Cancelled));
    }

    function test_scenario_pausedStillSettles() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, NOTIONAL, 30 days));
        vm.prank(pauser);
        risk.pause();

        Quote memory q = _quote(bob, Side.SELL_BASE, NOTIONAL, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(bob);
        vm.expectRevert(RiskManager.NewLocksPaused.selector);
        lm.createLock(q, sig);

        vm.warp(_lock(id).maturity);
        vm.prank(keeper);
        settlement.settle(id);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }
}

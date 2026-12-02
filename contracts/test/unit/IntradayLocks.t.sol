// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {LockManager} from "../../src/LockManager.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";

/// @notice Intraday and weekend locks (decision 2026-12-02): `minTenor` of 1 hour, set with
///         `setParams`. Nothing else in the contracts assumes a tenor of a day or more.
contract IntradayLocksTest is Base {
    function setUp() public override {
        super.setUp();
        LockManager.Params memory p = defaultParams();
        p.minTenor = 1 hours;
        vm.prank(admin);
        lm.setParams(p);
    }

    function test_oneHourLock_createsAndSettles() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 10_000 * USDC, 1 hours);
        uint256 id = _create(q);
        Lock memory l = _lock(id);
        assertEq(l.maturity, block.timestamp + 1 hours);
        assertEq(uint8(l.status), uint8(LockStatus.Active));

        vm.warp(l.maturity);
        uint256 eurcBefore = eurc.balanceOf(alice);
        uint256 usdcBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(eurc.balanceOf(alice) - eurcBefore, 9_180 * USDC);
        assertEq(usdcBefore - usdc.balanceOf(alice), 9_500 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);
    }

    function test_oneHourLock_cancelAndDefault() public {
        uint256 a = _create(_quote(alice, Side.BUY_BASE, 1_000 * USDC, 1 hours));
        uint256 b = _create(_quote(bob, Side.SELL_BASE, 1_000 * USDC, 1 hours));

        // Cancel within the hour.
        vm.warp(block.timestamp + 30 minutes);
        _cancelAt(a, 5 * USDC);
        assertEq(uint8(_lock(a).status), uint8(LockStatus.Cancelled));

        // Default only after maturity + the full 48h grace, as for any other tenor.
        uint256 at = settlement.defaultableAt(b);
        assertEq(at, uint256(_lock(b).maturity) + GRACE);
        vm.warp(at);
        vm.prank(keeper);
        settlement.settleDefault(b);
        assertEq(uint8(_lock(b).status), uint8(LockStatus.Defaulted));
    }

    function test_weekendLock_72Hours() public {
        uint256 id = _create(_quote(alice, Side.BUY_BASE, 5_000 * USDC, 72 hours));
        vm.warp(_lock(id).maturity);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(keeper);
        settlement.settle(id);
        // BUY_BASE: receives 5,000 USDC plus the 250 deposit back
        assertEq(usdc.balanceOf(alice) - before, 5_250 * USDC);
    }

    function test_belowOneHourReverts() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 59 minutes);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.InvalidTenor.selector, 59 minutes));
        lm.createLock(q, sig);
    }

    function testFuzz_intradayLock_settlesExactly(uint256 notional, uint64 tenor, bool sell)
        public
    {
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        tenor = uint64(bound(tenor, 1 hours, 72 hours));
        Side side = sell ? Side.SELL_BASE : Side.BUY_BASE;
        Quote memory q = _quote(alice, side, notional, tenor);
        uint256 id = _create(q);
        vm.warp(q.maturity);
        uint256 before = sell ? eurc.balanceOf(alice) : usdc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        uint256 got = (sell ? eurc.balanceOf(alice) : usdc.balanceOf(alice)) - before;
        // BUY_BASE receives USDC, which is also the token its deposit is refunded in.
        assertEq(got, q.receiveAmount + (sell ? 0 : q.deposit));
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }

    function _cancelAt(uint256 id, uint256 cost) internal {
        CancelQuote memory c = CancelQuote(id, cost, uint64(block.timestamp + 30), nonce++);
        bytes memory sig = _signCancel(c);
        vm.prank(_lock(id).customer);
        lm.cancelLock(id, c, sig);
    }
}

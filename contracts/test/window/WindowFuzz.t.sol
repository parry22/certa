// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {WindowBase} from "./WindowBase.t.sol";
import {CancelQuote, Lock, LockStatus, Side} from "../../src/libraries/Types.sol";
import {Drawdown, Window, WindowQuote} from "../../src/libraries/WindowTypes.sol";

/// @notice Random drawdown sequences: whatever the sizes, times and rate, the drawdowns plus
///         the final settlement add up to the quoted amounts, each partial drawdown applies the
///         locked rate exactly, and deposits, reserves and exposure conserve.
contract WindowFuzzTest is WindowBase {
    struct Totals {
        uint256 delivered;
        uint256 received;
        uint256 depositBack;
    }

    // The run's state, in storage to keep the stack small.
    WindowQuote internal fq;
    uint256 internal fid;
    Window internal fw;
    Totals internal ft;
    uint256 internal lastReserve;

    function _setup(uint256 notionalSeed, uint256 rateSeed, bool sell, uint64 startIn)
        internal
        returns (WindowQuote memory q, uint256 id)
    {
        uint256 notional = bound(notionalSeed, 100 * USDC, 50_000 * USDC);
        // Within the oracle check (300 bps of 0.918).
        uint256 rate = bound(rateSeed, 0.892e18, 0.944e18);
        q = _wquoteAt(
            alice, sell ? Side.SELL_BASE : Side.BUY_BASE, notional, startIn, 60 days, rate
        );
        id = _wcreate(q);
    }

    function _balances() internal view returns (uint256 u, uint256 e) {
        return (usdc.balanceOf(alice), eurc.balanceOf(alice));
    }

    function testFuzz_drawdownSequence_conservesAndAppliesTheRateExactly(
        uint256 notionalSeed,
        uint256 rateSeed,
        bool sell,
        uint256[6] calldata sizes,
        uint256[6] calldata gaps
    ) public {
        (fq, fid) = _setup(notionalSeed, rateSeed, sell, 5 days);
        fw = _window(fid);
        vm.warp(fw.windowStart);
        lastReserve = _wlock(fid).reserve;

        for (uint256 i; i < sizes.length; ++i) {
            if (!_step(sizes[i], gaps[i])) break;
        }

        // Expiry: whatever remains settles at maturity.
        Lock memory rest = _wlock(fid);
        if (rest.status == LockStatus.Active) {
            vm.warp(rest.maturity);
            (uint256 u0, uint256 e0) = _balances();
            vm.prank(alice);
            ws.settle(fid);
            (uint256 u1, uint256 e1) = _balances();
            if (sell) {
                ft.delivered += u0 + rest.deposit - u1;
                ft.received += e1 - e0;
            } else {
                ft.delivered += e0 - e1;
                ft.received += u1 - u0 - rest.deposit;
            }
            ft.depositBack += rest.deposit;
            assertEq(_window(fid).drawnUsdc + rest.usdcNotional, fw.usdcNotional, "drawn + rest");
        } else {
            assertEq(_window(fid).drawnUsdc, fw.usdcNotional, "fully drawn");
        }

        assertEq(ft.delivered, fq.deliverAmount, "deliveries add up to the quote");
        assertEq(ft.received, fq.receiveAmount, "payouts add up to the quote");
        assertEq(ft.depositBack, fq.deposit, "the whole deposit came back");
        assertEq(uint8(_wlock(fid).status), uint8(LockStatus.Settled));
        assertEq(escrow.depositOf(fid), 0);
        assertEq(escrow.totalHeld(), 0);
        assertEq(pool.reserveOf(fid), 0);
        assertEq(pool.reservedAssets(), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(risk.netExposure(PAIR), 0);
    }

    /// @return more false once the lock is closed or the window is spent.
    function _step(uint256 sizeSeed, uint256 gapSeed) internal returns (bool more) {
        Lock memory l = _wlock(fid);
        if (l.status != LockStatus.Active) return false;
        uint256 left = l.maturity - block.timestamp;
        if (left <= 1) return false;
        // Somewhere in what is left of the window.
        vm.warp(block.timestamp + bound(gapSeed, 0, left - 1));
        uint256 amount = bound(sizeSeed, 1, l.usdcNotional);
        (uint256 u0, uint256 e0) = _balances();
        vm.prank(alice);
        try ws.drawdown(fid, amount) returns (Drawdown memory d) {
            if (amount < l.usdcNotional) _checkRate(l, amount, d);
            _checkMoved(u0, e0, d);
            ft.delivered += d.deliverAmount;
            ft.received += d.receiveAmount;
            ft.depositBack += d.depositReleased;
            _checkReserve();
        } catch (bytes memory reason) {
            // Only a drawdown so small that one leg rounds to zero may be refused.
            assertEq(bytes4(reason), bytes4(keccak256("DrawdownTooSmall(uint256)")));
        }
        Lock memory a = _wlock(fid);
        bool active = a.status == LockStatus.Active;
        assertEq(escrow.depositOf(fid), active ? a.deposit : 0, "escrow follows the remainder");
        assertEq(pool.reserveOf(fid), active ? a.reserve : 0, "pool follows the remainder");
        assertEq(risk.customerExposure(alice), active ? a.usdcNotional : 0, "exposure follows");
        return active;
    }

    /// Partial: the locked rate, rounded against the customer, exactly; the deposit pro rata.
    function _checkRate(Lock memory l, uint256 amount, Drawdown memory d) internal view {
        if (fq.side == Side.SELL_BASE) {
            uint256 exact = Math.mulDiv(amount, fq.rate, WAD);
            assertEq(d.receiveAmount, Math.min(exact, l.receiveAmount), "rate (sell)");
            assertEq(d.deliverAmount, amount);
        } else {
            uint256 exact = Math.mulDiv(amount, fq.rate, WAD, Math.Rounding.Ceil);
            assertEq(d.deliverAmount, Math.min(exact, l.deliverAmount), "rate (buy)");
            assertEq(d.receiveAmount, amount);
        }
        assertEq(d.depositReleased, Math.mulDiv(l.deposit, amount, l.usdcNotional), "deposit");
    }

    function _checkMoved(uint256 u0, uint256 e0, Drawdown memory d) internal view {
        (uint256 u1, uint256 e1) = _balances();
        if (fq.side == Side.SELL_BASE) {
            assertEq(u0 + d.depositReleased - u1, d.deliverAmount, "USDC delivered");
            assertEq(e1 - e0, d.receiveAmount, "EURC received");
        } else {
            assertEq(e0 - e1, d.deliverAmount, "EURC delivered");
            assertEq(u1 - u0, d.receiveAmount + d.depositReleased, "USDC received");
        }
    }

    function _checkReserve() internal {
        Lock memory a = _wlock(fid);
        assertLe(a.reserve, lastReserve, "reserve never grows");
        lastReserve = a.reserve;
        if (a.status == LockStatus.Active) {
            uint256 target =
                Math.mulDiv(fw.reserve, a.usdcNotional, fw.usdcNotional, Math.Rounding.Ceil);
            assertEq(a.reserve, target, "reserve follows the remainder");
            assertGt(a.reserve, 0);
        }
    }

    function testFuzz_cancelOrDefaultTheRemainder(
        uint256 notionalSeed,
        uint256 rateSeed,
        bool sell,
        uint256 drawSeed,
        uint256 costSeed,
        bool cancel
    ) public {
        (WindowQuote memory q, uint256 id) = _setup(notionalSeed, rateSeed, sell, 0);
        uint256 notional = sell ? q.deliverAmount : q.receiveAmount;
        _draw(alice, id, bound(drawSeed, 10 * USDC, notional - 10 * USDC));
        Lock memory l = _wlock(id);
        uint256 poolBefore = pool.totalAssets();
        assertEq(escrow.totalHeld(), l.deposit);

        if (cancel) {
            uint256 cost = bound(costSeed, 0, 2 * l.deposit);
            CancelQuote memory c = CancelQuote(id, cost, uint64(block.timestamp + 30), costSeed);
            bytes memory sig = _signDigest(pricerKey, wlm.hashCancelQuote(c));
            uint256 u0 = usdc.balanceOf(alice);
            vm.prank(alice);
            wlm.cancelLock(id, c, sig);
            assertEq(pool.totalAssets() - poolBefore, cost, "pool gets the cost");
            if (cost <= l.deposit) assertEq(usdc.balanceOf(alice) - u0, l.deposit - cost);
            else assertEq(u0 - usdc.balanceOf(alice), cost - l.deposit);
            assertEq(uint8(_wlock(id).status), uint8(LockStatus.Cancelled));
        } else {
            vm.warp(l.maturity + GRACE);
            vm.prank(keeper);
            ws.settleDefault(id);
            assertEq(pool.totalAssets() - poolBefore, l.deposit, "pool seizes what remains");
            assertEq(uint8(_wlock(id).status), uint8(LockStatus.Defaulted));
        }
        assertEq(escrow.totalHeld(), 0);
        assertEq(pool.reservedAssets(), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(risk.netExposure(PAIR), 0);
    }
}

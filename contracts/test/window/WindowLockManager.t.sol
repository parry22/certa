// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {WindowBase} from "./WindowBase.t.sol";
import {WindowLockManager} from "../../src/WindowLockManager.sol";
import {WindowSettlement} from "../../src/WindowSettlement.sol";
import {Settlement} from "../../src/Settlement.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {CancelQuote, Lock, LockStatus, Side} from "../../src/libraries/Types.sol";
import {Drawdown, Window, WindowQuote} from "../../src/libraries/WindowTypes.sol";

contract WindowLockManagerTest is WindowBase {
    uint256 internal constant N = 10_000 * USDC;

    // ---------------------------------------------------------------- create

    function test_create_recordsTheFullNotionalAndTheWindow() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 7 days, 30 days);
        uint256 aliceBefore = usdc.balanceOf(alice);

        vm.expectEmit(address(wlm));
        emit WindowLockManager.LockWindow(wlm.ID_OFFSET() + 1, q.windowStart);
        uint256 id = _wcreate(q);

        assertEq(id, wlm.ID_OFFSET() + 1);
        Lock memory l = _wlock(id);
        assertEq(uint8(l.status), uint8(LockStatus.Active));
        assertEq(l.deliverToken, address(usdc));
        assertEq(l.receiveToken, address(eurc));
        assertEq(l.usdcNotional, N);
        assertEq(l.receiveAmount, 9_180 * USDC);
        assertEq(l.deposit, 500 * USDC);
        assertEq(l.reserve, 1_000 * USDC);
        Window memory w = _window(id);
        assertEq(w.windowStart, q.windowStart);
        assertEq(w.usdcNotional, N);
        assertEq(w.reserve, 1_000 * USDC);
        assertEq(w.drawnUsdc, 0);
        // Deposit and fee on the full notional; risk on the full notional.
        assertEq(aliceBefore - usdc.balanceOf(alice), 500 * USDC + 30 * USDC);
        assertEq(escrow.depositOf(id), 500 * USDC);
        assertEq(pool.reserveOf(id), 1_000 * USDC);
        assertEq(risk.customerExposure(alice), N);
        assertEq(risk.netExposure(PAIR), int256(N));
        assertTrue(wlm.quoteNonceUsed(q.nonce));
    }

    function test_create_idsNeverCollideWithLockManager() public {
        uint256 regular = _create(_quote(alice, Side.SELL_BASE, N, 30 days));
        uint256 window = _wcreate(_wquote(alice, Side.SELL_BASE, 2 * N, 0, 30 days));
        assertEq(regular, 1);
        assertGt(window, wlm.ID_OFFSET());
        assertEq(escrow.depositOf(regular), 500 * USDC);
        assertEq(escrow.depositOf(window), 1_000 * USDC);
        assertEq(pool.reserveOf(regular), 1_000 * USDC);
        assertEq(pool.reserveOf(window), 2_000 * USDC);
        assertEq(risk.customerExposure(alice), 3 * N);
    }

    function test_create_riskLimitsApplyToTheFullNotional() public {
        // maxPerLock is 50,000 USDC: a window lock is measured on its whole notional.
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, 50_001 * USDC, 0, 30 days);
        bytes memory sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert();
        wlm.createLock(q, sig);
    }

    function test_create_usesLockManagersKybPairsAndPricer() public {
        address carol = makeAddr("carol");
        _mintAndApprove(carol, address(wlm), 1_000_000 * USDC, 0);
        WindowQuote memory q = _wquote(carol, Side.SELL_BASE, N, 0, 30 days);
        bytes memory sig = _wsign(q);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.NotKybApproved.selector, carol));
        wlm.createLock(q, sig);

        // A pricer revoked on LockManager can no longer sign window quotes either.
        vm.prank(admin);
        lm.revokeRole(Roles.PRICER, pricer);
        q = _wquote(alice, Side.SELL_BASE, N, 0, 30 days);
        sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert(WindowLockManager.InvalidSignature.selector);
        wlm.createLock(q, sig);
    }

    function test_create_refusesATamperedWindowOrABadWindow() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 7 days, 30 days);
        bytes memory sig = _wsign(q);
        q.windowStart = uint64(block.timestamp);
        vm.prank(alice);
        vm.expectRevert(WindowLockManager.InvalidSignature.selector);
        wlm.createLock(q, sig);

        q = _wquote(alice, Side.SELL_BASE, N, 30 days, 30 days);
        sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                WindowLockManager.InvalidWindow.selector, q.windowStart, q.maturity
            )
        );
        wlm.createLock(q, sig);
    }

    function test_create_checksTheSameBoundsAsLockManager() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 0, 1 days);
        bytes memory sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.InvalidTenor.selector, 1 days));
        wlm.createLock(q, sig);

        q = _wquote(alice, Side.SELL_BASE, N, 0, 30 days);
        q.fee = 101 * USDC; // maxFeeBps 100 → 100 USDC
        sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(WindowLockManager.FeeTooHigh.selector, 101 * USDC, 100 * USDC)
        );
        wlm.createLock(q, sig);

        q = _wquoteAt(alice, Side.SELL_BASE, N, 0, 30 days, 0.8e18);
        sig = _wsign(q);
        vm.prank(alice);
        vm.expectRevert();
        wlm.createLock(q, sig);

        q = _wquote(alice, Side.SELL_BASE, N, 0, 30 days);
        sig = _wsign(q);
        _wcreate(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.NonceUsed.selector, q.nonce));
        wlm.createLock(q, sig);
    }

    // ---------------------------------------------------------------- drawdown: the window

    function test_drawdown_onlyInsideTheWindow() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 7 days, 30 days));
        Window memory w = _window(id);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(WindowLockManager.WindowNotOpen.selector, w.windowStart)
        );
        ws.drawdown(id, 1_000 * USDC);

        vm.warp(w.windowStart);
        _draw(alice, id, 1_000 * USDC);

        vm.warp(_wlock(id).maturity);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.LockMatured.selector, id));
        ws.drawdown(id, 1_000 * USDC);
    }

    function test_drawdown_onlyTheCustomerAndValidAmounts() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        vm.prank(bob);
        vm.expectRevert(WindowSettlement.NotCustomer.selector);
        ws.drawdown(id, 1_000 * USDC);
        vm.prank(keeper);
        vm.expectRevert(WindowSettlement.NotCustomer.selector);
        ws.drawdown(id, 1_000 * USDC);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.InvalidDrawdown.selector, 0, N));
        ws.drawdown(id, 0);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(WindowLockManager.InvalidDrawdown.selector, N + 1, N)
        );
        ws.drawdown(id, N + 1);
        // One micro-USDC would pay 0.918 micro-EURC: refused rather than paid as zero.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.DrawdownTooSmall.selector, 1));
        ws.drawdown(id, 1);

        // Only WindowSettlement may book a drawdown.
        vm.prank(alice);
        vm.expectRevert();
        wlm.recordDrawdown(id, 1_000 * USDC);
    }

    // ---------------------------------------------------------------- early, mid, expiry

    /// The owner's metric: the rate used early, mid-window and at expiry, all correct.
    function test_earlyMidAndExpiry_sellBase() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 10 days, 30 days);
        uint256 id = _wcreate(q);
        Window memory w = _window(id);
        uint256 eurc0 = eurc.balanceOf(alice);
        uint256 usdc0 = usdc.balanceOf(alice);

        // Early: the window opens, 3,000 USDC at the locked rate.
        vm.warp(w.windowStart);
        _draw(alice, id, 3_000 * USDC);
        assertEq(eurc.balanceOf(alice) - eurc0, 2_754 * USDC, "early: 3,000 x 0.918");
        // 3,000 delivered, 150 of the 500 deposit back.
        assertEq(usdc0 - usdc.balanceOf(alice), 3_000 * USDC - 150 * USDC);
        Lock memory l = _wlock(id);
        assertEq(l.usdcNotional, 7_000 * USDC);
        assertEq(l.receiveAmount, 6_426 * USDC);
        assertEq(l.deposit, 350 * USDC);
        assertEq(l.reserve, 700 * USDC);
        assertEq(escrow.depositOf(id), 350 * USDC);
        assertEq(pool.reserveOf(id), 700 * USDC);
        assertEq(risk.customerExposure(alice), 7_000 * USDC);
        assertEq(risk.netExposure(PAIR), int256(7_000 * USDC));

        // Mid-window: 2,500 more.
        vm.warp(w.windowStart + (q.maturity - w.windowStart) / 2);
        _draw(alice, id, 2_500 * USDC);
        assertEq(eurc.balanceOf(alice) - eurc0, 2_754 * USDC + 2_295 * USDC, "mid: 2,500 x 0.918");
        l = _wlock(id);
        assertEq(l.usdcNotional, 4_500 * USDC);
        assertEq(l.deposit, 225 * USDC);
        assertEq(l.reserve, 450 * USDC);
        assertEq(_window(id).drawnUsdc, 5_500 * USDC);
        assertEq(_window(id).drawdowns, 2);

        // Expiry: the remaining 4,500 settles at maturity, deposit back in full.
        vm.warp(q.maturity);
        vm.prank(alice);
        ws.settle(id);
        assertEq(eurc.balanceOf(alice) - eurc0, 9_180 * USDC, "total = quoted receive amount");
        assertEq(usdc0 - usdc.balanceOf(alice), N - 500 * USDC, "notional delivered, deposit back");
        assertEq(uint8(_wlock(id).status), uint8(LockStatus.Settled));
        assertEq(escrow.depositOf(id), 0);
        assertEq(pool.reserveOf(id), 0);
        assertEq(pool.reservedAssets(), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(risk.netExposure(PAIR), 0);
    }

    function test_earlyMidAndExpiry_buyBase() public {
        // Customer delivers EURC, receives USDC. 0.918 EURC per USDC.
        WindowQuote memory q = _wquote(alice, Side.BUY_BASE, N, 0, 30 days);
        uint256 id = _wcreate(q);
        uint256 eurc0 = eurc.balanceOf(alice);
        uint256 usdc0 = usdc.balanceOf(alice);

        _draw(alice, id, 1_234_567_891); // 1,234.567891 USDC
        uint256 delivered1 = Math.mulDiv(1_234_567_891, RATE, WAD, Math.Rounding.Ceil);
        assertEq(eurc0 - eurc.balanceOf(alice), delivered1, "EURC rounded up for the pool");
        uint256 dep1 = Math.mulDiv(500 * USDC, 1_234_567_891, N);
        assertEq(usdc.balanceOf(alice) - usdc0, 1_234_567_891 + dep1);
        assertEq(risk.netExposure(PAIR), -int256(N - 1_234_567_891));

        vm.warp(block.timestamp + 15 days);
        _draw(alice, id, 3_000 * USDC);

        vm.warp(q.maturity);
        vm.prank(keeper); // auto-settle of the remainder
        ws.settle(id);
        assertEq(eurc0 - eurc.balanceOf(alice), q.deliverAmount, "EURC delivered in total");
        assertEq(usdc.balanceOf(alice) - usdc0, N + 500 * USDC, "USDC received + deposit back");
        assertEq(risk.netExposure(PAIR), 0);
        assertEq(pool.reservedAssets(), 0);
    }

    function test_drawingEverythingSettlesTheLock() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        uint256 eurc0 = eurc.balanceOf(alice);
        _draw(alice, id, 4_000 * USDC);

        vm.expectEmit(address(wlm));
        emit WindowLockManager.LockClosed(id, LockStatus.Settled);
        _draw(alice, id, 6_000 * USDC);

        Lock memory l = _wlock(id);
        assertEq(uint8(l.status), uint8(LockStatus.Settled));
        assertEq(l.usdcNotional, 0);
        assertEq(l.deposit, 0);
        assertEq(l.reserve, 0);
        assertEq(eurc.balanceOf(alice) - eurc0, 9_180 * USDC);
        assertEq(escrow.depositOf(id), 0);
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);

        vm.warp(block.timestamp + 31 days);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(Settlement.LockNotActive.selector, id));
        ws.settle(id);
    }

    function test_settleBeforeMaturityRefused_windowIsForDrawdowns() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        vm.prank(alice);
        vm.expectRevert();
        ws.settle(id);
    }

    // ---------------------------------------------------------------- cancel and default

    function test_cancelTheRemainder_afterADrawdown() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        _draw(alice, id, 6_000 * USDC); // 200 of the deposit remains
        uint256 poolBefore = pool.totalAssets();
        uint256 usdc0 = usdc.balanceOf(alice);

        CancelQuote memory c = CancelQuote(id, 50 * USDC, uint64(block.timestamp + 30), 77);
        bytes memory sig = _signDigest(pricerKey, wlm.hashCancelQuote(c));
        vm.prank(alice);
        wlm.cancelLock(id, c, sig);

        assertEq(uint8(_wlock(id).status), uint8(LockStatus.Cancelled));
        assertEq(pool.totalAssets() - poolBefore, 50 * USDC);
        assertEq(usdc.balanceOf(alice) - usdc0, 150 * USDC);
        assertEq(escrow.depositOf(id), 0);
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(risk.netExposure(PAIR), 0);
    }

    function test_cancelQuoteForLockManagerDoesNotWorkHere() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        CancelQuote memory c = CancelQuote(id, 0, uint64(block.timestamp + 30), 78);
        bytes memory lmSig = _signCancel(c); // LockManager's domain
        vm.prank(alice);
        vm.expectRevert(WindowLockManager.InvalidSignature.selector);
        wlm.cancelLock(id, c, lmSig);
    }

    function test_defaultSeizesOnlyTheRemainingDeposit() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 0, 30 days);
        uint256 id = _wcreate(q);
        _draw(alice, id, 8_000 * USDC); // 100 of the deposit remains

        vm.warp(q.maturity + GRACE);
        uint256 poolBefore = pool.totalAssets();
        vm.prank(keeper);
        ws.settleDefault(id);
        assertEq(pool.totalAssets() - poolBefore, 100 * USDC);
        assertEq(uint8(_wlock(id).status), uint8(LockStatus.Defaulted));
        assertEq(pool.reservedAssets(), 0);
        assertEq(risk.customerExposure(alice), 0);
    }

    // ---------------------------------------------------------------- pool, pause, float

    function test_pauseNeverBlocksDrawdownsOrSettlement() public {
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, N, 0, 30 days);
        uint256 id = _wcreate(q);
        vm.prank(pauser);
        risk.pause();
        _draw(alice, id, 1_000 * USDC);
        vm.warp(q.maturity);
        vm.prank(alice);
        ws.settle(id);
        assertEq(uint8(_wlock(id).status), uint8(LockStatus.Settled));
    }

    function test_shortFloat_payoutOwed_thenClaimed() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        uint256 floatEurc = ws.floatAvailable(address(eurc));
        vm.prank(treasury);
        ws.withdrawFloat(IERC20(address(eurc)), floatEurc, treasury);

        _draw(alice, id, 1_000 * USDC);
        assertEq(ws.claimable(address(eurc), alice), 918 * USDC);
        assertEq(_wlock(id).usdcNotional, 9_000 * USDC, "the drawdown still counts");

        ws.fundFloat(IERC20(address(eurc)), 1_000 * USDC);
        uint256 before = eurc.balanceOf(alice);
        vm.prank(alice);
        ws.claim(address(eurc));
        assertEq(eurc.balanceOf(alice) - before, 918 * USDC);
    }

    function test_overReservedPool_keepsTheLargerReserve() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        // As if hedge losses took the pool below its reserves (400 USDC left against 1,000
        // reserved): taking the smaller 500 reserve again would revert, so the drawdown keeps
        // the larger one and still goes through.
        vm.mockCall(address(pool), abi.encodeWithSignature("totalAssets()"), abi.encode(400 * USDC));
        _draw(alice, id, 5_000 * USDC);
        vm.clearMockedCalls();
        assertEq(_wlock(id).reserve, 1_000 * USDC);
        assertEq(pool.reserveOf(id), 1_000 * USDC);
        assertEq(_wlock(id).usdcNotional, 5_000 * USDC);
        // The next drawdown, with the pool healthy again, shrinks it.
        _draw(alice, id, 1_000 * USDC);
        assertEq(_wlock(id).reserve, 400 * USDC);
        assertEq(pool.reserveOf(id), 400 * USDC);
    }

    function test_drawdownReturnsWhatMoved() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, N, 0, 30 days));
        vm.prank(alice);
        Drawdown memory d = ws.drawdown(id, 2_000 * USDC);
        assertEq(d.usdcAmount, 2_000 * USDC);
        assertEq(d.deliverAmount, 2_000 * USDC);
        assertEq(d.receiveAmount, 1_836 * USDC);
        assertEq(d.depositReleased, 100 * USDC);
    }
}

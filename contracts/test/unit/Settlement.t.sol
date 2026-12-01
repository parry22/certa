// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {Settlement} from "../../src/Settlement.sol";
import {PullPayer} from "../../src/libraries/PullPayer.sol";
import {Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";

contract SettlementTest is Base {
    function test_settle_sellBase_paysExactEurcAndReturnsDeposit() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity);
        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 eurcBefore = eurc.balanceOf(alice);

        vm.prank(alice);
        settlement.settle(id);

        assertEq(eurc.balanceOf(alice) - eurcBefore, 9_180 * USDC);
        // delivered 10,000, got the 500 deposit back
        assertEq(usdcBefore - usdc.balanceOf(alice), 9_500 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(escrow.depositOf(id), 0);
    }

    function test_settle_buyBase_byKeeper() public {
        uint256 id = _create(_quote(bob, Side.BUY_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity + 1 hours);
        uint256 usdcBefore = usdc.balanceOf(bob);
        uint256 eurcBefore = eurc.balanceOf(bob);
        vm.prank(keeper);
        settlement.settle(id);
        assertEq(eurcBefore - eurc.balanceOf(bob), 9_180 * USDC);
        assertEq(usdc.balanceOf(bob) - usdcBefore, 10_000 * USDC + 500 * USDC);
    }

    function test_settle_toSeparateReceiver() public {
        address payout = makeAddr("payout");
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.receiver = payout;
        uint256 id = _create(q);
        vm.warp(q.maturity);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(eurc.balanceOf(payout), 918 * USDC);
    }

    function test_settle_reverts() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.expectRevert(abi.encodeWithSelector(Settlement.NotMatured.selector, _lock(id).maturity));
        vm.prank(alice);
        settlement.settle(id);

        vm.warp(_lock(id).maturity);
        vm.expectRevert(Settlement.NotCustomerOrKeeper.selector);
        vm.prank(stranger);
        settlement.settle(id);

        vm.prank(alice);
        settlement.settle(id);
        vm.expectRevert(abi.encodeWithSelector(Settlement.LockNotActive.selector, id));
        vm.prank(alice);
        settlement.settle(id);
    }

    function test_settle_floatShort_settlesAndOwesExactPayout() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        uint256 floatNow = settlement.floatAvailable(address(eurc));
        vm.prank(treasury);
        settlement.withdrawFloat(IERC20(address(eurc)), floatNow - 100 * USDC, treasury);
        vm.warp(_lock(id).maturity);

        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 eurcBefore = eurc.balanceOf(alice);
        vm.expectEmit(address(settlement));
        emit Settlement.PayoutOwed(id, alice, address(eurc), 9_180 * USDC);
        vm.prank(alice);
        settlement.settle(id);

        // Delivered, deposit back, lock settled: a customer who delivers can't be defaulted.
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
        assertEq(usdcBefore - usdc.balanceOf(alice), 10_000 * USDC - 500 * USDC);
        assertEq(eurc.balanceOf(alice), eurcBefore);
        assertEq(settlement.claimable(address(eurc), alice), 9_180 * USDC);
        assertEq(settlement.floatAvailable(address(eurc)), 0);
        assertEq(settlement.floatShortfall(address(eurc)), 9_080 * USDC);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(Settlement.LockNotActive.selector, id));
        settlement.settleDefault(id);

        // TREASURY can't take any of the remaining (owed) float.
        vm.prank(treasury);
        vm.expectRevert(
            abi.encodeWithSelector(Settlement.InsufficientFloat.selector, address(eurc), 1, 0)
        );
        settlement.withdrawFloat(IERC20(address(eurc)), 1, treasury);

        // Claim waits for the refill, then pays exactly the locked amount.
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                PullPayer.ClaimNotYetFunded.selector, address(eurc), 9_180 * USDC, 100 * USDC
            )
        );
        settlement.claim(address(eurc));
        eurc.mint(address(this), 9_080 * USDC);
        eurc.approve(address(settlement), 9_080 * USDC);
        settlement.fundFloat(IERC20(address(eurc)), 9_080 * USDC);
        assertEq(settlement.floatShortfall(address(eurc)), 0);
        vm.prank(alice);
        settlement.claim(address(eurc));
        assertEq(eurc.balanceOf(alice) - eurcBefore, 9_180 * USDC);
        assertEq(settlement.totalClaimable(address(eurc)), 0);
    }

    function test_settle_blockedReceiver_paymentBecomesClaimable() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity);
        eurc.setBlocked(alice, true);
        vm.prank(keeper);
        settlement.settle(id); // never blocked by one recipient

        assertEq(settlement.claimable(address(eurc), alice), 918 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
        // owed EURC is no longer available float
        uint256 avail = settlement.floatAvailable(address(eurc));
        assertEq(avail, eurc.balanceOf(address(settlement)) - 918 * USDC);

        vm.prank(alice);
        vm.expectRevert(); // still blocked
        settlement.claim(address(eurc));

        eurc.setBlocked(alice, false);
        vm.prank(alice);
        settlement.claim(address(eurc));
        assertEq(settlement.claimable(address(eurc), alice), 0);
        vm.prank(alice);
        vm.expectRevert(PullPayer.NothingToClaim.selector);
        settlement.claim(address(eurc));
    }

    function test_settleDefault_afterGrace_seizesDepositToPool() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        Lock memory l = _lock(id);
        vm.warp(l.maturity + GRACE - 1);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(Settlement.GraceNotElapsed.selector, uint256(l.maturity) + GRACE)
        );
        settlement.settleDefault(id);

        vm.warp(l.maturity + GRACE);
        uint256 poolBefore = pool.totalAssets();
        vm.prank(keeper);
        settlement.settleDefault(id);
        assertEq(pool.totalAssets() - poolBefore, 500 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Defaulted));
        assertEq(pool.reservedAssets(), 0);

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(Settlement.LockNotActive.selector, id));
        settlement.settleDefault(id);
        vm.prank(stranger);
        vm.expectRevert();
        settlement.settleDefault(id);
    }

    function test_lateSettleStillWorksBeforeDefault() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity + GRACE + 10 days);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }

    function test_float_fundAndWithdraw() public {
        uint256 before = settlement.floatAvailable(address(usdc));
        settlement.fundFloat(IERC20(address(usdc)), 10 * USDC);
        assertEq(settlement.floatAvailable(address(usdc)), before + 10 * USDC);

        vm.prank(stranger);
        vm.expectRevert();
        settlement.withdrawFloat(IERC20(address(usdc)), 1, stranger);

        vm.prank(treasury);
        vm.expectRevert(
            abi.encodeWithSelector(
                Settlement.InsufficientFloat.selector,
                address(usdc),
                before + 11 * USDC,
                before + 10 * USDC
            )
        );
        settlement.withdrawFloat(IERC20(address(usdc)), before + 11 * USDC, treasury);
    }

    function test_gracePeriod_setter() public {
        vm.startPrank(admin);
        settlement.setGracePeriod(24 hours);
        assertEq(settlement.gracePeriod(), 24 hours);
        vm.expectRevert(Settlement.InvalidConfig.selector);
        settlement.setGracePeriod(0);
        vm.expectRevert(Settlement.InvalidConfig.selector);
        settlement.setGracePeriod(31 days);
        vm.stopPrank();
    }

    function test_grace_loweringNeverShortensExistingLocks() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        Lock memory l = _lock(id);
        vm.warp(block.timestamp + 1 days);
        vm.prank(admin);
        settlement.setGracePeriod(1 hours);

        // The existing lock keeps its 48h grace.
        assertEq(settlement.graceFor(l.createdAt), GRACE);
        assertEq(settlement.defaultableAt(id), uint256(l.maturity) + GRACE);
        vm.warp(l.maturity + 1 hours);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(Settlement.GraceNotElapsed.selector, uint256(l.maturity) + GRACE)
        );
        settlement.settleDefault(id);

        // A lock created after the change gets the new, shorter grace.
        _setMarket(RATE);
        uint256 id2 = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        assertEq(settlement.defaultableAt(id2), uint256(_lock(id2).maturity) + 1 hours);
    }

    function test_grace_loweredInSameBlockAsCreation_keepsOldGrace() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.prank(admin);
        settlement.setGracePeriod(1 hours); // same timestamp as the lock's creation
        assertEq(settlement.defaultableAt(id), uint256(_lock(id).maturity) + GRACE);
    }

    function test_grace_loweredLaterInLockBlock_keepsOldGrace() public {
        // A later block than deployment: lock first, then the grace drops in that block.
        vm.warp(block.timestamp + 1 days);
        _setMarket(RATE);
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.startPrank(admin);
        settlement.setGracePeriod(2 hours);
        settlement.setGracePeriod(1 hours);
        vm.stopPrank();
        assertEq(settlement.defaultableAt(id), uint256(_lock(id).maturity) + GRACE);

        // Locks from the next block on get the new grace.
        vm.warp(block.timestamp + 1);
        _setMarket(RATE);
        uint256 id2 = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        assertEq(settlement.defaultableAt(id2), uint256(_lock(id2).maturity) + 1 hours);
    }

    function test_grace_raisingAppliesToExistingLocks() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        Lock memory l = _lock(id);
        vm.prank(admin);
        settlement.setGracePeriod(7 days);
        assertEq(settlement.defaultableAt(id), uint256(l.maturity) + 7 days);
        vm.warp(l.maturity + GRACE);
        vm.prank(keeper);
        vm.expectPartialRevert(Settlement.GraceNotElapsed.selector);
        settlement.settleDefault(id);
    }

    function test_constructor_rejectsZeroPool() public {
        vm.expectRevert(Settlement.InvalidConfig.selector);
        new Settlement(admin, lm, escrow, address(0), GRACE);
    }

    function testFuzz_settle_alwaysPaysExactlyLockedAmount(
        uint256 notional,
        uint256 rate,
        uint256 lateBy,
        bool sell
    ) public {
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        rate = bound(rate, 0.5e18, 2e18);
        lateBy = bound(lateBy, 0, 60 days);
        _setMarket(rate);
        Quote memory q =
            _quoteAt(alice, sell ? Side.SELL_BASE : Side.BUY_BASE, notional, 30 days, rate);
        uint256 id = _create(q);

        // the market moves wildly before maturity: payout must not change
        vm.warp(q.maturity + lateBy);
        _setMarket(rate * 3 / 2);

        IERC20 receiveToken = IERC20(_lock(id).receiveToken);
        uint256 before = receiveToken.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        uint256 got = receiveToken.balanceOf(alice) - before;
        uint256 refund = sell ? 0 : q.deposit; // deposit comes back in USDC
        assertEq(got, q.receiveAmount + refund);
    }
}

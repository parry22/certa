// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {Side} from "../../src/libraries/Types.sol";

contract CertaPoolTest is Base {
    function test_metadataAndStandardWithdrawDisabled() public {
        assertEq(pool.symbol(), "cpUSDC");
        assertEq(pool.asset(), address(usdc));
        assertEq(pool.maxWithdraw(lp), 0);
        assertEq(pool.maxRedeem(lp), 0);
        vm.startPrank(lp);
        vm.expectRevert(CertaPool.UseRequestRedeem.selector);
        pool.withdraw(1, lp, lp);
        vm.expectRevert(CertaPool.UseRequestRedeem.selector);
        pool.redeem(1, lp, lp);
        vm.stopPrank();
    }

    function test_withdrawalQueue_fullFlow() public {
        uint256 shares = pool.balanceOf(lp) / 4;
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        assertEq(pool.queuedShares(), shares);
        assertEq(pool.balanceOf(address(pool)), shares);

        vm.prank(lp);
        vm.expectPartialRevert(CertaPool.NoticeNotElapsed.selector);
        pool.claim(rid);

        vm.prank(stranger);
        vm.expectRevert(CertaPool.NotRequestOwner.selector);
        pool.claim(rid);

        vm.warp(block.timestamp + NOTICE);
        uint256 before = usdc.balanceOf(lp);
        vm.prank(lp);
        uint256 assets = pool.claim(rid);
        assertApproxEqAbs(assets, 250_000 * USDC, 1);
        assertEq(usdc.balanceOf(lp) - before, assets);
        assertEq(pool.queuedShares(), 0);

        vm.prank(lp);
        vm.expectRevert(CertaPool.RequestNotOpen.selector);
        pool.claim(rid);
    }

    function test_withdrawalQueue_cancel() public {
        uint256 shares = pool.balanceOf(lp);
        vm.startPrank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        assertEq(pool.balanceOf(lp), 0);
        pool.cancelWithdrawal(rid);
        assertEq(pool.balanceOf(lp), shares);
        vm.expectRevert(CertaPool.ZeroShares.selector);
        pool.requestRedeem(0, lp);
        vm.expectRevert(CertaPool.ZeroReceiver.selector);
        pool.requestRedeem(1, address(0));
        vm.stopPrank();
    }

    function test_claim_cannotTakeReservedCapital() public {
        // 50 locks of 50k reserve 250k, leaving ~750k free; LP tries to pull everything
        for (uint256 i; i < 5; ++i) {
            address c = makeAddr(string(abi.encode(i)));
            _mintAndApprove(c, address(lm), 100_000 * USDC, 0);
            address[] memory k = new address[](1);
            k[0] = c;
            vm.prank(compliance);
            lm.setKyb(k, true);
            for (uint256 j; j < 5; ++j) {
                _create(
                    _quoteAt(
                        c, j % 2 == 0 ? Side.SELL_BASE : Side.BUY_BASE, 50_000 * USDC, 30 days, RATE
                    )
                );
                _setMarket(RATE);
            }
        }
        assertEq(pool.reservedAssets(), 125_000 * USDC);
        uint256 shares = pool.balanceOf(lp);
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        vm.warp(block.timestamp + NOTICE);
        vm.prank(lp);
        vm.expectPartialRevert(CertaPool.InsufficientFreeAssets.selector);
        pool.claim(rid);
        assertGt(pool.utilisationBps(), 0);
    }

    function test_feesRaiseSharePrice() public {
        uint256 priceBefore = pool.convertToAssets(1e12);
        _create(_quote(alice, Side.SELL_BASE, 50_000 * USDC, 30 days));
        assertGt(pool.convertToAssets(1e12), priceBefore);
    }

    function test_reserve_guards() public {
        vm.prank(stranger);
        vm.expectRevert();
        pool.reserve(1, 1);

        vm.startPrank(address(lm));
        pool.reserve(1, 10);
        vm.expectRevert(abi.encodeWithSelector(CertaPool.ReserveExists.selector, 1));
        pool.reserve(1, 10);
        vm.expectPartialRevert(CertaPool.ReserveExceedsAssets.selector);
        pool.reserve(2, 2_000_000 * USDC);
        pool.releaseReserve(1);
        vm.expectRevert(abi.encodeWithSelector(CertaPool.NoReserve.selector, 1));
        pool.releaseReserve(1);
        vm.stopPrank();
    }

    function test_noticeSetterAndEmptyPool() public {
        vm.startPrank(admin);
        pool.setWithdrawalNotice(14 days);
        assertEq(pool.withdrawalNotice(), 14 days);
        vm.expectRevert(CertaPool.InvalidNotice.selector);
        pool.setWithdrawalNotice(91 days);
        vm.stopPrank();

        CertaPool empty = new CertaPool(IERC20(address(usdc)), admin, NOTICE);
        assertEq(empty.utilisationBps(), 0);
        assertEq(empty.freeAssets(), 0);
        vm.expectRevert(CertaPool.InvalidNotice.selector);
        new CertaPool(IERC20(address(usdc)), admin, 91 days);
    }

    function test_freeAssets_zeroWhenFullyReserved() public {
        vm.startPrank(address(lm));
        pool.reserve(1, pool.totalAssets());
        vm.stopPrank();
        assertEq(pool.freeAssets(), 0);
    }

    function test_inflationAttack_isNotProfitable() public {
        CertaPool fresh = new CertaPool(IERC20(address(usdc)), admin, NOTICE);
        address attacker = makeAddr("attacker");
        address victim = makeAddr("victim");
        _mintAndApprove(attacker, address(fresh), 1_000_001 * USDC, 0);
        _mintAndApprove(victim, address(fresh), 100_000 * USDC, 0);
        vm.startPrank(attacker);
        fresh.deposit(1, attacker);
        usdc.transfer(address(fresh), 1_000_000 * USDC); // donation
        vm.stopPrank();
        vm.prank(victim);
        uint256 shares = fresh.deposit(100_000 * USDC, victim);
        assertGt(shares, 0);
        assertApproxEqRel(fresh.previewRedeem(shares), 100_000 * USDC, 0.01e18);
    }
}

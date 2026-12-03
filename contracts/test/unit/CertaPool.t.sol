// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {CertaPool, IPullPayerClaim} from "../../src/CertaPool.sol";
import {IRiskManager} from "../../src/interfaces/IRiskManager.sol";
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
        pool.claim(rid, shares);

        vm.prank(stranger);
        vm.expectRevert(CertaPool.NotRequestOwner.selector);
        pool.claim(rid, shares);

        vm.warp(block.timestamp + NOTICE);
        uint256 before = usdc.balanceOf(lp);
        vm.prank(lp);
        uint256 assets = pool.claim(rid, shares);
        assertApproxEqAbs(assets, 250_000 * USDC, 1);
        assertEq(usdc.balanceOf(lp) - before, assets);
        assertEq(pool.queuedShares(), 0);

        vm.prank(lp);
        vm.expectRevert(CertaPool.RequestNotOpen.selector);
        pool.claim(rid, shares);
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
        pool.claim(rid, shares);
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

    // ------------------------------------------------ queue pricing, partial claims, cap

    function test_preQueuedRequest_earnsNothingWhileQueued() public {
        // An LP who queues at deposit time to skip the notice later gains nothing by it.
        address lp2 = makeAddr("lp2");
        _mintAndApprove(lp2, address(pool), 1_000_000 * USDC, 0);
        vm.startPrank(lp2);
        uint256 shares = pool.deposit(1_000_000 * USDC, lp2);
        uint256 rid = pool.requestRedeem(shares, lp2);
        vm.stopPrank();
        (,,, uint256 atRequest,,) = pool.requests(rid);
        assertApproxEqAbs(atRequest, 1_000_000 * USDC, 1);

        // Fees raise the share price while the request sits in the queue.
        _create(_quote(alice, Side.SELL_BASE, 50_000 * USDC, 30 days));
        vm.warp(block.timestamp + 60 days);
        assertGt(pool.previewRedeem(shares), atRequest);

        vm.prank(lp2);
        uint256 assets = pool.claim(rid, shares);
        assertEq(assets, atRequest); // value at request, not the higher value now
    }

    function test_claim_partialAndBounds() public {
        uint256 shares = pool.balanceOf(lp) / 2;
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        vm.warp(block.timestamp + NOTICE);
        vm.startPrank(lp);
        vm.expectRevert(CertaPool.ZeroShares.selector);
        pool.claim(rid, 0);
        vm.expectRevert(
            abi.encodeWithSelector(CertaPool.ClaimExceedsRequest.selector, shares + 1, shares)
        );
        pool.claim(rid, shares + 1);

        uint256 first = pool.claim(rid, shares / 4);
        assertApproxEqAbs(first, 125_000 * USDC, 1);
        (,, uint256 left,,, bool open) = pool.requests(rid);
        assertEq(left, shares - shares / 4);
        assertTrue(open);
        pool.claim(rid, left);
        (,,,,, open) = pool.requests(rid);
        assertFalse(open);
        assertEq(pool.queuedShares(), 0);
        vm.stopPrank();
    }

    function test_claim_cannotPushUtilisationAboveCap() public {
        // Reserve 300k of 1M (30%). The 60% cap means at least 500k must stay: 500k claimable.
        vm.prank(address(lm));
        pool.reserve(99, 300_000 * USDC);
        assertEq(pool.claimableUnderCap(), 500_000 * USDC);

        uint256 shares = pool.balanceOf(lp);
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        vm.warp(block.timestamp + NOTICE);
        // 70% of shares is ~700k: more than free-under-cap, though less than free assets.
        uint256 part = (shares * 70) / 100;
        vm.prank(lp);
        vm.expectPartialRevert(CertaPool.UtilisationCapReached.selector);
        pool.claim(rid, part);

        vm.prank(lp);
        uint256 got = pool.claim(rid, shares / 2);
        assertApproxEqAbs(got, 500_000 * USDC, 1);
        assertLe(pool.utilisationBps(), 6000);
    }

    function test_claimableUnderCap_withoutRiskManagerIsFreeAssets() public {
        CertaPool bare = new CertaPool(IERC20(address(usdc)), admin, NOTICE);
        assertEq(address(bare.riskManager()), address(0));
        assertEq(bare.claimableUnderCap(), bare.freeAssets());
        vm.prank(stranger);
        vm.expectRevert();
        bare.setRiskManager(IRiskManager(address(risk)));
        vm.prank(admin);
        bare.setRiskManager(IRiskManager(address(risk)));
        assertEq(address(bare.riskManager()), address(risk));
        // Empty pool: nothing reserved, nothing to claim.
        assertEq(bare.claimableUnderCap(), 0);
    }

    function test_collectDeferred_recoversAPaymentTheEscrowCouldNotSend() public {
        // If USDC ever blocked the pool, a seized deposit would be owed to it by the escrow.
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity + GRACE);
        usdc.setBlocked(address(pool), true);
        vm.prank(keeper);
        settlement.settleDefault(id);
        assertEq(escrow.claimable(address(usdc), address(pool)), 500 * USDC);

        usdc.setBlocked(address(pool), false);
        uint256 before = pool.totalAssets();
        vm.prank(stranger); // anyone may trigger it; funds only reach the pool
        pool.collectDeferred(IPullPayerClaim(address(escrow)));
        assertEq(pool.totalAssets() - before, 500 * USDC);
        assertEq(escrow.claimable(address(usdc), address(pool)), 0);
    }

    // ---------------------------------------------------------------- v1.2 review fix 1

    /// @dev A cancelled request gets back only the shares worth its value at request; gains
    ///      earned while queued go to the LPs who stayed.
    function test_cancelWithdrawal_afterGain_returnsValueAtRequest_burnsTheRest() public {
        address lp2 = makeAddr("lp2");
        _mintAndApprove(lp2, address(pool), 1_000_000 * USDC, 0);
        vm.startPrank(lp2);
        uint256 shares = pool.deposit(1_000_000 * USDC, lp2);
        uint256 rid = pool.requestRedeem(shares, lp2);
        vm.stopPrank();
        (,,, uint256 atRequest,,) = pool.requests(rid);

        // A fee arrives while the request is queued.
        uint256 lpValueBefore = pool.previewRedeem(pool.balanceOf(lp));
        usdc.mint(address(pool), 20_000 * USDC);
        uint256 supplyBefore = pool.totalSupply();

        vm.expectEmit(address(pool));
        emit CertaPool.WithdrawalCancelled(rid);
        vm.prank(lp2);
        pool.cancelWithdrawal(rid);

        uint256 back = pool.balanceOf(lp2);
        assertLt(back, shares);
        assertEq(pool.queuedShares(), 0);
        assertEq(pool.balanceOf(address(pool)), 0);
        assertEq(pool.totalSupply(), supplyBefore - (shares - back));
        // lp2 keeps what the shares were worth when queued (to within one minor unit)...
        assertApproxEqAbs(pool.previewRedeem(back), atRequest, 1);
        // ...and the staying LP gets the whole fee.
        assertApproxEqAbs(pool.previewRedeem(pool.balanceOf(lp)) - lpValueBefore, 20_000 * USDC, 2);
    }

    function test_cancelWithdrawal_afterLoss_returnsAllShares() public {
        uint256 shares = pool.balanceOf(lp) / 2;
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        // A hedge loss lowers the share price while the request is queued.
        vm.prank(hedger);
        vault.draw(venueA, 10_000 * USDC);
        vm.prank(admin);
        vault.recordLoss(10_000 * USDC, "loss");

        uint256 supplyBefore = pool.totalSupply();
        vm.prank(lp);
        pool.cancelWithdrawal(rid);
        assertEq(pool.balanceOf(lp), shares * 2);
        assertEq(pool.totalSupply(), supplyBefore);
    }
}

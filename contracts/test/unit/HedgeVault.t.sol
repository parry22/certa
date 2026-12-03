// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {HedgeVault} from "../../src/HedgeVault.sol";
import {IHedgePool} from "../../src/interfaces/IHedgePool.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {Side} from "../../src/libraries/Types.sol";

/// @notice v1.2 HedgeVault: the hedger moves pool USDC to allowlisted venue deposit
///         addresses as margin, within a total and a daily cap, and returns it later.
contract HedgeVaultTest is Base {
    uint256 internal constant POOL = 1_000_000 * USDC; // what the LP deposited in Base
    uint256 internal constant DAY_CAP = 50_000 * USDC; // 5%
    uint256 internal constant TOTAL_CAP = 200_000 * USDC; // 20%

    event Drawn(address indexed venue, uint256 amount, uint256 outstanding, uint256 drawnToday);
    event Repaid(address indexed from, uint256 amount, uint256 principal, uint256 profit);
    event LossRecorded(uint256 amount, bytes32 indexed ref, uint256 outstanding);
    event HedgeFunded(address indexed to, uint256 amount, uint256 hedgeOutstanding);

    function _draw(uint256 amount) internal {
        vm.prank(hedger);
        vault.draw(venueA, amount);
    }

    function _fund(address from, uint256 amount) internal {
        usdc.mint(from, amount);
        vm.prank(from);
        usdc.approve(address(vault), amount);
    }

    function _repay(address from, uint256 amount) internal {
        _fund(from, amount);
        vm.prank(from);
        vault.repay(amount);
    }

    function _nextDay() internal {
        vm.warp(block.timestamp + 1 days);
    }

    // ---------------------------------------------------------------- draw

    function test_draw_movesUsdcToVenue_andKeepsSharePrice() public {
        uint256 priceBefore = pool.convertToAssets(1e12);
        vm.expectEmit(address(pool));
        emit HedgeFunded(venueA, 10_000 * USDC, 10_000 * USDC);
        vm.expectEmit(address(vault));
        emit Drawn(venueA, 10_000 * USDC, 10_000 * USDC, 10_000 * USDC);
        _draw(10_000 * USDC);

        assertEq(usdc.balanceOf(venueA), 10_000 * USDC);
        assertEq(usdc.balanceOf(address(pool)), POOL - 10_000 * USDC);
        assertEq(pool.hedgeOutstanding(), 10_000 * USDC);
        assertEq(vault.outstanding(), 10_000 * USDC);
        // Money at a venue still counts as pool assets: LP share price does not move.
        assertEq(pool.totalAssets(), POOL);
        assertEq(pool.convertToAssets(1e12), priceBefore);
        assertEq(pool.liquidFreeAssets(), POOL - 10_000 * USDC);
    }

    function test_draw_onlyHedger() public {
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.HEDGER
            )
        );
        vault.draw(venueA, 1);
    }

    function test_draw_onlyToAllowlistedVenue_andNonZero() public {
        vm.startPrank(hedger);
        vm.expectRevert(abi.encodeWithSelector(HedgeVault.VenueNotAllowed.selector, stranger));
        vault.draw(stranger, 1);
        vm.expectRevert(HedgeVault.ZeroAmount.selector);
        vault.draw(venueA, 0);
        vm.stopPrank();

        vm.prank(admin);
        vault.setVenue(venueA, false);
        vm.prank(hedger);
        vm.expectRevert(abi.encodeWithSelector(HedgeVault.VenueNotAllowed.selector, venueA));
        vault.draw(venueA, 1);
    }

    function test_draw_dailyCap_countsGrossDrawsAndResetsAtUtcMidnight() public {
        _draw(DAY_CAP);
        vm.prank(hedger);
        vm.expectRevert(abi.encodeWithSelector(HedgeVault.DailyCapExceeded.selector, 1, 0));
        vault.draw(venueA, 1);

        // Repaying does not free room in the same day: the cap is on gross draws.
        _repay(address(this), DAY_CAP);
        assertEq(vault.drawableNow(), 0);
        vm.prank(hedger);
        vm.expectRevert(abi.encodeWithSelector(HedgeVault.DailyCapExceeded.selector, 1, 0));
        vault.draw(venueA, 1);

        // The day is the UTC day: room returns at midnight, not 24 hours after the draw.
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        assertEq(vault.drawnOn(block.timestamp / 1 days), 0);
        _draw(DAY_CAP);
        assertEq(vault.drawnOn(block.timestamp / 1 days), DAY_CAP);
    }

    function test_draw_totalCap() public {
        for (uint256 i; i < 4; ++i) {
            _draw(DAY_CAP);
            _nextDay();
        }
        assertEq(pool.hedgeOutstanding(), TOTAL_CAP);
        assertEq(vault.drawableNow(), 0);
        vm.prank(hedger);
        vm.expectRevert(abi.encodeWithSelector(HedgeVault.OutstandingCapExceeded.selector, 1, 0));
        vault.draw(venueA, 1);

        // Returning margin makes room again.
        _repay(address(this), 30_000 * USDC);
        assertEq(vault.drawableNow(), 30_000 * USDC);
        _draw(30_000 * USDC);
    }

    function test_draw_neverTouchesReservedCapital() public {
        vm.prank(admin);
        vault.setCaps(5000, 2000);
        _draw(200_000 * USDC);
        _nextDay();
        _draw(200_000 * USDC);
        _nextDay();
        // Reserve almost all of the USDC still in the pool.
        vm.prank(admin);
        pool.grantRole(Roles.OPERATOR, address(this));
        pool.reserve(999, 590_000 * USDC);
        assertEq(pool.liquidFreeAssets(), 10_000 * USDC);
        assertEq(vault.drawableNow(), 10_000 * USDC);

        vm.prank(hedger);
        vm.expectRevert(
            abi.encodeWithSelector(
                CertaPool.InsufficientLiquidity.selector, 10_001 * USDC, 10_000 * USDC
            )
        );
        vault.draw(venueA, 10_001 * USDC);
        _draw(10_000 * USDC);
        assertEq(pool.liquidFreeAssets(), 0);
    }

    function test_liquidFreeAssets_zeroWhenReservesExceedBalance() public {
        vm.prank(admin);
        vault.setCaps(5000, 2000);
        _draw(200_000 * USDC);
        vm.prank(admin);
        pool.grantRole(Roles.OPERATOR, address(this));
        // Reserves are checked against total assets, so they can exceed the USDC on hand.
        pool.reserve(1, 900_000 * USDC);
        assertEq(pool.liquidFreeAssets(), 0);
        assertEq(vault.drawableNow(), 0);
    }

    // ---------------------------------------------------------------- pauses

    function test_pauseDraws_byPauserOrRisk_unpauseOnlyAdmin_repayStillWorks() public {
        vm.prank(stranger);
        vm.expectRevert(HedgeVault.NotPauser.selector);
        vault.pauseDraws();

        vm.prank(pauser);
        vault.pauseDraws();
        assertTrue(vault.drawsPaused());
        assertEq(vault.drawableNow(), 0);
        vm.prank(hedger);
        vm.expectRevert(HedgeVault.DrawsPaused.selector);
        vault.draw(venueA, 1);
        // Margin can always come home.
        _repay(address(this), 1);

        vm.prank(riskOfficer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, riskOfficer, bytes32(0)
            )
        );
        vault.unpauseDraws();
        vm.prank(admin);
        vault.unpauseDraws();
        assertFalse(vault.drawsPaused());

        vm.prank(riskOfficer);
        vault.pauseDraws();
        assertTrue(vault.drawsPaused());
    }

    /// @dev The risk monitor pauses new locks on a margin breach; that pause must not stop
    ///      the top-up that fixes the breach.
    function test_newLockPause_doesNotStopMarginDraws() public {
        vm.prank(riskOfficer);
        risk.pause();
        assertTrue(risk.paused());
        _draw(1_000 * USDC);
        assertEq(pool.hedgeOutstanding(), 1_000 * USDC);
    }

    // ---------------------------------------------------------------- repay and loss

    function test_repay_principalThenProfit_anyoneMayRepay() public {
        _draw(40_000 * USDC);
        uint256 priceBefore = pool.convertToAssets(1e12);

        _fund(stranger, 25_000 * USDC);
        vm.expectEmit(address(vault));
        emit Repaid(stranger, 25_000 * USDC, 25_000 * USDC, 0);
        vm.prank(stranger);
        vault.repay(25_000 * USDC);
        assertEq(pool.hedgeOutstanding(), 15_000 * USDC);
        assertEq(pool.totalAssets(), POOL);
        assertEq(pool.convertToAssets(1e12), priceBefore);

        // 20k back on 15k outstanding: 5k is hedge profit and raises the share price.
        _fund(address(this), 20_000 * USDC);
        vm.expectEmit(address(vault));
        emit Repaid(address(this), 20_000 * USDC, 15_000 * USDC, 5_000 * USDC);
        vault.repay(20_000 * USDC);
        assertEq(pool.hedgeOutstanding(), 0);
        assertEq(pool.totalAssets(), POOL + 5_000 * USDC);
        assertGt(pool.convertToAssets(1e12), priceBefore);
        assertEq(usdc.balanceOf(address(vault)), 0);

        vm.expectRevert(HedgeVault.ZeroAmount.selector);
        vault.repay(0);
    }

    function test_recordLoss_onlyAdmin_lowersSharePrice() public {
        _draw(40_000 * USDC);
        vm.prank(hedger);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, hedger, bytes32(0)
            )
        );
        vault.recordLoss(1, "venue-x-liquidation");

        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(
                CertaPool.LossExceedsOutstanding.selector, 40_001 * USDC, 40_000 * USDC
            )
        );
        vault.recordLoss(40_001 * USDC, "too-much");
        vm.prank(admin);
        vm.expectRevert(HedgeVault.ZeroAmount.selector);
        vault.recordLoss(0, "zero");

        uint256 priceBefore = pool.convertToAssets(1e12);
        vm.expectEmit(address(vault));
        emit LossRecorded(10_000 * USDC, "venue-x-liquidation", 30_000 * USDC);
        vm.prank(admin);
        vault.recordLoss(10_000 * USDC, "venue-x-liquidation");
        assertEq(pool.hedgeOutstanding(), 30_000 * USDC);
        assertEq(pool.totalAssets(), POOL - 10_000 * USDC);
        assertLt(pool.convertToAssets(1e12), priceBefore);
    }

    /// @dev LPs cannot claim USDC that is out at a venue.
    function test_claims_limitedToUsdcInThePool() public {
        vm.prank(admin);
        vault.setCaps(2000, 2000);
        _draw(200_000 * USDC);
        uint256 shares = pool.balanceOf(lp);
        vm.prank(lp);
        uint256 rid = pool.requestRedeem(shares, lp);
        vm.warp(block.timestamp + NOTICE);
        vm.prank(lp);
        vm.expectRevert(
            abi.encodeWithSelector(CertaPool.InsufficientFreeAssets.selector, POOL, 800_000 * USDC)
        );
        pool.claim(rid, shares);
        // Part of it can leave.
        vm.prank(lp);
        pool.claim(rid, shares / 2);
    }

    // ---------------------------------------------------------------- admin and wiring

    function test_admin_setVenueAndCaps() public {
        vm.startPrank(admin);
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        vault.setVenue(address(0), true);
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        vault.setCaps(5001, 500); // total cap above the 50% hard limit
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        vault.setCaps(2000, 2001); // daily above total
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        vault.setCaps(2000, 0);
        vault.setCaps(3000, 1000);
        vm.stopPrank();
        assertEq(vault.maxOutstandingBps(), 3000);
        assertEq(vault.dailyDrawBps(), 1000);

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, bytes32(0)
            )
        );
        vault.setVenue(stranger, true);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, bytes32(0)
            )
        );
        vault.setCaps(1, 1);
    }

    function test_constructor_validation() public {
        IHedgePool p = IHedgePool(address(pool));
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        new HedgeVault(admin, IERC20(address(0)), p, 2000, 500);
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        new HedgeVault(admin, IERC20(address(usdc)), IHedgePool(address(0)), 2000, 500);
        vm.expectRevert(HedgeVault.InvalidConfig.selector);
        new HedgeVault(admin, IERC20(address(eurc)), p, 2000, 500); // not the pool's asset
    }

    function test_pool_hedgeHooksOnlyForTheVault() public {
        vm.startPrank(stranger);
        vm.expectRevert(CertaPool.NotHedgeVault.selector);
        pool.sendToHedge(stranger, 1);
        vm.expectRevert(CertaPool.NotHedgeVault.selector);
        pool.hedgeReturned(1);
        vm.expectRevert(CertaPool.NotHedgeVault.selector);
        pool.writeOffHedge(1);
        vm.stopPrank();
    }

    function test_pool_setHedgeVault_onlyAdmin_andOnlyWhenNothingOutstanding() public {
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, bytes32(0)
            )
        );
        pool.setHedgeVault(stranger);

        _draw(1_000 * USDC);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(CertaPool.HedgeOutstanding.selector, 1_000 * USDC));
        pool.setHedgeVault(stranger);

        _repay(address(this), 1_000 * USDC);
        vm.prank(admin);
        pool.setHedgeVault(address(0)); // switch the vault off
        assertEq(pool.hedgeVault(), address(0));
        vm.prank(hedger);
        vm.expectRevert(CertaPool.NotHedgeVault.selector);
        vault.draw(venueA, 1);
    }

    /// @dev A lock still works end to end while margin is out, and its settlement is not
    ///      affected by the vault.
    function test_locksSettleWhileMarginIsOut() public {
        _draw(DAY_CAP);
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(pool.reserveOf(id), 0);
        assertEq(pool.hedgeOutstanding(), DAY_CAP);
    }

    // ---------------------------------------------------------------- fuzz

    /// @dev Any mix of draws, repays and losses keeps total assets = USDC held + outstanding,
    ///      keeps every USDC accounted for, and never breaks a cap at draw time.
    function testFuzz_accountingHolds(uint256 seed) public {
        vm.prank(admin);
        vault.setCaps(5000, 2000);
        uint256 minted = POOL;
        for (uint256 i; i < 24; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            uint256 op = seed % 4;
            uint256 amt = (seed >> 8) % (300_000 * USDC) + 1;
            if (op == 0) {
                uint256 room = vault.drawableNow();
                if (room == 0) continue;
                amt = amt % room + 1;
                _draw(amt);
                assertLe(pool.hedgeOutstanding() * 10_000, pool.totalAssets() * 5000);
            } else if (op == 1) {
                _repay(address(this), amt);
                minted += amt;
            } else if (op == 2) {
                uint256 out = pool.hedgeOutstanding();
                if (out == 0) continue;
                amt = amt % out + 1;
                vm.prank(admin);
                vault.recordLoss(amt, "fuzz");
                // The lost USDC is gone from the system: take it from the venue.
                vm.prank(venueA);
                assertTrue(usdc.transfer(address(0xdead), amt));
            } else {
                _nextDay();
            }
            assertEq(pool.totalAssets(), usdc.balanceOf(address(pool)) + pool.hedgeOutstanding());
            assertEq(
                usdc.balanceOf(address(pool)) + usdc.balanceOf(venueA)
                    + usdc.balanceOf(address(0xdead)),
                minted
            );
        }
    }
}

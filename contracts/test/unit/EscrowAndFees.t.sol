// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {IPullPayerClaim} from "../../src/CertaPool.sol";
import {CollateralEscrow} from "../../src/CollateralEscrow.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {Side} from "../../src/libraries/Types.sol";

contract EscrowAndFeesTest is Base {
    function test_escrow_guards() public {
        vm.prank(stranger);
        vm.expectRevert();
        escrow.recordDeposit(1, 1);

        vm.startPrank(address(lm));
        vm.expectPartialRevert(CollateralEscrow.DepositNotFunded.selector);
        escrow.recordDeposit(1, 1);
        vm.stopPrank();

        usdc.mint(address(escrow), 10);
        vm.startPrank(address(lm));
        escrow.recordDeposit(1, 10);
        vm.expectRevert(abi.encodeWithSelector(CollateralEscrow.DepositExists.selector, 1));
        escrow.recordDeposit(1, 10);
        vm.expectRevert(abi.encodeWithSelector(CollateralEscrow.ExceedsDeposit.selector, 11, 10));
        escrow.release(1, alice, 11);
        vm.stopPrank();
    }

    function test_escrow_blockedCustomerRefundBecomesClaimable() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id).maturity);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(escrow.totalHeld(), 0);

        _setMarket(RATE); // feeds are refreshed after the time jump
        uint256 id2 = _create(_quote(alice, Side.BUY_BASE, 10_000 * USDC, 30 days));
        vm.warp(_lock(id2).maturity);
        usdc.setBlocked(alice, true);
        // she delivers EURC (not blocked) but cannot receive USDC: both payout and refund defer
        vm.prank(keeper);
        settlement.settle(id2);
        assertEq(settlement.claimable(address(usdc), alice), 10_000 * USDC);
        assertEq(escrow.claimable(address(usdc), alice), 500 * USDC);
        assertEq(escrow.totalClaimable(address(usdc)), 500 * USDC);
    }

    function test_feeRouter_config() public {
        vm.startPrank(admin);
        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        feeRouter.setPartner(bytes32(0), alice, 100, true);
        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        feeRouter.setPartner("p", alice, 10_001, true);
        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        feeRouter.setPartner("p", address(0), 100, true);
        feeRouter.setPartner("p", address(0), 100, false);
        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        feeRouter.setTreasury(address(0));
        feeRouter.setTreasury(bob);
        assertEq(feeRouter.treasury(), bob);
        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        feeRouter.setPoolShare(10_001);
        feeRouter.setPoolShare(10_000);
        vm.stopPrank();

        vm.expectRevert(FeeRouter.InvalidConfig.selector);
        new FeeRouter(IERC20(address(usdc)), address(0), treasury, admin, 5000);
    }

    function test_feeRouter_distributeGuards() public {
        vm.prank(stranger);
        vm.expectRevert();
        feeRouter.distribute(1, 1, bytes32(0), 0);

        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.FeeNotFunded.selector, 1, 0));
        feeRouter.distribute(1, 1, bytes32(0), 0);
    }

    function test_feeRouter_inactivePartnerGetsNothing() public {
        vm.prank(admin);
        feeRouter.setPartner("gone", bob, 5000, false);
        usdc.mint(address(feeRouter), 100);
        vm.prank(address(lm));
        feeRouter.distribute(1, 100, "gone", 0);
        assertEq(usdc.balanceOf(treasury), 50);
    }

    function test_feeRouter_blockedTreasuryDefersPayment() public {
        usdc.setBlocked(treasury, true);
        usdc.mint(address(feeRouter), 100);
        vm.prank(address(lm));
        feeRouter.distribute(1, 100, bytes32(0), 0);
        assertEq(feeRouter.claimable(address(usdc), treasury), 50);
        // the deferred amount is not spendable as a new fee
        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.FeeNotFunded.selector, 1, 0));
        feeRouter.distribute(2, 1, bytes32(0), 0);
    }

    // ---------------------------------------------------------------- v1.2 review fix 4

    /// @dev If USDC ever blocked the pool, its fee share is owed instead of sent, so new
    ///      locks keep working; the pool collects it later.
    function test_feeRouter_blockedPool_defersFeeShare_lockStillCreated() public {
        usdc.setBlocked(address(pool), true);
        // createLock sends no USDC to the pool itself (its reserve is bookkeeping); only the
        // fee share goes there.
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        assertEq(_lock(id).usdcNotional, 10_000 * USDC);
        // Fee 30 bps = 30 USDC; pool share 50% = 15 USDC, owed to the pool.
        assertEq(feeRouter.claimable(address(usdc), address(pool)), 15 * USDC);

        usdc.setBlocked(address(pool), false);
        uint256 before = pool.totalAssets();
        pool.collectDeferred(IPullPayerClaim(address(feeRouter)));
        assertEq(pool.totalAssets() - before, 15 * USDC);
    }
}

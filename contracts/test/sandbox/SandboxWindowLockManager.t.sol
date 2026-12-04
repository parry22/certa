// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {WindowBase} from "../window/WindowBase.t.sol";
import {WindowLockManager, ILockManagerConfig} from "../../src/WindowLockManager.sol";
import {SandboxWindowLockManager} from "../../src/sandbox/SandboxWindowLockManager.sol";
import {Lock, LockStatus, Side} from "../../src/libraries/Types.sol";
import {Window, WindowQuote} from "../../src/libraries/WindowTypes.sol";

/// @notice Sandbox time travel for window locks: the demo moves a lock to its window start,
///         mid-window and maturity in minutes, drawing down at each.
contract SandboxWindowLockManagerTest is WindowBase {
    address internal timeTraveller = makeAddr("timeTraveller");
    SandboxWindowLockManager internal sandbox;

    function setUp() public override {
        super.setUp();
        sandbox = SandboxWindowLockManager(address(wlm));
        bytes32 role = sandbox.TIME_TRAVEL();
        vm.prank(admin);
        sandbox.grantRole(role, timeTraveller);
    }

    function _newWindowLockManager() internal override returns (WindowLockManager) {
        return new SandboxWindowLockManager(admin, ILockManagerConfig(address(lm)));
    }

    /// The new maturity that puts `point` (a time in the lock's schedule) at now.
    function _travel(uint256 id, uint64 point) internal {
        uint64 maturity = _wlock(id).maturity;
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, maturity - (point - uint64(block.timestamp)));
    }

    function test_earlyMidExpiry_inMinutes() public {
        // A 60-day lock whose window opens in 30 days.
        WindowQuote memory q = _wquote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days, 60 days);
        uint256 id = _wcreate(q);
        uint256 eurc0 = eurc.balanceOf(alice);
        Window memory w = _window(id);

        // To the window start: the window opens now, the window keeps its 30 days.
        vm.expectEmit(address(sandbox));
        emit SandboxWindowLockManager.WindowAdvanced(id, w.windowStart, uint64(block.timestamp));
        _travel(id, w.windowStart);
        assertEq(_window(id).windowStart, block.timestamp);
        assertEq(_wlock(id).maturity, block.timestamp + 30 days);
        _draw(alice, id, 2_000 * USDC);

        // Mid-window.
        vm.warp(block.timestamp + 60);
        w = _window(id);
        uint64 mid = w.windowStart + (_wlock(id).maturity - w.windowStart) / 2;
        _travel(id, mid);
        assertEq(_wlock(id).maturity - block.timestamp, 15 days);
        _draw(alice, id, 3_000 * USDC);

        // To maturity: the remainder settles.
        vm.warp(block.timestamp + 60);
        _travel(id, _wlock(id).maturity);
        vm.prank(alice);
        ws.settle(id);
        assertEq(eurc.balanceOf(alice) - eurc0, 9_180 * USDC);
        assertEq(uint8(_wlock(id).status), uint8(LockStatus.Settled));
        assertEq(pool.reservedAssets(), 0);
    }

    function test_advancePastGrace_defaultsTheRemainder() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, 10_000 * USDC, 0, 30 days));
        _draw(alice, id, 6_000 * USDC);
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, uint64(block.timestamp) - GRACE);
        assertEq(ws.defaultableAt(id), block.timestamp);
        uint256 poolBefore = pool.totalAssets();
        vm.prank(keeper);
        ws.settleDefault(id);
        assertEq(pool.totalAssets() - poolBefore, 200 * USDC);
    }

    function test_windowStartNeverBelowZero() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, 10_000 * USDC, 0, 30 days));
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, 1);
        assertEq(_window(id).windowStart, 0);
        assertEq(_wlock(id).maturity, 1);
    }

    function test_onlyTimeTravel_onlyEarlier_onlyActive() public {
        uint256 id = _wcreate(_wquote(alice, Side.SELL_BASE, 10_000 * USDC, 0, 30 days));
        uint64 maturity = _wlock(id).maturity;
        bytes32 role = sandbox.TIME_TRAVEL();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role
            )
        );
        sandbox.advanceMaturity(id, maturity - 1);

        vm.prank(timeTraveller);
        vm.expectRevert(
            abi.encodeWithSelector(SandboxWindowLockManager.NotEarlier.selector, maturity, maturity)
        );
        sandbox.advanceMaturity(id, maturity);

        _draw(alice, id, 10_000 * USDC);
        vm.prank(timeTraveller);
        vm.expectRevert(abi.encodeWithSelector(WindowLockManager.LockNotActive.selector, id));
        sandbox.advanceMaturity(id, maturity - 1);
    }

    function test_refusesAnyOtherChain() public {
        vm.chainId(5042);
        vm.expectRevert(abi.encodeWithSelector(SandboxWindowLockManager.SandboxOnly.selector, 5042));
        new SandboxWindowLockManager(admin, ILockManagerConfig(address(lm)));
        vm.chainId(5_042_002);
        new SandboxWindowLockManager(admin, ILockManagerConfig(address(lm)));
    }
}

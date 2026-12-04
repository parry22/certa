// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Base} from "../Base.t.sol";
import {LockManager} from "../../src/LockManager.sol";
import {Settlement} from "../../src/Settlement.sol";
import {SandboxLockManager} from "../../src/sandbox/SandboxLockManager.sol";
import {ICertaPool} from "../../src/interfaces/ICertaPool.sol";
import {ICollateralEscrow} from "../../src/interfaces/ICollateralEscrow.sol";
import {IFeeRouter} from "../../src/interfaces/IFeeRouter.sol";
import {IOracleAdapter} from "../../src/interfaces/IOracleAdapter.sol";
import {IRiskManager} from "../../src/interfaces/IRiskManager.sol";
import {CancelQuote, Lock, LockStatus, Side} from "../../src/libraries/Types.sol";

contract SandboxLockManagerTest is Base {
    address internal timeTraveller = makeAddr("timeTraveller");
    SandboxLockManager internal sandbox;

    function setUp() public override {
        super.setUp();
        sandbox = SandboxLockManager(address(lm));
        bytes32 role = sandbox.TIME_TRAVEL();
        vm.prank(admin);
        sandbox.grantRole(role, timeTraveller);
    }

    function _newLockManager(LockManager.Params memory params)
        internal
        override
        returns (LockManager)
    {
        return new SandboxLockManager(
            admin,
            IERC20(address(usdc)),
            ICollateralEscrow(address(escrow)),
            ICertaPool(address(pool)),
            IRiskManager(address(risk)),
            IOracleAdapter(address(oracle)),
            IFeeRouter(address(feeRouter)),
            params
        );
    }

    function _deploySandboxOn(uint256 chainId) internal {
        vm.chainId(chainId);
        _newLockManager(defaultParams());
    }

    function test_advanceToNow_thenSettlePaysTheLockedAmount() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        uint64 old = _lock(id).maturity;

        vm.expectEmit(address(sandbox));
        emit SandboxLockManager.MaturityAdvanced(id, old, uint64(block.timestamp));
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, uint64(block.timestamp));
        assertEq(_lock(id).maturity, block.timestamp);

        uint256 eurcBefore = eurc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(eurc.balanceOf(alice) - eurcBefore, 918 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }

    function test_advancePastGrace_thenDefaultSeizesTheDeposit() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, uint64(block.timestamp) - GRACE);
        assertEq(settlement.defaultableAt(id), block.timestamp);

        uint256 poolBefore = pool.totalAssets();
        vm.prank(keeper);
        settlement.settleDefault(id);
        assertEq(pool.totalAssets() - poolBefore, 500 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Defaulted));
    }

    function test_advanceMaturity_onlyMovesEarlier() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        uint64 m = _lock(id).maturity;
        vm.startPrank(timeTraveller);
        vm.expectRevert(abi.encodeWithSelector(SandboxLockManager.NotEarlier.selector, m, m));
        sandbox.advanceMaturity(id, m);
        vm.expectRevert(abi.encodeWithSelector(SandboxLockManager.NotEarlier.selector, m, m + 1));
        sandbox.advanceMaturity(id, m + 1);
        vm.stopPrank();
    }

    function test_advanceMaturity_onlyTimeTravelRole() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        bytes32 role = sandbox.TIME_TRAVEL();
        for (uint256 i; i < 3; ++i) {
            address who = i == 0 ? alice : i == 1 ? admin : keeper;
            vm.prank(who);
            vm.expectRevert(
                abi.encodeWithSelector(
                    IAccessControl.AccessControlUnauthorizedAccount.selector, who, role
                )
            );
            sandbox.advanceMaturity(id, uint64(block.timestamp));
        }
    }

    function test_advanceMaturity_onlyActiveLocks() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, uint64(block.timestamp));
        vm.prank(alice);
        settlement.settle(id);

        vm.prank(timeTraveller);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockNotActive.selector, id));
        sandbox.advanceMaturity(id, uint64(block.timestamp) - 1);
        vm.prank(timeTraveller);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockNotActive.selector, 999));
        sandbox.advanceMaturity(999, 1);
    }

    function test_cancelAfterAdvance_refusedAsMatured() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.prank(timeTraveller);
        sandbox.advanceMaturity(id, uint64(block.timestamp));
        CancelQuote memory c =
            CancelQuote({lockId: id, cost: 0, expiry: uint64(block.timestamp) + 30, nonce: 1});
        bytes memory sig = _signCancel(c);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockMatured.selector, id));
        lm.cancelLock(id, c, sig);
    }

    function test_constructor_refusesEveryChainButTestnetsAndLocal() public {
        _deploySandboxOn(5_042_002);
        _deploySandboxOn(84_532);
        _deploySandboxOn(31_337);
        uint256[3] memory refused = [uint256(5042), 1, 8453];
        for (uint256 i; i < refused.length; ++i) {
            vm.chainId(refused[i]);
            vm.expectRevert(
                abi.encodeWithSelector(SandboxLockManager.SandboxOnly.selector, refused[i])
            );
            this.deployHere();
        }
    }

    /// @dev External so expectRevert can catch the constructor's revert.
    function deployHere() external returns (LockManager) {
        return _newLockManager(defaultParams());
    }
}

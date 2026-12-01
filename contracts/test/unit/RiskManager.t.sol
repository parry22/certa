// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {ICertaPool} from "../../src/interfaces/ICertaPool.sol";
import {Side} from "../../src/libraries/Types.sol";

contract RiskManagerTest is Base {
    function test_limits_perCustomerAndNetAndUtilisation() public {
        // per customer: 250k
        for (uint256 i; i < 5; ++i) {
            _create(_quote(alice, Side.SELL_BASE, 50_000 * USDC, 30 days));
        }
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskManager.LimitExceeded.selector,
                bytes32("PER_CUSTOMER"),
                251_000 * USDC,
                250_000 * USDC
            )
        );
        risk.checkNewLock(alice, PAIR, Side.SELL_BASE, 1_000 * USDC, 0);

        // net per pair: tighten to 260k, bob adds 50k on the same side
        RiskManager.Limits memory l = defaultLimits();
        l.maxNetPerPair = 260_000 * USDC;
        vm.prank(admin);
        risk.setLimits(l);
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskManager.LimitExceeded.selector,
                bytes32("NET_PER_PAIR"),
                300_000 * USDC,
                260_000 * USDC
            )
        );
        risk.checkNewLock(bob, PAIR, Side.SELL_BASE, 50_000 * USDC, 0);
        // the opposite side reduces net exposure, so it passes
        risk.checkNewLock(bob, PAIR, Side.BUY_BASE, 50_000 * USDC, 0);

        // utilisation: 25k reserved of ~1.000375M; 60% cap
        vm.expectPartialRevert(RiskManager.LimitExceeded.selector);
        risk.checkNewLock(bob, PAIR, Side.BUY_BASE, 1, 600_000 * USDC);
    }

    function test_utilisation_emptyPoolRejectsAnyReserve() public {
        RiskManager r =
            new RiskManager(admin, ICertaPool(address(new EmptyPool())), defaultLimits());
        vm.expectRevert(
            abi.encodeWithSelector(
                RiskManager.LimitExceeded.selector,
                bytes32("POOL_UTILISATION"),
                type(uint256).max,
                6000
            )
        );
        r.checkNewLock(alice, PAIR, Side.SELL_BASE, 1, 1);
    }

    function test_pause_permissions() public {
        vm.prank(stranger);
        vm.expectRevert(RiskManager.Unauthorized.selector);
        risk.pause();

        vm.prank(riskOfficer);
        risk.pause();
        assertTrue(risk.paused());
        vm.expectRevert(RiskManager.NewLocksPaused.selector);
        risk.checkNewLock(alice, PAIR, Side.SELL_BASE, 1, 0);

        vm.prank(pauser);
        vm.expectRevert(); // pausers cannot unpause
        risk.unpause();
        vm.prank(admin);
        risk.unpause();
        assertFalse(risk.paused());

        vm.prank(pauser);
        risk.pausePair(PAIR);
        vm.expectRevert(abi.encodeWithSelector(RiskManager.PairIsPaused.selector, PAIR));
        risk.checkNewLock(alice, PAIR, Side.SELL_BASE, 1, 0);
        vm.prank(admin);
        risk.unpausePair(PAIR);
        risk.checkNewLock(alice, PAIR, Side.SELL_BASE, 1, 0);
    }

    function test_setLimits_validation() public {
        RiskManager.Limits memory l = defaultLimits();
        vm.startPrank(admin);
        l.maxPerLock = 0;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l = defaultLimits();
        l.maxPerCustomer = l.maxPerLock - 1;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l = defaultLimits();
        l.maxNetPerPair = 0;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l = defaultLimits();
        l.maxUtilisationBps = 0;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l.maxUtilisationBps = 10_001;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l = defaultLimits();
        l.maxPerCustomer = uint256(type(uint128).max) + 1;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        l = defaultLimits();
        l.maxNetPerPair = uint256(type(uint128).max) + 1;
        vm.expectRevert(RiskManager.InvalidLimits.selector);
        risk.setLimits(l);
        vm.stopPrank();

        vm.prank(riskOfficer); // RISK can pause but not change limits
        vm.expectRevert();
        risk.setLimits(defaultLimits());
    }

    function test_register_and_release_onlyOperator() public {
        vm.prank(stranger);
        vm.expectRevert();
        risk.registerLock(alice, PAIR, Side.SELL_BASE, 1, 0);
        vm.prank(stranger);
        vm.expectRevert();
        risk.releaseLock(alice, PAIR, Side.SELL_BASE, 1);
    }
}

contract EmptyPool is ICertaPool {
    function reserve(uint256, uint256) external {}
    function releaseReserve(uint256) external {}

    function reservedAssets() external pure returns (uint256) {
        return 0;
    }

    function totalAssets() external pure returns (uint256) {
        return 0;
    }
}

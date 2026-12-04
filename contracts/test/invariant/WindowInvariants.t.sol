// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {WindowBase} from "../window/WindowBase.t.sol";
import {LockManager} from "../../src/LockManager.sol";
import {Lock, LockStatus, Side} from "../../src/libraries/Types.sol";
import {Window} from "../../src/libraries/WindowTypes.sol";
import {WindowHandler} from "./WindowHandler.sol";

/// @notice The repo's invariants (Invariants.t.sol) with window locks beside regular ones:
///         escrow, pool reserves and exposure always equal what the active locks still owe,
///         every partial drawdown pays the locked rate exactly, a window lock settled in full
///         adds up to its quote, and pausing never blocks a drawdown or a settlement.
contract WindowInvariantsTest is StdInvariant, WindowBase {
    WindowHandler internal handler;

    function setUp() public override {
        super.setUp();
        address[] memory customers = new address[](2);
        customers[0] = alice;
        customers[1] = bob;
        for (uint256 i; i < 2; ++i) {
            usdc.mint(customers[i], 50_000_000 * USDC);
            eurc.mint(customers[i], 50_000_000 * USDC);
        }
        eurc.mint(address(this), 20_000_000 * USDC);
        usdc.mint(address(this), 20_000_000 * USDC);
        settlement.fundFloat(IERC20(address(eurc)), 4_000_000 * USDC);
        ws.fundFloat(IERC20(address(eurc)), 6_000_000 * USDC);
        ws.fundFloat(IERC20(address(usdc)), 6_000_000 * USDC);
        // Room for many locks at once.
        vm.startPrank(admin);
        risk.setLimits(defaultLimits());
        LockManager.Params memory p = defaultParams();
        p.minTenor = 1 hours;
        lm.setParams(p);
        vm.stopPrank();

        handler = new WindowHandler(
            WindowHandler.Wiring({
                lm: lm,
                settlement: settlement,
                wlm: wlm,
                ws: ws,
                risk: risk,
                feedA: feedA,
                feedB: feedB,
                usdc: usdc,
                eurc: eurc,
                pricerKey: pricerKey,
                keeper: keeper,
                pauser: pauser,
                admin: admin
            }),
            customers
        );
        targetContract(address(handler));
        targetSender(makeAddr("window-invariant-caller"));
    }

    /// Escrow and pool hold exactly what the active locks (both kinds) still owe.
    function invariant_escrowAndReservesMatchTheRemainders() public view {
        uint256 deposits;
        uint256 reserves;
        uint256 n = handler.activeCount();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.activeIds(i);
            Lock memory l = handler.lockOf(id);
            assertEq(uint8(l.status), uint8(LockStatus.Active));
            deposits += l.deposit;
            reserves += l.reserve;
            assertEq(escrow.depositOf(id), l.deposit, "escrow per lock");
            assertEq(pool.reserveOf(id), l.reserve, "reserve per lock");
        }
        assertEq(escrow.totalHeld(), deposits, "escrow bookkeeping");
        assertGe(
            usdc.balanceOf(address(escrow)),
            deposits + escrow.totalClaimable(address(usdc)),
            "escrow solvent"
        );
        assertEq(pool.reservedAssets(), reserves, "reserve bookkeeping");
        assertLe(pool.reservedAssets(), pool.totalAssets(), "reserves backed by pool");
    }

    /// RiskManager's exposure equals the open remainders of every active lock.
    function invariant_exposureMatchesTheRemainders() public view {
        int256 net;
        uint256 n = handler.activeCount();
        for (uint256 i; i < n; ++i) {
            Lock memory l = handler.lockOf(handler.activeIds(i));
            net += l.side == Side.SELL_BASE ? int256(l.usdcNotional) : -int256(l.usdcNotional);
        }
        assertEq(risk.netExposure(PAIR), net);
    }

    /// For an open window lock: drawn + remaining = notional at creation, and the deposit and
    /// reserve never exceed their share of the remainder (rounded up for the reserve).
    function invariant_windowLocksConserve() public view {
        uint256 n = handler.activeCount();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.activeIds(i);
            if (!handler.isWindow(id)) continue;
            Lock memory l = wlm.getLock(id);
            Window memory w = wlm.getWindow(id);
            assertEq(w.drawnUsdc + l.usdcNotional, w.usdcNotional, "drawn + remaining");
            assertLe(l.deposit, w.deposit);
            assertLe(l.reserve, w.reserve);
            assertGt(l.reserve, 0);
            assertGt(l.usdcNotional, 0);
        }
    }

    function invariant_drawdownsPayTheLockedRateExactly() public view {
        assertEq(handler.ghostRateMismatches(), 0);
    }

    function invariant_settledWindowLocksAddUpToTheQuote() public view {
        assertEq(handler.ghostConservationBreaks(), 0);
    }

    function invariant_pauseNeverBlocksDrawdownsOrSettlement() public view {
        assertEq(handler.ghostBlockedWhilePaused(), 0);
    }

    function invariant_callSummary() public view {
        console2.log("window locks", handler.ghostWindowLocks());
        console2.log("regular locks", handler.ghostRegularLocks());
        console2.log("drawdowns", handler.ghostDrawdowns());
        console2.log("full draws", handler.ghostFullDraws());
        console2.log("drawdowns while paused", handler.ghostPausedDrawdowns());
        console2.log("window settled at maturity", handler.ghostWindowSettled());
        console2.log("window cancelled", handler.ghostWindowCancelled());
        console2.log("window defaulted", handler.ghostWindowDefaulted());
    }
}

// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {LockManager} from "../../src/LockManager.sol";
import {Lock, Side} from "../../src/libraries/Types.sol";
import {Handler} from "./Handler.sol";

/// @notice The brief's three invariants, plus bookkeeping that keeps them meaningful.
contract InvariantsTest is StdInvariant, Base {
    Handler internal handler;

    function setUp() public override {
        super.setUp();
        address[] memory customers = new address[](3);
        customers[0] = alice;
        customers[1] = bob;
        customers[2] = makeAddr("carol");
        _mintAndApprove(customers[2], address(lm), 1_000_000 * USDC, 0);
        _mintAndApprove(customers[2], address(settlement), 1_000_000 * USDC, 1_000_000 * USDC);
        address[] memory k = new address[](1);
        k[0] = customers[2];
        vm.prank(compliance);
        lm.setKyb(k, true);
        // give every customer plenty of both tokens for deliveries
        for (uint256 i; i < 3; ++i) {
            usdc.mint(customers[i], 10_000_000 * USDC);
            eurc.mint(customers[i], 10_000_000 * USDC);
        }
        settlement.fundFloat(IERC20(address(eurc)), 4_000_000 * USDC);
        settlement.fundFloat(IERC20(address(usdc)), 4_000_000 * USDC);

        handler = new Handler(
            Handler.Wiring(
                lm, settlement, risk, pool, feedA, feedB, pricerKey, keeper, pauser, admin
            ),
            customers
        );
        handler.setExtra(usdc, eurc, treasury, lp);
        // v1.1: intraday and weekend locks (1-hour minimum tenor, decision 2026-12-02).
        LockManager.Params memory p = defaultParams();
        p.minTenor = 1 hours;
        vm.prank(admin);
        lm.setParams(p);
        // v1.1: a partner whose members' locks may carry a markup.
        bytes32 partnerId = handler.PARTNER();
        address partnerPayout = makeAddr("inv-partner-payout");
        vm.prank(admin);
        feeRouter.setPartner(partnerId, partnerPayout, 2000, true);
        handler.setPartner(feeRouter, partnerPayout);
        // v1.2: hedge margin moves out and back while locks run. Wider caps than the
        // defaults so the run reaches them.
        vm.prank(admin);
        vault.setCaps(5000, 2000);
        handler.setHedge(vault, hedger, venueA);
        targetContract(address(handler));
        // Arc rejects transactions sent from protocol-blocked addresses ("Blocked address"),
        // which random fuzzer senders can hit. The handler acts through vm.prank anyway.
        targetSender(makeAddr("invariant-caller-1"));
        targetSender(makeAddr("invariant-caller-2"));
    }

    /// Invariant 1: total customer claims never exceed escrow plus reserved pool capital.
    /// Every active deposit (and every deferred refund) is fully held by the escrow, and
    /// every active lock's reserve is backed by pool capital.
    function invariant_customerClaimsCovered() public view {
        uint256 deposits;
        uint256 reserves;
        uint256 n = handler.activeCount();
        for (uint256 i; i < n; ++i) {
            Lock memory l = lm.getLock(handler.activeIds(i));
            deposits += l.deposit;
            reserves += l.reserve;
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

    /// Invariant 2: a settled lock always pays exactly its locked amount.
    function invariant_settledLocksPayExactly() public view {
        assertEq(handler.ghostPayoutMismatches(), 0);
    }

    /// Invariant 3: the paused state never blocks settlement.
    function invariant_pauseNeverBlocksSettlement() public view {
        assertEq(handler.ghostSettleBlockedWhilePaused(), 0);
    }

    /// Exposure always equals the sum of active locks (no leaks on any close path).
    function invariant_exposureMatchesActiveLocks() public view {
        int256 net;
        uint256 n = handler.activeCount();
        for (uint256 i; i < n; ++i) {
            Lock memory l = lm.getLock(handler.activeIds(i));
            net += l.side == Side.SELL_BASE ? int256(l.usdcNotional) : -int256(l.usdcNotional);
        }
        assertEq(risk.netExposure(PAIR), net);
    }

    /// Owed payouts are fully recorded: per-customer claims add up to the contract total,
    /// so TREASURY can never withdraw float that is owed.
    function invariant_owedPayoutsTracked() public view {
        address[2] memory tokens = [address(usdc), address(eurc)];
        for (uint256 t; t < 2; ++t) {
            uint256 sum;
            for (uint256 i; i < 3; ++i) {
                sum += settlement.claimable(tokens[t], handler.customerAt(i));
            }
            assertEq(settlement.totalClaimable(tokens[t]), sum, "owed bookkeeping");
        }
    }

    /// Lowering the grace never shortens an existing lock's grace.
    function invariant_graceNeverShortened() public view {
        assertEq(handler.ghostGraceShortened(), 0);
    }

    /// LP claims never push utilisation above the cap or pay more than the request value.
    function invariant_lpClaimsRespectCapAndRequestValue() public view {
        assertEq(handler.ghostClaimAboveCap(), 0, "utilisation cap");
        assertEq(handler.ghostClaimAboveRequestValue(), 0, "value at request");
    }

    /// FeeRouter never keeps USDC: every fee and markup is fully distributed, and the only
    /// USDC it holds is what it owes (deferred payouts to blocked recipients).
    function invariant_feeRouterHoldsOnlyDeferredClaims() public view {
        assertEq(
            usdc.balanceOf(address(feeRouter)),
            feeRouter.totalClaimable(address(usdc)),
            "fee router holds undistributed USDC"
        );
    }

    /// The partner receives (or is owed) exactly its fee shares plus every markup, once.
    function invariant_partnerPaidExactly() public view {
        address payout = handler.partnerPayout();
        assertEq(
            usdc.balanceOf(payout) + feeRouter.claimable(address(usdc), payout),
            handler.ghostPartnerExpected(),
            "partner payout"
        );
    }

    /// v1.2: hedge margin is counted exactly, stays within the cap at draw time, is never
    /// claimed by LPs, and a cancelled withdrawal never keeps a gain earned while queued.
    function invariant_hedgeMarginAccounted() public view {
        assertEq(
            pool.totalAssets(),
            usdc.balanceOf(address(pool)) + pool.hedgeOutstanding(),
            "total = held + outstanding"
        );
        assertGe(usdc.balanceOf(handler.venue()), pool.hedgeOutstanding(), "venue holds the margin");
        assertEq(handler.ghostDrawOverCap(), 0, "outstanding cap");
        assertEq(handler.ghostClaimTookHedgeMargin(), 0, "claims only take USDC held");
        assertEq(handler.ghostCancelKeptGain(), 0, "cancel keeps no gain");
    }

    function invariant_callSummary() public view {
        // Not an assertion: shows with -vv that the run really created, settled and
        // settled-while-paused (so the invariants above were exercised).
        console2.log("locks created", handler.ghostLocksCreated());
        console2.log("settled", handler.ghostSettled());
        console2.log("settled while paused", handler.ghostPausedSettles());
        console2.log("settled with payout owed", handler.ghostOwedSettles());
        console2.log("LP claims", handler.ghostLpClaims());
        console2.log("locks with a markup", handler.ghostMarkupLocks());
        console2.log("markup total (minor units)", handler.ghostMarkupTotal());
        console2.log("partner claims", handler.ghostPartnerClaims());
        console2.log("hedge draws", handler.ghostDraws());
        console2.log("LP cancels", handler.ghostCancels());
    }
}

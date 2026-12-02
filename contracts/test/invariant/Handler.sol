// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {HedgeVault} from "../../src/HedgeVault.sol";
import {LockManager} from "../../src/LockManager.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {Settlement} from "../../src/Settlement.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";
import {MockAggregator} from "../mocks/MockAggregator.sol";
import {MockToken} from "../mocks/MockToken.sol";

/// @notice Drives random sequences of lock creation (some with a partner markup), settlement,
///         defaults, cancellations, pauses, time jumps, float drains and refills, grace
///         changes, LP withdrawals and partner payout blocks, and records anything that
///         breaks a promise.
contract Handler is CommonBase, StdCheats, StdUtils {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant USDC = 1e6;
    bytes32 internal constant PAIR = keccak256("USDC/EURC");
    uint256 internal constant BPS = 10_000;
    bytes32 public constant PARTNER = "inv-partner";

    LockManager internal lm;
    Settlement internal settlement;
    RiskManager internal risk;
    CertaPool internal pool;
    MockAggregator internal feedA;
    MockAggregator internal feedB;
    uint256 internal pricerKey;
    address internal keeper;
    address internal pauser;
    address internal admin;
    address[] internal customers;

    uint256 internal nonce = 1_000_000;
    uint256 public rate = 0.918e18;

    uint256[] public activeIds;
    mapping(uint256 => uint256) internal activeIndex; // id → index + 1

    // ghosts
    uint256 public ghostPayoutMismatches;
    uint256 public ghostSettleBlockedWhilePaused;
    uint256 public ghostLocksCreated;
    uint256 public ghostSettled;
    uint256 public ghostPausedSettles;
    uint256 public ghostOwedSettles;
    uint256 public ghostGraceShortened;
    uint256 public ghostClaimAboveCap;
    uint256 public ghostClaimAboveRequestValue;
    uint256 public ghostLpClaims;
    uint256 public ghostMarkupLocks;
    uint256 public ghostMarkupTotal;
    /// @notice Everything the partner should have received: fee shares plus markups.
    uint256 public ghostPartnerExpected;
    uint256 public ghostPartnerClaims;
    // v1.2 hedge margin and LP cancels
    uint256 public ghostDraws;
    uint256 public ghostDrawOverCap;
    uint256 public ghostClaimTookHedgeMargin;
    uint256 public ghostCancels;
    uint256 public ghostCancelKeptGain;
    /// @notice USDC that left the system as realised hedge losses.
    uint256 public ghostHedgeLost;

    HedgeVault internal vault;
    address internal hedger;
    address public venue;

    FeeRouter internal feeRouter;
    address public partnerPayout;

    MockToken internal usdc;
    MockToken internal eurc;
    address internal treasury;
    address internal lp;
    mapping(uint256 lockId => uint64) internal graceAtCreate;
    uint256[] internal openRequests;

    struct Wiring {
        LockManager lm;
        Settlement settlement;
        RiskManager risk;
        CertaPool pool;
        MockAggregator feedA;
        MockAggregator feedB;
        uint256 pricerKey;
        address keeper;
        address pauser;
        address admin;
    }

    constructor(Wiring memory w, address[] memory customers_) {
        lm = w.lm;
        settlement = w.settlement;
        risk = w.risk;
        pool = w.pool;
        feedA = w.feedA;
        feedB = w.feedB;
        pricerKey = w.pricerKey;
        keeper = w.keeper;
        pauser = w.pauser;
        admin = w.admin;
        customers = customers_;
    }

    /// @dev One-shot: the fuzzer also calls this, and must not rewire the handler.
    function setExtra(MockToken usdc_, MockToken eurc_, address treasury_, address lp_) external {
        if (address(usdc) != address(0)) return;
        usdc = usdc_;
        eurc = eurc_;
        treasury = treasury_;
        lp = lp_;
    }

    /// @dev One-shot, like setExtra. The partner is configured in FeeRouter by the test.
    function setPartner(FeeRouter feeRouter_, address payout) external {
        if (address(feeRouter) != address(0)) return;
        feeRouter = feeRouter_;
        partnerPayout = payout;
    }

    /// @dev One-shot, like setExtra.
    function setHedge(HedgeVault vault_, address hedger_, address venue_) external {
        if (address(vault) != address(0)) return;
        vault = vault_;
        hedger = hedger_;
        venue = venue_;
    }

    // ---------------------------------------------------------------- actions

    /// @param markupSeed Picks no partner, a partner without a markup, or a partner with a
    ///        markup of 0–5% of the notional (half of all locks).
    function createLock(uint256 who, uint256 notional, uint256 tenor, bool sell, uint256 markupSeed)
        external
    {
        if (risk.paused()) return;
        _refreshFeeds();
        address customer = customers[who % customers.length];
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        // 1 hour (intraday) to 90 days
        tenor = bound(tenor, 1 hours, 90 days);
        Quote memory q = _buildQuote(customer, notional, tenor, sell, markupSeed);
        uint256 partnerDue = _partnerDue(q);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pricerKey, lm.hashQuote(q));
        vm.prank(customer);
        try lm.createLock(q, abi.encodePacked(r, s, v)) returns (uint256 id) {
            activeIds.push(id);
            activeIndex[id] = activeIds.length;
            graceAtCreate[id] = settlement.gracePeriod();
            ghostLocksCreated++;
            ghostPartnerExpected += partnerDue;
            if (q.partnerMarkup != 0) {
                ghostMarkupLocks++;
                ghostMarkupTotal += q.partnerMarkup;
            }
        } catch {
            // a limit was hit: allowed, and must leave no trace (checked by invariants)
        }
    }

    function settle(uint256 pick) external {
        if (activeIds.length == 0) return;
        uint256 id = activeIds[pick % activeIds.length];
        Lock memory l = lm.getLock(id);
        if (block.timestamp < l.maturity) vm.warp(l.maturity);

        IERC20 receiveToken = IERC20(l.receiveToken);
        uint256 before = receiveToken.balanceOf(l.receiver);
        uint256 owedBefore = settlement.claimable(l.receiveToken, l.receiver);
        bool paused = risk.paused();
        vm.prank(keeper);
        try settlement.settle(id) {
            uint256 got = receiveToken.balanceOf(l.receiver) - before;
            uint256 owed = settlement.claimable(l.receiveToken, l.receiver) - owedBefore;
            if (owed > 0) ghostOwedSettles++;
            // Paid now, or recorded as owed in full when the float was short (never split).
            // Deposit refunds arrive in USDC, which is the receive token for BUY_BASE.
            uint256 expected = l.receiveAmount + (l.side == Side.BUY_BASE ? l.deposit : 0);
            if (got + owed != expected || (owed != 0 && owed != l.receiveAmount)) {
                ghostPayoutMismatches++;
            }
            if (paused) ghostPausedSettles++;
            ghostSettled++;
            _removeActive(id);
        } catch {
            if (paused) ghostSettleBlockedWhilePaused++;
        }
    }

    function settleDefault(uint256 pick) external {
        if (activeIds.length == 0) return;
        uint256 id = activeIds[pick % activeIds.length];
        Lock memory l = lm.getLock(id);
        uint256 at = settlement.defaultableAt(id);
        if (at < uint256(l.maturity) + graceAtCreate[id]) ghostGraceShortened++;
        if (block.timestamp < at) vm.warp(at);
        vm.prank(keeper);
        settlement.settleDefault(id);
        _removeActive(id);
    }

    function cancel(uint256 pick, uint256 cost) external {
        if (activeIds.length == 0) return;
        uint256 id = activeIds[pick % activeIds.length];
        Lock memory l = lm.getLock(id);
        if (block.timestamp >= l.maturity) return;
        cost = bound(cost, 0, l.deposit * 2);
        CancelQuote memory c = CancelQuote(id, cost, uint64(block.timestamp + 30), nonce++);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pricerKey, lm.hashCancelQuote(c));
        vm.prank(l.customer);
        lm.cancelLock(id, c, abi.encodePacked(r, s, v));
        _removeActive(id);
    }

    function togglePause() external {
        if (risk.paused()) {
            vm.prank(admin);
            risk.unpause();
        } else {
            vm.prank(pauser);
            risk.pause();
        }
    }

    /// @notice TREASURY withdraws part of the available float (it can never touch owed funds).
    function drainFloat(uint256 frac, bool eurcSide) external {
        MockToken t = eurcSide ? eurc : usdc;
        uint256 avail = settlement.floatAvailable(address(t));
        uint256 amt = (avail * bound(frac, 0, 100)) / 100;
        if (amt == 0) return;
        vm.prank(treasury);
        settlement.withdrawFloat(IERC20(address(t)), amt, treasury);
    }

    /// @notice Refill the float, then every customer claims what they are owed.
    function refillAndClaim(uint256 amount) external {
        amount = bound(amount, 0, 2_000_000 * USDC);
        usdc.mint(address(this), amount);
        eurc.mint(address(this), amount);
        usdc.approve(address(settlement), amount);
        eurc.approve(address(settlement), amount);
        settlement.fundFloat(IERC20(address(usdc)), amount);
        settlement.fundFloat(IERC20(address(eurc)), amount);
        for (uint256 i; i < customers.length; ++i) {
            _claimIfFunded(address(usdc), customers[i]);
            _claimIfFunded(address(eurc), customers[i]);
        }
    }

    /// @notice ADMIN changes the grace period (up or down).
    function setGrace(uint256 grace) external {
        vm.prank(admin);
        settlement.setGracePeriod(uint64(bound(grace, 1, 30 days)));
    }

    /// @notice The LP queues part of its shares.
    function lpRequest(uint256 frac) external {
        uint256 shares = (pool.balanceOf(lp) * bound(frac, 1, 100)) / 100;
        if (shares == 0) return;
        vm.prank(lp);
        openRequests.push(pool.requestRedeem(shares, lp));
    }

    /// @notice The LP claims part of a request; claims must respect the cap and the
    ///         value at request time.
    function lpClaim(uint256 pick, uint256 frac) external {
        if (openRequests.length == 0) return;
        uint256 idx = pick % openRequests.length;
        uint256 rid = openRequests[idx];
        (,, uint256 shares, uint256 valueAtRequest, uint64 claimableAt, bool open) =
            pool.requests(rid);
        if (!open) {
            openRequests[idx] = openRequests[openRequests.length - 1];
            openRequests.pop();
            return;
        }
        if (block.timestamp < claimableAt) vm.warp(claimableAt);
        uint256 part = (shares * bound(frac, 1, 100)) / 100;
        if (part == 0) return;
        uint256 cap = (valueAtRequest * part) / shares;
        uint256 liquid = pool.liquidFreeAssets();
        vm.prank(lp);
        try pool.claim(rid, part) returns (uint256 assets) {
            ghostLpClaims++;
            if (assets > cap) ghostClaimAboveRequestValue++;
            if (assets > liquid) ghostClaimTookHedgeMargin++;
            if (pool.reservedAssets() * 10_000 > pool.totalAssets() * risk.maxUtilisationBps()) {
                ghostClaimAboveCap++;
            }
        } catch {
            // over the cap or short of free assets: allowed
        }
    }

    /// @notice The LP cancels a request; it must never keep a gain earned while queued.
    function lpCancel(uint256 pick) external {
        if (openRequests.length == 0) return;
        uint256 idx = pick % openRequests.length;
        uint256 rid = openRequests[idx];
        openRequests[idx] = openRequests[openRequests.length - 1];
        openRequests.pop();
        (,,, uint256 valueAtRequest,, bool open) = pool.requests(rid);
        if (!open) return;
        uint256 before = pool.balanceOf(lp);
        vm.prank(lp);
        pool.cancelWithdrawal(rid);
        ghostCancels++;
        // The shares handed back are worth at most the request's value at request time (one
        // minor unit of rounding). The LP's other shares may rise: here the same LP is also
        // the one who stayed, and burned shares go to whoever stays.
        uint256 back = pool.balanceOf(lp) - before;
        if (pool.previewRedeem(back) > valueAtRequest + 1) ghostCancelKeptGain++;
    }

    /// @notice HEDGER sends margin to the venue; the vault's caps and the pool's liquidity
    ///         must hold.
    function hedgeDraw(uint256 amount) external {
        uint256 room = vault.drawableNow();
        if (room == 0) return;
        amount = bound(amount, 1, room);
        vm.prank(hedger);
        vault.draw(venue, amount);
        ghostDraws++;
        if (pool.hedgeOutstanding() * BPS > pool.totalAssets() * vault.maxOutstandingBps()) {
            ghostDrawOverCap++;
        }
    }

    /// @notice The venue sends margin back, sometimes with a profit.
    function hedgeRepay(uint256 frac, uint256 profit) external {
        uint256 out = pool.hedgeOutstanding();
        uint256 amount = (out * bound(frac, 0, 100)) / 100 + bound(profit, 0, 5_000 * USDC);
        if (amount == 0) return;
        usdc.mint(venue, amount > usdc.balanceOf(venue) ? amount - usdc.balanceOf(venue) : 0);
        vm.startPrank(venue);
        usdc.approve(address(vault), amount);
        vault.repay(amount);
        vm.stopPrank();
    }

    /// @notice ADMIN books a realised loss. Bounded by free capital: a loss larger than the
    ///         unreserved pool is a solvency event, outside what these invariants describe.
    function hedgeLoss(uint256 frac) external {
        uint256 out = pool.hedgeOutstanding();
        uint256 total = pool.totalAssets();
        uint256 free = total > pool.reservedAssets() ? total - pool.reservedAssets() : 0;
        uint256 amount = (out * bound(frac, 1, 100)) / 100;
        if (amount > free) amount = free;
        if (amount == 0) return;
        vm.prank(admin);
        vault.recordLoss(amount, "invariant");
        ghostHedgeLost += amount;
    }

    /// @notice The partner's payout address gets blocked or unblocked by the token issuer.
    function togglePartnerBlocked() external {
        usdc.setBlocked(partnerPayout, !usdc.blocked(partnerPayout));
    }

    /// @notice ADMIN deactivates or reactivates the partner. Markup quotes for an inactive
    ///         partner must fail and leave no trace.
    function togglePartnerActive() external {
        bool active = feeRouter.isActivePartner(PARTNER);
        vm.prank(admin);
        feeRouter.setPartner(PARTNER, partnerPayout, 2000, !active);
    }

    /// @notice The partner claims whatever FeeRouter owes it (only works while unblocked).
    function partnerClaim() external {
        uint256 owed = feeRouter.claimable(address(usdc), partnerPayout);
        if (owed == 0 || usdc.blocked(partnerPayout)) return;
        uint256 before = usdc.balanceOf(partnerPayout);
        vm.prank(partnerPayout);
        feeRouter.claim(address(usdc));
        if (usdc.balanceOf(partnerPayout) - before != owed) ghostPayoutMismatches++;
        ghostPartnerClaims++;
    }

    function moveMarket(uint256 newRate) external {
        rate = bound(newRate, 0.8e18, 1.05e18);
        _refreshFeeds();
    }

    function advanceTime(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 20 days));
    }

    // ---------------------------------------------------------------- views

    function customerAt(uint256 i) external view returns (address) {
        return customers[i];
    }

    function activeCount() external view returns (uint256) {
        return activeIds.length;
    }

    // ---------------------------------------------------------------- internal

    function _claimIfFunded(address token, address who) internal {
        uint256 owed = settlement.claimable(token, who);
        if (owed == 0 || IERC20(token).balanceOf(address(settlement)) < owed) return;
        uint256 before = IERC20(token).balanceOf(who);
        vm.prank(who);
        settlement.claim(token);
        if (IERC20(token).balanceOf(who) - before != owed) ghostPayoutMismatches++;
    }

    function _buildQuote(
        address customer,
        uint256 notional,
        uint256 tenor,
        bool sell,
        uint256 markupSeed
    ) internal returns (Quote memory q) {
        uint256 quoteAmt = (notional * rate) / WAD;
        uint256 mode = markupSeed % 4;
        q = Quote({
            customer: customer,
            receiver: customer,
            pairId: PAIR,
            side: sell ? Side.SELL_BASE : Side.BUY_BASE,
            deliverAmount: sell ? notional : quoteAmt,
            receiveAmount: sell ? quoteAmt : notional,
            rate: rate,
            fee: (notional * 30) / 10_000,
            partnerMarkup: mode >= 2 ? (notional * ((markupSeed / 4) % 501)) / BPS : 0,
            deposit: (notional * 500 + 9_999) / 10_000,
            maturity: uint64(block.timestamp + tenor),
            expiry: uint64(block.timestamp + 30),
            nonce: nonce++,
            partnerId: mode == 0 ? bytes32(0) : PARTNER
        });
    }

    /// @dev What FeeRouter should route to the partner for `q`: its share of the protocol
    ///      half of the fee (if active) plus the whole markup.
    function _partnerDue(Quote memory q) internal view returns (uint256) {
        if (q.partnerId == bytes32(0) || !feeRouter.isActivePartner(q.partnerId)) return 0;
        (, uint16 shareBps,) = feeRouter.partners(q.partnerId);
        uint256 toProtocol = q.fee - (q.fee * feeRouter.poolShareBps()) / BPS;
        return (toProtocol * shareBps) / BPS + q.partnerMarkup;
    }

    function _refreshFeeds() internal {
        feedB.set(int256(rate / 1e10));
        feedA.set(int256((WAD * 1e8) / rate));
    }

    function _removeActive(uint256 id) internal {
        uint256 idx = activeIndex[id];
        if (idx == 0) return;
        uint256 last = activeIds[activeIds.length - 1];
        activeIds[idx - 1] = last;
        activeIndex[last] = idx;
        activeIds.pop();
        activeIndex[id] = 0;
    }
}

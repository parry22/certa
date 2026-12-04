// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LockManager} from "../../src/LockManager.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {Settlement} from "../../src/Settlement.sol";
import {WindowLockManager} from "../../src/WindowLockManager.sol";
import {WindowSettlement} from "../../src/WindowSettlement.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";
import {Drawdown, Window, WindowQuote} from "../../src/libraries/WindowTypes.sol";
import {MockAggregator} from "../mocks/MockAggregator.sol";
import {MockToken} from "../mocks/MockToken.sol";

/// @notice Random sequences of regular and window locks side by side: creations, drawdowns at
///         any time in the window, settlements of the remainder, cancellations, defaults,
///         pauses and time jumps. Records anything that breaks a promise.
contract WindowHandler is CommonBase, StdCheats, StdUtils {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant USDC = 1e6;
    bytes32 internal constant PAIR = keccak256("USDC/EURC");
    uint256 internal constant RATE = 0.918e18;

    struct Wiring {
        LockManager lm;
        Settlement settlement;
        WindowLockManager wlm;
        WindowSettlement ws;
        RiskManager risk;
        MockAggregator feedA;
        MockAggregator feedB;
        MockToken usdc;
        MockToken eurc;
        uint256 pricerKey;
        address keeper;
        address pauser;
        address admin;
    }

    Wiring internal w;
    address[] internal customers;
    uint256 internal nonce = 5_000_000;

    /// @notice Every lock ever created that is still active, regular or window.
    uint256[] public activeIds;
    mapping(uint256 => uint256) internal activeIndex; // id → index + 1

    /// @notice What each window lock's customer has delivered and received so far.
    mapping(uint256 => uint256) public deliveredOf;
    mapping(uint256 => uint256) public receivedOf;

    uint256 public ghostWindowLocks;
    uint256 public ghostRegularLocks;
    uint256 public ghostDrawdowns;
    uint256 public ghostFullDraws;
    uint256 public ghostWindowSettled;
    uint256 public ghostWindowCancelled;
    uint256 public ghostWindowDefaulted;
    uint256 public ghostPausedDrawdowns;
    /// @notice A partial drawdown that did not pay the locked rate exactly.
    uint256 public ghostRateMismatches;
    /// @notice A window lock that settled in full without its legs adding up to the quote.
    uint256 public ghostConservationBreaks;
    /// @notice A drawdown or settlement refused only because new locks were paused.
    uint256 public ghostBlockedWhilePaused;

    constructor(Wiring memory w_, address[] memory customers_) {
        w = w_;
        customers = customers_;
    }

    // ---------------------------------------------------------------- views for invariants

    function activeCount() external view returns (uint256) {
        return activeIds.length;
    }

    function isWindow(uint256 id) public view returns (bool) {
        return id > w.wlm.ID_OFFSET();
    }

    function lockOf(uint256 id) public view returns (Lock memory) {
        return isWindow(id) ? w.wlm.getLock(id) : w.lm.getLock(id);
    }

    // ---------------------------------------------------------------- actions

    function createWindow(
        uint256 customerSeed,
        uint256 amountSeed,
        bool sell,
        uint256 startSeed,
        uint256 tenorSeed
    ) external {
        address c = customers[customerSeed % customers.length];
        uint256 notional = bound(amountSeed, 50 * USDC, 40_000 * USDC);
        uint64 tenor = uint64(bound(tenorSeed, 1 days, 90 days));
        uint64 startIn = uint64(bound(startSeed, 0, tenor - 1));
        uint256 quoteAmt = (notional * RATE) / WAD;
        WindowQuote memory q = WindowQuote({
            customer: c,
            receiver: c,
            pairId: PAIR,
            side: sell ? Side.SELL_BASE : Side.BUY_BASE,
            deliverAmount: sell ? notional : quoteAmt,
            receiveAmount: sell ? quoteAmt : notional,
            rate: RATE,
            fee: (notional * 30) / 10_000,
            partnerMarkup: 0,
            deposit: (notional * 500 + 9_999) / 10_000,
            windowStart: uint64(block.timestamp) + startIn,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 30,
            nonce: nonce++,
            partnerId: bytes32(0)
        });
        _freshFeeds();
        bytes memory sig = _sign(w.wlm.hashQuote(q));
        vm.prank(c);
        try w.wlm.createLock(q, sig) returns (uint256 id) {
            _add(id);
            ghostWindowLocks++;
        } catch {}
    }

    function createRegular(uint256 customerSeed, uint256 amountSeed, bool sell, uint256 tenorSeed)
        external
    {
        address c = customers[customerSeed % customers.length];
        uint256 notional = bound(amountSeed, 50 * USDC, 40_000 * USDC);
        uint64 tenor = uint64(bound(tenorSeed, 1 days, 90 days));
        uint256 quoteAmt = (notional * RATE) / WAD;
        Quote memory q = Quote({
            customer: c,
            receiver: c,
            pairId: PAIR,
            side: sell ? Side.SELL_BASE : Side.BUY_BASE,
            deliverAmount: sell ? notional : quoteAmt,
            receiveAmount: sell ? quoteAmt : notional,
            rate: RATE,
            fee: (notional * 30) / 10_000,
            partnerMarkup: 0,
            deposit: (notional * 500 + 9_999) / 10_000,
            maturity: uint64(block.timestamp) + tenor,
            expiry: uint64(block.timestamp) + 30,
            nonce: nonce++,
            partnerId: bytes32(0)
        });
        _freshFeeds();
        bytes memory sig = _sign(w.lm.hashQuote(q));
        vm.prank(c);
        try w.lm.createLock(q, sig) returns (uint256 id) {
            _add(id);
            ghostRegularLocks++;
        } catch {}
    }

    function drawdown(uint256 idSeed, uint256 amountSeed, uint256 warpSeed) external {
        uint256 id = _pickWindow(idSeed);
        if (id == 0) return;
        Lock memory l = w.wlm.getLock(id);
        Window memory win = w.wlm.getWindow(id);
        // Jump into the window if it is not open yet (never past maturity).
        if (block.timestamp < win.windowStart) vm.warp(win.windowStart);
        if (block.timestamp >= l.maturity) return;
        vm.warp(block.timestamp + bound(warpSeed, 0, l.maturity - block.timestamp - 1));
        uint256 amount = bound(amountSeed, 1, l.usdcNotional);
        if (amountSeed % 5 == 0) amount = l.usdcNotional; // draw everything sometimes
        bool paused = w.risk.paused();
        (uint256 u0, uint256 e0) = _balances(l.customer);
        vm.prank(l.customer);
        try w.ws.drawdown(id, amount) returns (Drawdown memory d) {
            ghostDrawdowns++;
            if (paused) ghostPausedDrawdowns++;
            _account(id, l, u0, e0, d.depositReleased);
            if (amount < l.usdcNotional) {
                uint256 expected = l.side == Side.SELL_BASE
                    ? Math.min(Math.mulDiv(amount, l.rate, WAD), l.receiveAmount)
                    : Math.min(
                        Math.mulDiv(amount, l.rate, WAD, Math.Rounding.Ceil), l.deliverAmount
                    );
                uint256 got = l.side == Side.SELL_BASE ? d.receiveAmount : d.deliverAmount;
                if (got != expected) ghostRateMismatches++;
            } else {
                ghostFullDraws++;
                _closed(id);
            }
        } catch (bytes memory reason) {
            bytes4 sel = bytes4(reason);
            if (sel != WindowLockManager.DrawdownTooSmall.selector && paused) {
                ghostBlockedWhilePaused++;
            }
        }
    }

    function settle(uint256 idSeed, bool jump) external {
        if (activeIds.length == 0) return;
        uint256 id = activeIds[idSeed % activeIds.length];
        Lock memory l = lockOf(id);
        if (jump && block.timestamp < l.maturity) vm.warp(l.maturity);
        if (block.timestamp < l.maturity) return;
        bool paused = w.risk.paused();
        (uint256 u0, uint256 e0) = _balances(l.customer);
        Settlement s = isWindow(id) ? Settlement(address(w.ws)) : w.settlement;
        vm.prank(w.keeper);
        try s.settle(id) {
            if (isWindow(id)) {
                _account(id, l, u0, e0, l.deposit);
                ghostWindowSettled++;
            }
            _closed(id);
        } catch {
            if (paused) ghostBlockedWhilePaused++;
        }
    }

    function cancelWindow(uint256 idSeed, uint256 costSeed) external {
        uint256 id = _pickWindow(idSeed);
        if (id == 0) return;
        Lock memory l = w.wlm.getLock(id);
        if (block.timestamp >= l.maturity) return;
        CancelQuote memory c = CancelQuote(
            id, bound(costSeed, 0, l.deposit * 2), uint64(block.timestamp + 30), nonce++
        );
        bytes memory sig = _sign(w.wlm.hashCancelQuote(c));
        vm.prank(l.customer);
        try w.wlm.cancelLock(id, c, sig) {
            ghostWindowCancelled++;
            _remove(id);
        } catch {}
    }

    function defaultAny(uint256 idSeed) external {
        if (activeIds.length == 0) return;
        uint256 id = activeIds[idSeed % activeIds.length];
        Lock memory l = lockOf(id);
        Settlement s = isWindow(id) ? Settlement(address(w.ws)) : w.settlement;
        uint256 at = s.defaultableAt(id);
        if (block.timestamp < at) vm.warp(at);
        vm.prank(w.keeper);
        try s.settleDefault(id) {
            if (isWindow(id)) ghostWindowDefaulted++;
            _remove(id);
        } catch {}
        l;
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1, 3 days));
    }

    function togglePause(bool on) external {
        if (on) {
            vm.prank(w.pauser);
            w.risk.pause();
        } else {
            vm.prank(w.admin);
            w.risk.unpause();
        }
    }

    // ---------------------------------------------------------------- internal

    function _account(uint256 id, Lock memory l, uint256 u0, uint256 e0, uint256 depositBack)
        internal
    {
        (uint256 u1, uint256 e1) = _balances(l.customer);
        if (l.side == Side.SELL_BASE) {
            deliveredOf[id] += u0 + depositBack - u1;
            receivedOf[id] += e1 - e0;
        } else {
            deliveredOf[id] += e0 - e1;
            receivedOf[id] += u1 - u0 - depositBack;
        }
    }

    /// A window lock settled in full (drawdowns, then the remainder at maturity).
    function _closed(uint256 id) internal {
        if (isWindow(id)) {
            Window memory win = w.wlm.getWindow(id);
            if (deliveredOf[id] != win.deliverAmount || receivedOf[id] != win.receiveAmount) {
                ghostConservationBreaks++;
            }
        }
        _remove(id);
    }

    function _balances(address c) internal view returns (uint256, uint256) {
        return (w.usdc.balanceOf(c), w.eurc.balanceOf(c));
    }

    function _pickWindow(uint256 seed) internal view returns (uint256) {
        uint256 n = activeIds.length;
        for (uint256 i; i < n; ++i) {
            uint256 id = activeIds[(seed + i) % n];
            if (isWindow(id)) return id;
        }
        return 0;
    }

    function _freshFeeds() internal {
        w.feedB.set(int256(RATE / 1e10));
        w.feedA.set(int256((WAD * 1e8) / RATE));
    }

    function _sign(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(w.pricerKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _add(uint256 id) internal {
        activeIds.push(id);
        activeIndex[id] = activeIds.length;
    }

    function _remove(uint256 id) internal {
        uint256 idx = activeIndex[id];
        if (idx == 0) return;
        uint256 last = activeIds[activeIds.length - 1];
        activeIds[idx - 1] = last;
        activeIndex[last] = idx;
        activeIds.pop();
        activeIndex[id] = 0;
    }
}

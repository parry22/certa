// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CertaPool} from "../../src/CertaPool.sol";
import {LockManager} from "../../src/LockManager.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {Settlement} from "../../src/Settlement.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";
import {MockAggregator} from "../mocks/MockAggregator.sol";

/// @notice Drives random sequences of lock creation, settlement, defaults, cancellations,
///         pauses and time jumps, and records anything that breaks a promise.
contract Handler is CommonBase, StdCheats, StdUtils {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant USDC = 1e6;
    bytes32 internal constant PAIR = keccak256("USDC/EURC");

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

    // ---------------------------------------------------------------- actions

    function createLock(uint256 who, uint256 notional, uint256 tenor, bool sell) external {
        if (risk.paused()) return;
        _refreshFeeds();
        address customer = customers[who % customers.length];
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        tenor = bound(tenor, 7 days, 90 days);
        Side side = sell ? Side.SELL_BASE : Side.BUY_BASE;
        uint256 quoteAmt = (notional * rate) / WAD;
        Quote memory q = Quote({
            customer: customer,
            receiver: customer,
            pairId: PAIR,
            side: side,
            deliverAmount: sell ? notional : quoteAmt,
            receiveAmount: sell ? quoteAmt : notional,
            rate: rate,
            fee: (notional * 30) / 10_000,
            deposit: (notional * 500) / 10_000,
            maturity: uint64(block.timestamp + tenor),
            expiry: uint64(block.timestamp + 30),
            nonce: nonce++,
            partnerId: bytes32(0)
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pricerKey, lm.hashQuote(q));
        vm.prank(customer);
        try lm.createLock(q, abi.encodePacked(r, s, v)) returns (uint256 id) {
            activeIds.push(id);
            activeIndex[id] = activeIds.length;
            ghostLocksCreated++;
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
        bool paused = risk.paused();
        vm.prank(keeper);
        try settlement.settle(id) {
            uint256 got = receiveToken.balanceOf(l.receiver) - before;
            // deposit refunds arrive in USDC, which is the receive token for BUY_BASE
            uint256 expected = l.receiveAmount + (l.side == Side.BUY_BASE ? l.deposit : 0);
            if (got != expected) ghostPayoutMismatches++;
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
        uint256 at = uint256(l.maturity) + settlement.gracePeriod();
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

    function moveMarket(uint256 newRate) external {
        rate = bound(newRate, 0.8e18, 1.05e18);
        _refreshFeeds();
    }

    function advanceTime(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 20 days));
    }

    // ---------------------------------------------------------------- views

    function activeCount() external view returns (uint256) {
        return activeIds.length;
    }

    // ---------------------------------------------------------------- internal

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

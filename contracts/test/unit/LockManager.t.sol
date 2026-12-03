// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {LockManager} from "../../src/LockManager.sol";
import {RiskManager} from "../../src/RiskManager.sol";
import {OracleAdapter} from "../../src/OracleAdapter.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {CancelQuote, Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

contract LockManagerTest is Base {
    // ---------------------------------------------------------------- create: happy paths

    function test_createLock_sellBase_movesMoneyAndRecordsEverything() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = pool.totalAssets();

        uint256 id = _create(q);

        Lock memory l = _lock(id);
        assertEq(id, 1);
        assertEq(uint8(l.status), uint8(LockStatus.Active));
        assertEq(l.deliverToken, address(usdc));
        assertEq(l.receiveToken, address(eurc));
        assertEq(l.deliverAmount, 10_000 * USDC);
        assertEq(l.receiveAmount, 9_180 * USDC);
        assertEq(l.usdcNotional, 10_000 * USDC);
        assertEq(l.reserve, 1_000 * USDC);
        // deposit 5% + fee 0.30% leave Alice's wallet
        assertEq(aliceBefore - usdc.balanceOf(alice), 500 * USDC + 30 * USDC);
        assertEq(escrow.depositOf(id), 500 * USDC);
        // fee split 50/50: pool +15, treasury +15
        assertEq(pool.totalAssets() - poolBefore, 15 * USDC);
        assertEq(usdc.balanceOf(treasury), 15 * USDC);
        assertEq(pool.reserveOf(id), 1_000 * USDC);
        assertEq(risk.customerExposure(alice), 10_000 * USDC);
        assertEq(risk.netExposure(PAIR), int256(10_000 * USDC));
        assertTrue(lm.quoteNonceUsed(q.nonce));
    }

    function test_createLock_buyBase_usesUsdcLegForRisk() public {
        Quote memory q = _quote(alice, Side.BUY_BASE, 10_000 * USDC, 30 days);
        uint256 id = _create(q);
        Lock memory l = _lock(id);
        assertEq(l.deliverToken, address(eurc));
        assertEq(l.receiveToken, address(usdc));
        assertEq(l.deliverAmount, 9_180 * USDC);
        assertEq(l.usdcNotional, 10_000 * USDC);
        assertEq(risk.netExposure(PAIR), -int256(10_000 * USDC));
    }

    function test_createLock_oppositeLocksNetOut() public {
        _create(_quote(alice, Side.SELL_BASE, 40_000 * USDC, 30 days));
        _create(_quote(bob, Side.BUY_BASE, 30_000 * USDC, 30 days));
        assertEq(risk.netExposure(PAIR), int256(10_000 * USDC));
    }

    function test_createLock_withPartnerAndZeroFee() public {
        vm.prank(admin);
        feeRouter.setPartner("acme", makeAddr("acmePayout"), 2000, true);
        Quote memory q = _quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days);
        q.partnerId = "acme";
        _create(q);
        // protocol half 15 → partner 20% = 3, treasury 12
        assertEq(usdc.balanceOf(makeAddr("acmePayout")), 3 * USDC);
        assertEq(usdc.balanceOf(treasury), 12 * USDC);

        Quote memory free = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        free.fee = 0;
        _create(free);
        assertEq(usdc.balanceOf(treasury), 12 * USDC);
    }

    function test_createLock_emitsFullTerms() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.recordLogs();
        vm.prank(alice);
        lm.createLock(q, sig);
        assertGt(vm.getRecordedLogs().length, 5);
    }

    // ---------------------------------------------------------------- create: every revert

    function test_createLock_revertsWhenCallerIsNotCustomer() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(bob);
        vm.expectRevert(LockManager.NotCustomer.selector);
        lm.createLock(q, sig);
    }

    function test_createLock_revertsWithoutKyb() public {
        _mintAndApprove(stranger, address(lm), 10_000 * USDC, 0);
        Quote memory q = _quote(stranger, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(LockManager.NotKybApproved.selector, stranger));
        lm.createLock(q, sig);
    }

    function test_createLock_revertsWhenQuoteExpired() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.warp(q.expiry + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.QuoteExpired.selector, q.expiry));
        lm.createLock(q, sig);
    }

    function test_createLock_revertsOnReplay() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.startPrank(alice);
        lm.createLock(q, sig);
        vm.expectRevert(abi.encodeWithSelector(LockManager.NonceUsed.selector, q.nonce));
        lm.createLock(q, sig);
        vm.stopPrank();
    }

    function test_createLock_revertsOnTamperedQuote() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        q.receiveAmount += 1 * USDC;
        vm.prank(alice);
        vm.expectRevert(LockManager.InvalidSignature.selector);
        lm.createLock(q, sig);
    }

    function test_createLock_revertsOnNonPricerSigner() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _signDigest(0xBAD, lm.hashQuote(q));
        vm.prank(alice);
        vm.expectRevert(LockManager.InvalidSignature.selector);
        lm.createLock(q, sig);
    }

    function test_createLock_revertsOnMalformedSignature() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        vm.prank(alice);
        vm.expectRevert(LockManager.InvalidSignature.selector);
        lm.createLock(q, hex"1234");
    }

    function test_createLock_revertsOnDisabledPair() public {
        vm.prank(admin);
        lm.setPair(PAIR, address(eurc), false);
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.PairDisabled.selector, PAIR));
        lm.createLock(q, sig);
    }

    function test_createLock_revertsOnZeroAmountsOrReceiver() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.receiver = address(0);
        _expectCreateRevert(q, abi.encodeWithSelector(LockManager.InvalidAmounts.selector));
        q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.rate = 0;
        _expectCreateRevert(q, abi.encodeWithSelector(LockManager.InvalidAmounts.selector));
    }

    function test_createLock_revertsOnTenorOutOfRange() public {
        _expectCreateRevert(
            _quote(alice, Side.SELL_BASE, 1_000 * USDC, 6 days),
            abi.encodeWithSelector(LockManager.InvalidTenor.selector, 6 days)
        );
        _expectCreateRevert(
            _quote(alice, Side.SELL_BASE, 1_000 * USDC, 366 days),
            abi.encodeWithSelector(LockManager.InvalidTenor.selector, 366 days)
        );
        Quote memory past = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        past.maturity = uint64(block.timestamp - 1);
        _expectCreateRevert(past, abi.encodeWithSelector(LockManager.InvalidTenor.selector, 0));
    }

    function test_createLock_revertsWhenAmountsDoNotMatchRate() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.receiveAmount += 2;
        _expectCreateRevert(
            q,
            abi.encodeWithSelector(
                LockManager.AmountsDoNotMatchRate.selector, 918 * USDC, 918 * USDC + 2
            )
        );
        Quote memory b = _quote(alice, Side.BUY_BASE, 1_000 * USDC, 30 days);
        b.deliverAmount -= 2;
        _expectCreateRevert(
            b,
            abi.encodeWithSelector(
                LockManager.AmountsDoNotMatchRate.selector, 918 * USDC, 918 * USDC - 2
            )
        );
    }

    function test_createLock_revertsWhenDepositOutOfBounds() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.deposit = 49 * USDC;
        _expectCreateRevert(
            q,
            abi.encodeWithSelector(
                LockManager.DepositOutOfBounds.selector, 49 * USDC, 50 * USDC, 100 * USDC
            )
        );
        q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.deposit = 101 * USDC;
        _expectCreateRevert(
            q,
            abi.encodeWithSelector(
                LockManager.DepositOutOfBounds.selector, 101 * USDC, 50 * USDC, 100 * USDC
            )
        );
    }

    function test_createLock_revertsWhenFeeTooHigh() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days);
        q.fee = 11 * USDC;
        _expectCreateRevert(
            q, abi.encodeWithSelector(LockManager.FeeTooHigh.selector, 11 * USDC, 10 * USDC)
        );
    }

    function test_createLock_revertsWhenRateFarFromOracle() public {
        Quote memory q = _quoteAt(alice, Side.SELL_BASE, 1_000 * USDC, 30 days, 0.95e18);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectPartialRevert(LockManager.RateOffOracle.selector);
        lm.createLock(q, sig);
    }

    function test_createLock_revertsWhenReserveRoundsToZero() public {
        // 9 minor units at a 10% reserve gives a zero reserve, which could never be
        // released: such a lock could never settle, cancel or default.
        // v1.2: with the default 10% deposit cap a 9-unit lock already fails the deposit
        // check (minimum rounds up to 1, cap rounds down to 0), so widen the cap to reach
        // the reserve check.
        LockManager.Params memory p = defaultParams();
        p.maxDepositBps = 10_000;
        vm.prank(admin);
        lm.setParams(p);
        Quote memory q = _quote(alice, Side.SELL_BASE, 9, 30 days);
        bytes memory dustSig = _sign(q);
        q.deposit = 0;
        bytes memory zeroSig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.DepositOutOfBounds.selector, 0, 1, 9));
        lm.createLock(q, zeroSig);
        q.deposit = 1;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.ReserveTooSmall.selector, 9));
        lm.createLock(q, dustSig);

        // 10 minor units reserves 1 and works.
        q = _quote(alice, Side.SELL_BASE, 10, 30 days);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        uint256 id = lm.createLock(q, sig);
        assertEq(_lock(id).reserve, 1);
    }

    function test_createLock_isAtomic_nothingChangesOnRiskFailure() public {
        Quote memory q = _quote(alice, Side.SELL_BASE, 60_000 * USDC, 30 days);
        uint256 before = usdc.balanceOf(alice);
        _expectCreateRevert(
            q,
            abi.encodeWithSelector(
                RiskManager.LimitExceeded.selector,
                bytes32("PER_LOCK"),
                60_000 * USDC,
                50_000 * USDC
            )
        );
        assertEq(usdc.balanceOf(alice), before);
        assertEq(pool.reservedAssets(), 0);
        assertEq(lm.nextLockId(), 1);
        assertFalse(lm.quoteNonceUsed(q.nonce));
    }

    // ---------------------------------------------------------------- cancel

    function test_cancel_costBelowDeposit_refundsRest() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        uint256 poolBefore = pool.totalAssets();
        uint256 aliceBefore = usdc.balanceOf(alice);
        _cancel(id, 120 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Cancelled));
        assertEq(pool.totalAssets() - poolBefore, 120 * USDC);
        assertEq(usdc.balanceOf(alice) - aliceBefore, 380 * USDC);
        assertEq(pool.reserveOf(id), 0);
        assertEq(risk.customerExposure(alice), 0);
        assertEq(risk.netExposure(PAIR), 0);
        assertEq(escrow.depositOf(id), 0);
    }

    function test_cancel_costAboveDeposit_pullsDifference() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = pool.totalAssets();
        _cancel(id, 700 * USDC);
        assertEq(aliceBefore - usdc.balanceOf(alice), 200 * USDC);
        assertEq(pool.totalAssets() - poolBefore, 700 * USDC);
    }

    function test_cancel_zeroCost_refundsAll() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        uint256 aliceBefore = usdc.balanceOf(alice);
        _cancel(id, 0);
        assertEq(usdc.balanceOf(alice) - aliceBefore, 500 * USDC);
    }

    function test_cancel_reverts() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        CancelQuote memory c = CancelQuote(id, 10 * USDC, uint64(block.timestamp + 30), 1);
        bytes memory sig = _signCancel(c);

        vm.prank(bob);
        vm.expectRevert(LockManager.NotCustomer.selector);
        lm.cancelLock(id, c, sig);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockNotActive.selector, 99));
        lm.cancelLock(99, c, sig);

        CancelQuote memory wrong = CancelQuote(id + 1, 10 * USDC, uint64(block.timestamp + 30), 2);
        bytes memory wrongSig = _signCancel(wrong);
        vm.prank(alice);
        vm.expectRevert(LockManager.WrongLock.selector);
        lm.cancelLock(id, wrong, wrongSig);

        CancelQuote memory tampered = c;
        tampered.cost = 0;
        vm.prank(alice);
        vm.expectRevert(LockManager.InvalidSignature.selector);
        lm.cancelLock(id, tampered, sig);

        vm.warp(c.expiry + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.QuoteExpired.selector, c.expiry));
        lm.cancelLock(id, c, sig);
    }

    function test_cancel_revertsOnReplayAndAfterMaturity() public {
        uint256 id1 = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        uint256 id2 = _create(_quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days));
        CancelQuote memory c = CancelQuote(id1, 0, uint64(block.timestamp + 30), 7);
        bytes memory sig = _signCancel(c);
        vm.prank(alice);
        lm.cancelLock(id1, c, sig);

        CancelQuote memory c2 = CancelQuote(id2, 0, uint64(block.timestamp + 30), 7);
        bytes memory sig2 = _signCancel(c2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.NonceUsed.selector, 7));
        lm.cancelLock(id2, c2, sig2);

        vm.warp(_lock(id2).maturity);
        CancelQuote memory c3 = CancelQuote(id2, 0, uint64(block.timestamp + 30), 8);
        bytes memory sig3 = _signCancel(c3);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockMatured.selector, id2));
        lm.cancelLock(id2, c3, sig3);
    }

    // ---------------------------------------------------------------- close & admin

    function test_close_onlyOperatorAndValidStatus() public {
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 1_000 * USDC, 30 days));
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.OPERATOR
            )
        );
        vm.prank(stranger);
        lm.close(id, LockStatus.Settled);

        vm.startPrank(address(settlement));
        vm.expectRevert(LockManager.InvalidStatus.selector);
        lm.close(id, LockStatus.Cancelled);
        vm.expectRevert(abi.encodeWithSelector(LockManager.LockNotActive.selector, 42));
        lm.close(42, LockStatus.Settled);
        vm.stopPrank();
    }

    function test_admin_setters() public {
        LockManager.Params memory p = defaultParams();
        p.minTenor = 10 minutes;
        vm.prank(admin);
        lm.setParams(p);
        (uint64 minTenor,,,,,,,) = lm.params();
        assertEq(minTenor, 10 minutes);

        p.minTenor = 0;
        vm.prank(admin);
        vm.expectRevert(LockManager.InvalidConfig.selector);
        lm.setParams(p);

        vm.startPrank(admin);
        vm.expectRevert(LockManager.InvalidConfig.selector);
        lm.setPair(PAIR, address(usdc), true);
        vm.expectRevert(LockManager.InvalidConfig.selector);
        lm.setPair(PAIR, address(0), true);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert();
        lm.setParams(defaultParams());

        address[] memory list = new address[](1);
        list[0] = alice;
        vm.prank(stranger);
        vm.expectRevert();
        lm.setKyb(list, false);
        vm.prank(compliance);
        lm.setKyb(list, false);
        assertFalse(lm.kybApproved(alice));
        assertTrue(lm.domainSeparator() != bytes32(0));
    }

    // ---------------------------------------------------------------- fuzz

    function testFuzz_createLock_amountsRatesTenors(
        uint256 notional,
        uint256 rate,
        uint64 tenor,
        bool sell
    ) public {
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        rate = bound(rate, 0.5e18, 2e18);
        tenor = uint64(bound(tenor, 7 days, 365 days));
        _setMarket(rate);
        Side side = sell ? Side.SELL_BASE : Side.BUY_BASE;
        Quote memory q = _quoteAt(alice, side, notional, tenor, rate);
        uint256 id = _create(q);
        Lock memory l = _lock(id);
        assertEq(l.usdcNotional, notional);
        assertEq(l.reserve, notional / 10);
        assertEq(escrow.depositOf(id), q.deposit);
        assertEq(risk.customerExposure(alice), notional);
    }

    // ---------------------------------------------------------------- EIP-712 quote hash

    /// @dev v1.1 field order: `partnerMarkup` directly after `fee`. The pricing engine and
    ///      the app sign this exact string.
    function test_quoteTypehash_v11FieldOrder() public view {
        assertEq(
            lm.QUOTE_TYPEHASH(),
            keccak256(
                "Quote(address customer,address receiver,bytes32 pairId,uint8 side,uint256 deliverAmount,uint256 receiveAmount,uint256 rate,uint256 fee,uint256 partnerMarkup,uint256 deposit,uint64 maturity,uint64 expiry,uint256 nonce,bytes32 partnerId)"
            )
        );
    }

    /// @dev The split encoding in hashQuote equals the canonical EIP-712 struct hash,
    ///      keccak256(abi.encode(QUOTE_TYPEHASH, q)), for every quote.
    function testFuzz_hashQuote_isCanonicalStructHash(
        address customer,
        address receiver,
        bytes32 pairId,
        bool sell,
        uint256[6] memory amounts,
        uint64 maturity,
        uint64 expiry,
        bytes32 partnerId
    ) public view {
        Quote memory q = Quote({
            customer: customer,
            receiver: receiver,
            pairId: pairId,
            side: sell ? Side.SELL_BASE : Side.BUY_BASE,
            deliverAmount: amounts[0],
            receiveAmount: amounts[1],
            rate: amounts[2],
            fee: amounts[3],
            partnerMarkup: amounts[4],
            deposit: amounts[5],
            maturity: maturity,
            expiry: expiry,
            nonce: uint256(keccak256(abi.encode(amounts))),
            partnerId: partnerId
        });
        bytes32 structHash = keccak256(abi.encode(lm.QUOTE_TYPEHASH(), q));
        assertEq(
            lm.hashQuote(q), MessageHashUtils.toTypedDataHash(lm.domainSeparator(), structHash)
        );
    }

    // ---------------------------------------------------------------- helpers

    function _expectCreateRevert(Quote memory q, bytes memory err) internal {
        bytes memory sig = _sign(q);
        vm.prank(q.customer);
        vm.expectRevert(err);
        lm.createLock(q, sig);
    }

    function _cancel(uint256 id, uint256 cost) internal {
        CancelQuote memory c = CancelQuote(id, cost, uint64(block.timestamp + 30), nonce++);
        bytes memory sig = _signCancel(c);
        vm.prank(_lock(id).customer);
        lm.cancelLock(id, c, sig);
    }

    // ---------------------------------------------------------------- v1.2 review fix 2

    /// @dev The minimum deposit rounds up, so even a dust lock carries a deposit.
    function test_createLock_dustLockNeedsADeposit() public {
        // 19 minor units: reserve 1 (10%), minimum deposit 5% = 0.95, rounded up to 1.
        Quote memory q = _quote(alice, Side.SELL_BASE, 19, 30 days);
        assertEq(q.deposit, 1);
        q.deposit = 0;
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LockManager.DepositOutOfBounds.selector, 0, 1, 1));
        lm.createLock(q, sig);

        q.deposit = 1;
        uint256 id = _create(q);
        assertEq(_lock(id).deposit, 1);
    }

    function testFuzz_createLock_minimumDepositIsNeverZero(uint256 notional) public {
        notional = bound(notional, 10, 50_000 * USDC);
        Quote memory q = _quote(alice, Side.SELL_BASE, notional, 30 days);
        q.deposit -= 1; // one unit under the rounded-up minimum
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectPartialRevert(LockManager.DepositOutOfBounds.selector);
        lm.createLock(q, sig);
    }
}

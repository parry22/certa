// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {Base} from "../Base.t.sol";
import {FeeRouter} from "../../src/FeeRouter.sol";
import {LockManager} from "../../src/LockManager.sol";
import {PullPayer} from "../../src/libraries/PullPayer.sol";
import {Lock, LockStatus, Quote, Side} from "../../src/libraries/Types.sol";

/// @notice v1.1 partner markup: a partner platform adds 0–5% of the USDC notional to a quote
///         for one of its members. The customer pays it upfront, the partner gets all of it
///         once, at creation, and nothing else about the lock changes.
contract PartnerMarkupTest is Base {
    bytes32 internal constant ACME = "acme";
    address internal acmePayout = makeAddr("acmePayout");

    function setUp() public override {
        super.setUp();
        vm.prank(admin);
        feeRouter.setPartner(ACME, acmePayout, 2000, true);
    }

    function _markupQuote(uint256 notional, uint256 markup) internal returns (Quote memory q) {
        q = _quote(alice, Side.SELL_BASE, notional, 30 days);
        q.partnerId = ACME;
        q.partnerMarkup = markup;
    }

    function _expectCreateRevert(Quote memory q, bytes memory err) internal {
        bytes memory sig = _sign(q);
        vm.prank(q.customer);
        vm.expectRevert(err);
        lm.createLock(q, sig);
    }

    // ---------------------------------------------------------------- paid to the partner

    function test_markup_paidToPartnerOnce_lockTermsUnchanged() public {
        Quote memory q = _markupQuote(10_000 * USDC, 200 * USDC); // 2%
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = pool.totalAssets();

        vm.expectEmit(address(feeRouter));
        emit FeeRouter.MarkupPaid(1, ACME, acmePayout, 200 * USDC);
        uint256 id = _create(q);

        // deposit 500 + fee 30 + markup 200 leave Alice's wallet
        assertEq(aliceBefore - usdc.balanceOf(alice), 500 * USDC + 30 * USDC + 200 * USDC);
        // partner: 20% of the protocol half of the fee (3) + the whole markup (200)
        assertEq(usdc.balanceOf(acmePayout), 3 * USDC + 200 * USDC);
        assertEq(usdc.balanceOf(treasury), 12 * USDC);
        assertEq(pool.totalAssets() - poolBefore, 15 * USDC);
        assertEq(usdc.balanceOf(address(feeRouter)), 0);

        // The lock is exactly what it would be without a markup.
        Lock memory l = _lock(id);
        assertEq(l.rate, RATE);
        assertEq(l.deposit, 500 * USDC);
        assertEq(l.deliverAmount, 10_000 * USDC);
        assertEq(l.receiveAmount, 9_180 * USDC);
        assertEq(l.reserve, 1_000 * USDC);
        assertEq(escrow.depositOf(id), 500 * USDC);

        // Settlement pays exactly the locked amount and refunds the whole deposit; the
        // markup is never charged or paid again.
        vm.warp(l.maturity);
        uint256 eurcBefore = eurc.balanceOf(alice);
        uint256 usdcBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        settlement.settle(id);
        assertEq(eurc.balanceOf(alice) - eurcBefore, 9_180 * USDC);
        assertEq(usdcBefore - usdc.balanceOf(alice), 9_500 * USDC);
        assertEq(usdc.balanceOf(acmePayout), 203 * USDC);
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Settled));
    }

    function test_markup_feeSplitUnchanged() public {
        // Same fee, one lock without and one with a markup: pool and treasury get the same.
        Quote memory plain = _quote(alice, Side.SELL_BASE, 10_000 * USDC, 30 days);
        plain.partnerId = ACME;
        uint256 poolBefore = pool.totalAssets();
        _create(plain);
        uint256 poolPlain = pool.totalAssets() - poolBefore;
        uint256 treasuryPlain = usdc.balanceOf(treasury);
        uint256 partnerPlain = usdc.balanceOf(acmePayout);

        poolBefore = pool.totalAssets();
        vm.recordLogs();
        _create(_markupQuote(10_000 * USDC, 500 * USDC));
        assertEq(pool.totalAssets() - poolBefore, poolPlain);
        assertEq(usdc.balanceOf(treasury), 2 * treasuryPlain);
        assertEq(usdc.balanceOf(acmePayout), 2 * partnerPlain + 500 * USDC);

        // FeeDistributed reports the same split as without a markup.
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != FeeRouter.FeeDistributed.selector) continue;
            (uint256 fee, uint256 toPool, uint256 toProtocol, uint256 toPartner) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256));
            assertEq(fee, 30 * USDC);
            assertEq(toPool, 15 * USDC);
            assertEq(toProtocol, 12 * USDC);
            assertEq(toPartner, 3 * USDC);
            seen = true;
        }
        assertTrue(seen);
    }

    function test_markup_withZeroFee() public {
        Quote memory q = _markupQuote(1_000 * USDC, 10 * USDC);
        q.fee = 0;
        uint256 aliceBefore = usdc.balanceOf(alice);
        _create(q);
        assertEq(aliceBefore - usdc.balanceOf(alice), 50 * USDC + 10 * USDC);
        assertEq(usdc.balanceOf(acmePayout), 10 * USDC);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_markup_inLockCreatedEvent() public {
        Quote memory q = _markupQuote(10_000 * USDC, 123 * USDC);
        bytes memory sig = _sign(q);
        vm.recordLogs();
        vm.prank(alice);
        uint256 id = lm.createLock(q, sig);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != LockManager.LockCreated.selector) continue;
            (Lock memory l, uint256 fee, uint256 markup, uint256 quoteNonce) =
                abi.decode(logs[i].data, (Lock, uint256, uint256, uint256));
            assertEq(uint256(logs[i].topics[1]), id);
            assertEq(l.partnerId, ACME);
            assertEq(l.deposit, q.deposit);
            assertEq(fee, q.fee);
            assertEq(markup, 123 * USDC);
            assertEq(quoteNonce, q.nonce);
            seen = true;
        }
        assertTrue(seen);
    }

    function test_markup_deferredWhenPartnerPayoutBlocked() public {
        usdc.setBlocked(acmePayout, true);
        uint256 id = _create(_markupQuote(10_000 * USDC, 200 * USDC));
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Active));
        // fee share 3 + markup 200 owed to the partner, held by FeeRouter
        assertEq(feeRouter.claimable(address(usdc), acmePayout), 203 * USDC);
        assertEq(feeRouter.totalClaimable(address(usdc)), 203 * USDC);
        assertEq(usdc.balanceOf(address(feeRouter)), 203 * USDC);

        // Owed USDC is not spendable as a later fee or markup.
        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.FeeNotFunded.selector, 2, 0));
        feeRouter.distribute(99, 1, ACME, 1);

        // Still blocked: the claim reverts and nothing moves.
        vm.prank(acmePayout);
        vm.expectRevert();
        feeRouter.claim(address(usdc));

        usdc.setBlocked(acmePayout, false);
        vm.prank(acmePayout);
        feeRouter.claim(address(usdc));
        assertEq(usdc.balanceOf(acmePayout), 203 * USDC);
        assertEq(usdc.balanceOf(address(feeRouter)), 0);

        vm.prank(acmePayout);
        vm.expectRevert(PullPayer.NothingToClaim.selector);
        feeRouter.claim(address(usdc));
    }

    // ---------------------------------------------------------------- bounds and partner

    function test_markup_atMaxSucceeds_aboveMaxReverts() public {
        // 5% of 1,000 USDC = 50 USDC
        _create(_markupQuote(1_000 * USDC, 50 * USDC));
        assertEq(usdc.balanceOf(acmePayout), 50 * USDC + 300_000); // + 20% of the 1.5 protocol half

        _expectCreateRevert(
            _markupQuote(1_000 * USDC, 50 * USDC + 1),
            abi.encodeWithSelector(LockManager.MarkupTooHigh.selector, 50 * USDC + 1, 50 * USDC)
        );
    }

    function test_markup_lowerParamTightensBound() public {
        LockManager.Params memory p = defaultParams();
        p.maxMarkupBps = 100; // 1%
        vm.prank(admin);
        lm.setParams(p);
        _expectCreateRevert(
            _markupQuote(1_000 * USDC, 11 * USDC),
            abi.encodeWithSelector(LockManager.MarkupTooHigh.selector, 11 * USDC, 10 * USDC)
        );

        // Zero disables markups entirely.
        p.maxMarkupBps = 0;
        vm.prank(admin);
        lm.setParams(p);
        _expectCreateRevert(
            _markupQuote(1_000 * USDC, 1),
            abi.encodeWithSelector(LockManager.MarkupTooHigh.selector, 1, 0)
        );
        // ...but a quote with no markup still works.
        _create(_markupQuote(1_000 * USDC, 0));
    }

    function test_markup_revertsWithoutPartner() public {
        Quote memory q = _markupQuote(1_000 * USDC, 1 * USDC);
        q.partnerId = bytes32(0);
        _expectCreateRevert(q, abi.encodeWithSelector(LockManager.MarkupWithoutPartner.selector));
    }

    function test_markup_revertsForInactiveOrUnknownPartner() public {
        vm.prank(admin);
        feeRouter.setPartner(ACME, acmePayout, 2000, false);
        _expectCreateRevert(
            _markupQuote(1_000 * USDC, 1 * USDC),
            abi.encodeWithSelector(LockManager.MarkupWithoutPartner.selector)
        );

        Quote memory unknown = _markupQuote(1_000 * USDC, 1 * USDC);
        unknown.partnerId = "never-set";
        _expectCreateRevert(
            unknown, abi.encodeWithSelector(LockManager.MarkupWithoutPartner.selector)
        );

        // An inactive partner on a quote without a markup is still fine (no share paid).
        uint256 id = _create(_markupQuote(1_000 * USDC, 0));
        assertEq(uint8(_lock(id).status), uint8(LockStatus.Active));
        assertEq(usdc.balanceOf(acmePayout), 0);
    }

    function test_markup_isAtomic_nothingPaidOnFailure() public {
        // Over the per-lock limit: the markup is never taken.
        Quote memory q = _markupQuote(60_000 * USDC, 100 * USDC);
        uint256 before = usdc.balanceOf(alice);
        bytes memory sig = _sign(q);
        vm.prank(alice);
        vm.expectRevert();
        lm.createLock(q, sig);
        assertEq(usdc.balanceOf(alice), before);
        assertEq(usdc.balanceOf(acmePayout), 0);
    }

    function test_markup_isSigned() public {
        Quote memory q = _markupQuote(1_000 * USDC, 10 * USDC);
        bytes memory sig = _sign(q);
        q.partnerMarkup = 20 * USDC;
        vm.prank(alice);
        vm.expectRevert(LockManager.InvalidSignature.selector);
        lm.createLock(q, sig);
    }

    function test_setParams_markupHardBound() public {
        LockManager.Params memory p = defaultParams();
        p.maxMarkupBps = 501;
        vm.prank(admin);
        vm.expectRevert(LockManager.InvalidConfig.selector);
        lm.setParams(p);

        p.maxMarkupBps = 500;
        vm.prank(admin);
        lm.setParams(p);
        (,,,,,,, uint16 maxMarkupBps) = lm.params();
        assertEq(maxMarkupBps, 500);
    }

    // ---------------------------------------------------------------- FeeRouter directly

    function test_feeRouter_isActivePartner() public {
        assertTrue(feeRouter.isActivePartner(ACME));
        assertFalse(feeRouter.isActivePartner(bytes32(0)));
        assertFalse(feeRouter.isActivePartner("never-set"));
        vm.prank(admin);
        feeRouter.setPartner(ACME, acmePayout, 2000, false);
        assertFalse(feeRouter.isActivePartner(ACME));
    }

    function test_feeRouter_markupGuards() public {
        // fee + markup must be funded
        usdc.mint(address(feeRouter), 100);
        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.FeeNotFunded.selector, 101, 100));
        feeRouter.distribute(1, 100, ACME, 1);

        // a markup needs an active partner, even if LockManager's check were bypassed
        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.InactivePartner.selector, bytes32(0)));
        feeRouter.distribute(1, 50, bytes32(0), 50);

        vm.prank(admin);
        feeRouter.setPartner(ACME, acmePayout, 2000, false);
        vm.prank(address(lm));
        vm.expectRevert(abi.encodeWithSelector(FeeRouter.InactivePartner.selector, ACME));
        feeRouter.distribute(1, 50, ACME, 50);

        // only OPERATOR
        vm.prank(stranger);
        vm.expectRevert();
        feeRouter.distribute(1, 50, ACME, 50);
    }

    function test_feeRouter_markupOnly() public {
        usdc.mint(address(feeRouter), 70);
        vm.prank(address(lm));
        feeRouter.distribute(1, 0, ACME, 70);
        assertEq(usdc.balanceOf(acmePayout), 70);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(usdc.balanceOf(address(feeRouter)), 0);
    }

    // ---------------------------------------------------------------- fuzz

    function testFuzz_markup_alwaysFullyDistributed(
        uint256 notional,
        uint256 markupBps,
        uint16 shareBps,
        bool blocked
    ) public {
        notional = bound(notional, 1 * USDC, 50_000 * USDC);
        markupBps = bound(markupBps, 0, 500);
        shareBps = uint16(bound(shareBps, 0, 10_000));
        vm.prank(admin);
        feeRouter.setPartner(ACME, acmePayout, shareBps, true);
        if (blocked) usdc.setBlocked(acmePayout, true);

        uint256 markup = (notional * markupBps) / 10_000;
        Quote memory q = _markupQuote(notional, markup);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = pool.totalAssets();
        _create(q);

        assertEq(aliceBefore - usdc.balanceOf(alice), q.deposit + q.fee + markup);
        uint256 toPool = q.fee / 2;
        uint256 toPartnerShare = ((q.fee - toPool) * shareBps) / 10_000;
        assertEq(pool.totalAssets() - poolBefore, toPool);
        assertEq(usdc.balanceOf(treasury), q.fee - toPool - toPartnerShare);
        uint256 partnerGot =
            usdc.balanceOf(acmePayout) + feeRouter.claimable(address(usdc), acmePayout);
        assertEq(partnerGot, toPartnerShare + markup);
        // FeeRouter holds nothing beyond what it owes.
        assertEq(usdc.balanceOf(address(feeRouter)), feeRouter.totalClaimable(address(usdc)));
    }
}

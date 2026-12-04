// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Base} from "../Base.t.sol";
import {FundSandbox} from "../../script/FundSandbox.s.sol";
import {Side} from "../../src/libraries/Types.sol";

/// FundSandbox's float step: it tops Settlement up so the available float (held minus owed)
/// reaches the target, owed payouts included, and a payout owed while the float was short can
/// then be claimed by its receiver.
contract FundFloatTest is Base {
    FundSandbox internal script;

    function setUp() public override {
        super.setUp();
        script = new FundSandbox();
    }

    function test_floatTopUp_math() public view {
        // Empty, nothing owed: the target.
        assertEq(script.floatTopUp(0, 0, 10e6), 10e6);
        // The audit's case: nothing held, 5.506552 EURC owed.
        assertEq(script.floatTopUp(0, 5_506_552, 10e6), 15_506_552);
        // Partly funded, part owed.
        assertEq(script.floatTopUp(3e6, 1e6, 10e6), 8e6);
        // At or above the target: nothing (a second run costs nothing).
        assertEq(script.floatTopUp(15_506_552, 5_506_552, 10e6), 0);
        assertEq(script.floatTopUp(20e6, 0, 10e6), 0);
        // A zero target adds nothing when nothing is owed.
        assertEq(script.floatTopUp(0, 0, 0), 0);
    }

    function test_topUp_coversOwedPayout_andLeavesTarget() public {
        // Drain the float, then settle: the payout is owed.
        uint256 id = _create(_quote(alice, Side.SELL_BASE, 6 * USDC, 30 days));
        uint256 held = settlement.floatAvailable(address(eurc));
        vm.prank(treasury);
        settlement.withdrawFloat(IERC20(address(eurc)), held, treasury);
        vm.warp(_lock(id).maturity);
        vm.prank(alice);
        settlement.settle(id);
        uint256 owed = settlement.claimable(address(eurc), alice);
        assertGt(owed, 0);
        assertEq(settlement.floatAvailable(address(eurc)), 0);

        // The script's top-up, as _fundFloat does it.
        uint256 target = 10e6;
        uint256 add = script.floatTopUp(
            eurc.balanceOf(address(settlement)), settlement.totalClaimable(address(eurc)), target
        );
        assertEq(add, target + owed);
        settlement.fundFloat(IERC20(address(eurc)), add);
        assertEq(settlement.floatAvailable(address(eurc)), target);
        assertEq(settlement.floatShortfall(address(eurc)), 0);

        // The receiver claims exactly what was owed; the target stays available.
        uint256 before = eurc.balanceOf(alice);
        vm.prank(alice);
        settlement.claim(address(eurc));
        assertEq(eurc.balanceOf(alice) - before, owed);
        assertEq(settlement.floatAvailable(address(eurc)), target);
        // Run again: nothing more to add.
        assertEq(
            script.floatTopUp(
                eurc.balanceOf(address(settlement)),
                settlement.totalClaimable(address(eurc)),
                target
            ),
            0
        );
    }
}

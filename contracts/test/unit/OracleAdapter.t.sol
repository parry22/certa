// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {OracleAdapter} from "../../src/OracleAdapter.sol";
import {PushedPriceFeed} from "../../src/oracles/PushedPriceFeed.sol";
import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";
import {Roles} from "../../src/libraries/Roles.sol";
import {MockAggregator} from "../mocks/MockAggregator.sol";

contract OracleAdapterTest is Base {
    function test_price_isMidOfBothNormalisedSources() public view {
        uint256 mid = oracle.price(PAIR);
        assertApproxEqAbs(mid, 0.918e18, 1e10);
    }

    function test_price_reverts_unconfiguredStaleInvalidDisagree() public {
        vm.expectRevert(
            abi.encodeWithSelector(OracleAdapter.PairNotConfigured.selector, bytes32("nope"))
        );
        oracle.price("nope");

        feedA.setWithTime(108_932_462, block.timestamp - 1 hours - 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                OracleAdapter.StalePrice.selector, address(feedA), block.timestamp - 1 hours - 1
            )
        );
        oracle.price(PAIR);

        feedA.set(0);
        vm.expectRevert(abi.encodeWithSelector(OracleAdapter.InvalidPrice.selector, address(feedA)));
        oracle.price(PAIR);

        feedA.setWithTime(108_932_462, block.timestamp + 1);
        vm.expectRevert(abi.encodeWithSelector(OracleAdapter.InvalidPrice.selector, address(feedA)));
        oracle.price(PAIR);

        feedA.setWithTime(108_932_462, 0);
        vm.expectRevert(abi.encodeWithSelector(OracleAdapter.InvalidPrice.selector, address(feedA)));
        oracle.price(PAIR);

        feedA.set(108_932_462);
        feedB.set(93_000_000);
        vm.expectPartialRevert(OracleAdapter.PricesDisagree.selector);
        oracle.price(PAIR);
    }

    function test_price_revertsWhenNormalisedRateRoundsToZero() public {
        MockAggregator huge = new MockAggregator(0, type(int128).max);
        MockAggregator tiny = new MockAggregator(18, 1);
        vm.prank(admin);
        oracle.setPairOracle(
            "x",
            OracleAdapter.Source(IAggregatorV3(address(huge)), true, 1 hours),
            OracleAdapter.Source(IAggregatorV3(address(tiny)), false, 1 hours),
            15
        );
        vm.expectRevert(abi.encodeWithSelector(OracleAdapter.InvalidPrice.selector, address(huge)));
        oracle.price("x");
    }

    function test_setPairOracle_validation() public {
        OracleAdapter.Source memory a =
            OracleAdapter.Source(IAggregatorV3(address(feedA)), true, 1 hours);
        OracleAdapter.Source memory b =
            OracleAdapter.Source(IAggregatorV3(address(feedB)), false, 1 hours);
        OracleAdapter.Source memory zero =
            OracleAdapter.Source(IAggregatorV3(address(0)), false, 1 hours);
        OracleAdapter.Source memory noStale =
            OracleAdapter.Source(IAggregatorV3(address(feedB)), false, 0);
        vm.startPrank(admin);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, zero, b, 15);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, a, zero, 15);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, a, a, 15);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, a, b, 0);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, a, b, 501);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, a, noStale, 15);
        vm.expectRevert(OracleAdapter.InvalidConfig.selector);
        oracle.setPairOracle(PAIR, noStale, b, 15);
        vm.stopPrank();
        assertEq(oracle.pairOracle(PAIR).maxDeviationBps, 15);
        vm.prank(stranger);
        vm.expectRevert();
        oracle.setPairOracle(PAIR, a, b, 15);
    }

    function testFuzz_price_withinBandAlwaysAnswers(uint256 rate) public {
        rate = bound(rate, 0.1e18, 10e18);
        _setMarket(rate);
        assertApproxEqRel(oracle.price(PAIR), rate, 0.0001e18);
    }

    function test_pushedPriceFeed() public {
        PushedPriceFeed f = new PushedPriceFeed(admin, 8, "StableFX USDC/EURC");
        assertEq(f.decimals(), 8);
        assertEq(f.description(), "StableFX USDC/EURC");
        vm.prank(stranger);
        vm.expectRevert();
        f.push(91_800_000);

        vm.prank(admin);
        f.grantRole(Roles.FEEDER, keeper);
        vm.startPrank(keeper);
        vm.expectRevert(PushedPriceFeed.NonPositivePrice.selector);
        f.push(0);
        f.push(91_800_000);
        vm.stopPrank();
        (uint80 round, int256 answer,, uint256 updatedAt,) = f.latestRoundData();
        assertEq(round, 1);
        assertEq(answer, 91_800_000);
        assertEq(updatedAt, block.timestamp);
    }

    // ---------------------------------------------------------------- v1.2 review fix 3

    /// @dev The event carries every field of both sources, so an indexer can mirror them.
    function test_setPairOracle_emitsFullSources() public {
        OracleAdapter.Source memory a =
            OracleAdapter.Source(IAggregatorV3(address(feedA)), true, 1800);
        OracleAdapter.Source memory b =
            OracleAdapter.Source(IAggregatorV3(address(feedB)), false, 3600);
        vm.expectEmit(address(oracle));
        emit OracleAdapter.PairOracleSet(PAIR, a, b, 20);
        vm.prank(admin);
        oracle.setPairOracle(PAIR, a, b, 20);
    }
}
